"use server";

import { revalidatePath } from "next/cache";
import { requirePermission, requirePermissionVerified } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { logActivity } from "@/lib/endurance/activity-log";
import {
  getEmissionView,
  getFiscalHistory,
  pendenciasParaEmitir,
  processarEmissao,
  type EmissionView,
} from "@/lib/endurance/fiscal-emission";

type ViewResult = { ok: true; view: EmissionView } | { ok: false; error: string };

/**
 * Transmite a nota de uma venda a partir do PDV — logo depois de finalizar
 * (automática) ou pelo botão "Emitir NFC-e" (manual).
 *
 * Permissão `pdv.sell`: emitir a nota da venda que acabou de fazer é tarefa do
 * caixa. O que exige `fiscal.manage` + e-mail verificado é LIGAR a emissão
 * automática (quem assume a consequência jurídica é o dono, uma vez) e
 * reenviar rejeições pela central.
 */
export async function emitirNotaDaVendaAction(
  saleId: string,
  modo: "auto" | "manual" = "auto",
): Promise<ViewResult> {
  const gate = await requirePermission("pdv.sell");
  if (!gate.ok) return gate;
  const s = gate.session;

  // O caixa só aciona a emissão automática se a empresa a ligou. No modo
  // manual, quem não tem fiscal.manage ainda pode emitir a nota da venda —
  // é o fluxo normal do balcão com a automática desligada.
  if (modo === "auto") {
    const cfg = await prisma.fiscalConfig.findUnique({
      where: { organizationId: s.org },
      select: { nfceAutomatica: true },
    });
    if (!cfg?.nfceAutomatica)
      return { ok: false, error: "Emissão automática desligada." };
  }

  const r = await processarEmissao(s.org, saleId, {
    origem: modo,
    actorName: s.name,
  });
  if (!r.ok) return r;
  if (r.view.status === "autorizada" && r.view.docId)
    await logActivity(
      s,
      "nfce.emit",
      `Emitiu ${r.view.modelo === "55" ? "NF-e" : "NFC-e"} nº ${r.view.numero ?? "?"} no PDV`,
      r.view.docId,
    );
  revalidatePath(`/espaco/${s.slug}/m/nfce`);
  return r;
}

/** Estado da emissão (o PDV consulta enquanto está processando). */
export async function statusDaNotaAction(saleId: string): Promise<ViewResult> {
  const gate = await requirePermission("pdv.sell");
  if (!gate.ok) return gate;
  const view = await getEmissionView(gate.session.org, saleId);
  if (!view) return { ok: false, error: "Sem emissão para esta venda." };
  return { ok: true, view };
}

/** Reenvio pela central fiscal (inclusive rejeitadas, depois da correção). */
export async function reenviarNotaAction(saleId: string): Promise<ViewResult> {
  const gate = await requirePermissionVerified("fiscal.manage");
  if (!gate.ok) return gate;
  const s = gate.session;
  const r = await processarEmissao(s.org, saleId, {
    origem: "manual",
    actorName: s.name,
  });
  if (!r.ok) return r;
  await logActivity(
    s,
    "nfce.resend",
    `Reenviou a nota da venda #${saleId.slice(-6).toUpperCase()} (${r.view.status})`,
    r.view.docId ?? undefined,
  );
  revalidatePath(`/espaco/${s.slug}/m/nfce`);
  return r;
}

/** Histórico fiscal de uma venda (auditoria). */
export async function historicoFiscalAction(saleId: string): Promise<
  | {
      ok: true;
      eventos: Awaited<ReturnType<typeof getFiscalHistory>>;
    }
  | { ok: false; error: string }
> {
  const gate = await requirePermission("fiscal.manage");
  if (!gate.ok) return gate;
  return { ok: true, eventos: await getFiscalHistory(gate.session.org, saleId) };
}

/**
 * Liga/desliga a emissão automática no PDV. Ligar exige o cadastro APTO —
 * ligar incompleto encheria a fila de rejeições, uma por venda.
 */
export async function salvarEmissaoAutomaticaAction(
  ligar: boolean,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const gate = await requirePermissionVerified("fiscal.manage");
  if (!gate.ok) return gate;
  const s = gate.session;
  if (ligar) {
    const faltando = await pendenciasParaEmitir(s.org);
    if (faltando.length)
      return {
        ok: false,
        error: `Complete o cadastro fiscal antes de ligar a emissão automática. Falta: ${faltando.join(", ")}.`,
      };
  }
  await prisma.fiscalConfig.update({
    where: { organizationId: s.org },
    data: { nfceAutomatica: ligar },
  });
  await logActivity(
    s,
    "fiscal.config_save",
    ligar
      ? "Ligou a emissão automática de NFC-e no PDV"
      : "Desligou a emissão automática de NFC-e no PDV",
  );
  revalidatePath(`/espaco/${s.slug}/m/nfce`);
  revalidatePath(`/espaco/${s.slug}/m/pdv`);
  return { ok: true };
}
