import "server-only";
import { prisma, prismaAdmin } from "@/lib/db";
import { comEscopo } from "@/lib/db-rls";
import { resolveWhatsAppProvider } from "./whatsapp-provider";

/**
 * Camada de serviço do WhatsApp: config + envio + log. Cada envio vira um
 * registro em `WhatsAppMessage` (auditoria/entrega). No modo SIMULADO apenas
 * registra (não envia); no modo real (Meta) envia e grava o id da mensagem.
 */

export interface WhatsAppConfigView {
  provider: string;
  phoneNumberId: string;
  remetente: string;
  enabled: boolean;
  configured: boolean;
}

export async function ensureWhatsAppConfig(org: string) {
  const existing = await prisma.whatsAppConfig.findUnique({
    where: { organizationId: org },
  });
  if (existing) return existing;
  return prisma.whatsAppConfig.create({ data: { organizationId: org } });
}

export async function getWhatsAppConfigView(
  org: string,
): Promise<WhatsAppConfigView> {
  const c = await ensureWhatsAppConfig(org);
  return {
    provider: c.provider,
    phoneNumberId: c.phoneNumberId,
    remetente: c.remetente,
    enabled: c.enabled,
    configured: c.provider === "meta" ? Boolean(c.phoneNumberId) : true,
  };
}

export interface SaveWhatsAppConfigInput {
  provider: string; // "" | "meta"
  phoneNumberId: string;
  remetente: string;
  enabled: boolean;
}

export async function saveWhatsAppConfig(
  org: string,
  input: SaveWhatsAppConfigInput,
): Promise<{ ok: boolean; error?: string }> {
  const provider = input.provider === "meta" ? "meta" : "";
  await prisma.whatsAppConfig.upsert({
    where: { organizationId: org },
    create: {
      organizationId: org,
      provider,
      phoneNumberId: (input.phoneNumberId ?? "").trim().slice(0, 60),
      remetente: (input.remetente ?? "").trim().slice(0, 60),
      enabled: Boolean(input.enabled),
    },
    update: {
      provider,
      phoneNumberId: (input.phoneNumberId ?? "").trim().slice(0, 60),
      remetente: (input.remetente ?? "").trim().slice(0, 60),
      enabled: Boolean(input.enabled),
    },
  });
  return { ok: true };
}

export type WhatsAppKind = "pix" | "recibo" | "crm" | "manual";

export interface SendWhatsAppInput {
  toPhone: string;
  kind: WhatsAppKind;
  body?: string;
  templateName?: string;
  templateVars?: string[];
  customerId?: string | null;
}

export interface SendWhatsAppResult {
  ok: boolean;
  error?: string;
  simulated?: boolean;
  status: string;
}

/** Envia (ou simula) uma mensagem e registra em WhatsAppMessage. */
export async function sendWhatsApp(
  org: string,
  input: SendWhatsAppInput,
): Promise<SendWhatsAppResult> {
  const toPhone = (input.toPhone ?? "").trim();
  if (!toPhone)
    return { ok: false, status: "falha", error: "Telefone ausente." };
  const body = (input.body ?? "").trim();
  if (!body && !input.templateName)
    return { ok: false, status: "falha", error: "Mensagem vazia." };

  const cfg = await ensureWhatsAppConfig(org);
  const resolution = resolveWhatsAppProvider(cfg);

  // Erro de configuração (ex.: provider meta sem token): registra como falha.
  if (resolution.kind === "error") {
    await logMessage(org, input, "falha", "", "", resolution.error);
    return { ok: false, status: "falha", error: resolution.error };
  }

  // SIMULADO: só registra (não envia).
  if (resolution.kind === "simulate") {
    await logMessage(org, input, "enviado", "", "");
    return { ok: true, status: "enviado", simulated: true };
  }

  // REAL: envia pela Meta Cloud API.
  const r =
    input.templateName && !body
      ? await resolution.provider.sendTemplate(
          toPhone,
          input.templateName,
          input.templateVars ?? [],
        )
      : await resolution.provider.sendText(toPhone, body);

  const status = r.ok ? "enviado" : "falha";
  await logMessage(
    org,
    input,
    status,
    resolution.provider.id,
    r.providerRef ?? "",
    r.error ?? "",
  );
  return { ok: r.ok, status, error: r.error };
}

async function logMessage(
  org: string,
  input: SendWhatsAppInput,
  status: string,
  provider: string,
  providerRef: string,
  error = "",
): Promise<void> {
  await prisma.whatsAppMessage.create({
    data: {
      organizationId: org,
      customerId: input.customerId ?? null,
      toPhone: input.toPhone.slice(0, 30),
      kind: input.kind,
      body: (input.body ?? "").slice(0, 4096),
      templateName: input.templateName ?? "",
      status,
      provider,
      providerRef,
      error: error.slice(0, 300),
      sentAt: status === "enviado" ? new Date() : null,
    },
  });
}

/**
 * De quais estados cada status de entrega pode vir.
 *
 * A Meta não garante a ordem dos webhooks: um "delivered" atrasado pode chegar
 * depois do "read". Sem esta tabela a mensagem lida voltava a "entregue". O
 * status só anda para a frente; "falha" só vale antes da entrega.
 */
export const STATUS_ANTERIORES: Record<string, readonly string[]> = {
  enviado: ["enfileirado"],
  entregue: ["enfileirado", "enviado"],
  lido: ["enfileirado", "enviado", "entregue"],
  falha: ["enfileirado", "enviado"],
};

/**
 * Atualiza o status de entrega de uma mensagem pelo id do provedor (webhook).
 *
 * O webhook não tem sessão, então não há empresa no contexto. Com o RLS ligado
 * (DB_RLS=on) um `updateMany` direto alcançava ZERO linhas, sem erro — o status
 * de entrega parava de andar em silêncio. A empresa dona é descoberta pelo papel
 * dono e a escrita roda dentro do escopo dela, filtrando também pela empresa.
 */
export async function updateMessageStatusByRef(
  providerRef: string,
  status: string,
): Promise<number> {
  if (!providerRef) return 0;
  const anteriores = STATUS_ANTERIORES[status];
  if (!anteriores) return 0;
  const donas = await prismaAdmin.whatsAppMessage.findMany({
    where: { providerRef },
    select: { organizationId: true },
    distinct: ["organizationId"],
  });
  let alteradas = 0;
  for (const { organizationId } of donas) {
    const r = await comEscopo(organizationId, () =>
      prisma.whatsAppMessage.updateMany({
        where: { providerRef, organizationId, status: { in: [...anteriores] } },
        data: { status },
      }),
    );
    alteradas += r.count;
  }
  return alteradas;
}
