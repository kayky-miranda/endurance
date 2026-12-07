"use server";

/**
 * Server actions do painel de plataforma.
 *
 * Toda action abre com `requirePlatformAdmin()`. A tela esconder o botão não é
 * autorização: estas rotas são alcançáveis por POST direto, e o que impede um
 * cliente de reprecificar o próprio plano é a checagem aqui, não o menu.
 */

import { revalidatePath } from "next/cache";
import { requirePlatformAdmin } from "@/lib/endurance/platform-admin";
import {
  criarPlano,
  editarPlano,
  novaVersao,
  editarVersao,
  alterarStatusDoPlano,
  type DadosDaVersao,
} from "@/lib/endurance/plan-admin";
import { auditarPlataforma } from "@/lib/endurance/platform-audit";

/**
 * A auditoria vai para `PlatformAuditLog`, não para `ActivityLog`.
 *
 * O catálogo comercial é global e não pertence a empresa nenhuma. A trilha
 * por organização gravava na organização DO ADMINISTRADOR, o que fazia a
 * auditoria comercial depender de alguém lembrar em qual tenant ele tinha
 * conta — e deixava, na trilha de uma empresa cliente, entradas que não são
 * dela. O ator é identificado por e-mail, que é o que autoriza aqui.
 */

export interface EstadoDaAction {
  erro?: string;
  ok?: string;
  avisos?: string[];
}

/**
 * Lê um campo de dinheiro em reais ("149,90") e devolve centavos inteiros.
 *
 * Valida o FORMATO antes de converter porque `reaisParaCents("abc")` devolve
 * NaN, e um NaN em `mensalidadeCents` passaria por `validarDados`
 * (`Number.isInteger(NaN)` é false, então na verdade é recusado) com uma
 * mensagem genérica. Aqui o erro aponta o campo.
 */
function cents(fd: FormData, campo: string, rotulo: string):
  | { ok: true; valor: number }
  | { ok: false; error: string } {
  const bruto = String(fd.get(campo) ?? "").trim().replace(/\./g, "");
  if (!/^\d{1,9}(,\d{1,2})?$/.test(bruto))
    return {
      ok: false,
      error: `${rotulo}: informe um valor em reais, como 149,90.`,
    };
  const [i, d = ""] = bruto.split(",");
  return { ok: true, valor: Number(i) * 100 + Number((d + "00").slice(0, 2)) };
}

function inteiro(fd: FormData, campo: string, rotulo: string, min: number):
  | { ok: true; valor: number }
  | { ok: false; error: string } {
  const bruto = String(fd.get(campo) ?? "").trim();
  if (!/^-?\d{1,9}$/.test(bruto))
    return { ok: false, error: `${rotulo}: informe um número inteiro.` };
  const n = Number(bruto);
  if (n < min)
    return { ok: false, error: `${rotulo}: não pode ser menor que ${min}.` };
  return { ok: true, valor: n };
}

function listaDeLinhas(fd: FormData, campo: string): string[] {
  return String(fd.get(campo) ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

/** Monta `DadosDaVersao` a partir do formulário. */
function lerDados(
  fd: FormData,
): { ok: true; dados: DadosDaVersao } | { ok: false; error: string } {
  const mensalidade = cents(fd, "mensalidade", "Mensalidade");
  if (!mensalidade.ok) return mensalidade;
  const teto = cents(fd, "teto", "Teto");
  if (!teto.ok) return teto;
  const excedente = cents(fd, "fiscalOverage", "Documento excedente");
  if (!excedente.ok) return excedente;

  const bps = inteiro(fd, "percentualBps", "Percentual (bps)", 0);
  if (!bps.ok) return bps;
  const seats = inteiro(fd, "seats", "Usuários inclusos", 0);
  if (!seats.ok) return seats;
  const aiCredits = inteiro(fd, "aiCredits", "Créditos de IA", -1);
  if (!aiCredits.ok) return aiCredits;
  const fiscalDocs = inteiro(fd, "fiscalDocs", "Documentos fiscais", -1);
  if (!fiscalDocs.ok) return fiscalDocs;

  // Assento avulso é opcional: vazio significa "não vende", que é diferente
  // de "vende a R$ 0,00".
  const assentoBruto = String(fd.get("extraSeat") ?? "").trim();
  let extraSeatCents: number | null = null;
  if (assentoBruto) {
    const r = cents(fd, "extraSeat", "Usuário adicional");
    if (!r.ok) return r;
    extraSeatCents = r.valor;
  }

  const estrategia = String(fd.get("estrategia") ?? "FIXED");
  if (!["FIXED", "HYBRID", "USAGE_BASED"].includes(estrategia))
    return { ok: false, error: "Estratégia de preço inválida." };

  return {
    ok: true,
    dados: {
      estrategia: estrategia as DadosDaVersao["estrategia"],
      mensalidadeCents: mensalidade.valor,
      percentualBps: bps.valor,
      tetoCents: teto.valor,
      seats: seats.valor,
      extraSeatCents,
      aiCredits: aiCredits.valor,
      fiscalDocs: fiscalDocs.valor,
      fiscalOverageCents: excedente.valor,
      adds: listaDeLinhas(fd, "adds"),
      highlights: listaDeLinhas(fd, "highlights"),
      notes: String(fd.get("notes") ?? "").trim(),
    },
  };
}

/**
 * Lê a data de início. Vazio = agora.
 *
 * Interpreta "2027-01-01" como meia-noite UTC, igual à chave de ciclo: ler no
 * fuso do servidor faria a mesma data virar dois instantes diferentes
 * dependendo de onde a função roda.
 */
function lerInicio(
  fd: FormData,
): { ok: true; valor?: Date } | { ok: false; error: string } {
  const bruto = String(fd.get("aPartirDe") ?? "").trim();
  if (!bruto) return { ok: true };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(bruto))
    return { ok: false, error: "Data de início: use o formato AAAA-MM-DD." };
  const d = new Date(`${bruto}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime()))
    return { ok: false, error: "Data de início inválida." };
  return { ok: true, valor: d };
}

export async function criarPlanoAction(
  _estado: EstadoDaAction,
  fd: FormData,
): Promise<EstadoDaAction> {
  const gate = await requirePlatformAdmin();
  if (!gate.ok) return { erro: gate.error };

  const rank = inteiro(fd, "rank", "Ordem", 0);
  if (!rank.ok) return { erro: rank.error };

  const r = await criarPlano({
    id: String(fd.get("id") ?? ""),
    name: String(fd.get("name") ?? ""),
    description: String(fd.get("description") ?? ""),
    rank: rank.valor,
  });
  if (!r.ok) return { erro: r.error };

  await auditarPlataforma(gate.session, "plan.create", `plano ${r.valor.id}`, r.valor.id);
  revalidatePath("/admin/planos");
  return { ok: `Plano ${r.valor.id} criado como rascunho.` };
}

export async function editarPlanoAction(
  _estado: EstadoDaAction,
  fd: FormData,
): Promise<EstadoDaAction> {
  const gate = await requirePlatformAdmin();
  if (!gate.ok) return { erro: gate.error };

  const planId = String(fd.get("planId") ?? "");
  const rank = inteiro(fd, "rank", "Ordem", 0);
  if (!rank.ok) return { erro: rank.error };

  const r = await editarPlano(planId, {
    name: String(fd.get("name") ?? ""),
    description: String(fd.get("description") ?? ""),
    rank: rank.valor,
    featured: fd.get("featured") === "on",
    contactSales: fd.get("contactSales") === "on",
  });
  if (!r.ok) return { erro: r.error };

  await auditarPlataforma(gate.session, "plan.update", `plano ${planId}`, planId);
  revalidatePath("/admin/planos");
  return { ok: "Cadastro do plano salvo." };
}

export async function statusDoPlanoAction(
  _estado: EstadoDaAction,
  fd: FormData,
): Promise<EstadoDaAction> {
  const gate = await requirePlatformAdmin();
  if (!gate.ok) return { erro: gate.error };

  const planId = String(fd.get("planId") ?? "");
  const status = String(fd.get("status") ?? "");
  const r = await alterarStatusDoPlano(planId, status);
  if (!r.ok) return { erro: r.error };

  await auditarPlataforma(gate.session, "plan.status", `plano ${planId} → ${status}`, planId);
  revalidatePath("/admin/planos");
  return { ok: `Plano ${planId} agora está "${status}".`, avisos: r.avisos };
}

export async function novaVersaoAction(
  _estado: EstadoDaAction,
  fd: FormData,
): Promise<EstadoDaAction> {
  const gate = await requirePlatformAdmin();
  if (!gate.ok) return { erro: gate.error };

  const planId = String(fd.get("planId") ?? "");
  const dados = lerDados(fd);
  if (!dados.ok) return { erro: dados.error };
  const inicio = lerInicio(fd);
  if (!inicio.ok) return { erro: inicio.error };

  const r = await novaVersao(planId, dados.dados, { aPartirDe: inicio.valor });
  if (!r.ok) return { erro: r.error };

  await auditarPlataforma(gate.session, "plan.version.create", `${planId} v${r.valor.version} · mensalidade ` +
      `${dados.dados.mensalidadeCents} cents · ${dados.dados.percentualBps} bps`,
    r.valor.id);
  revalidatePath("/admin/planos");
  return {
    ok: `Versão ${r.valor.version} de ${planId} criada.`,
    avisos: r.avisos,
  };
}

export async function editarVersaoAction(
  _estado: EstadoDaAction,
  fd: FormData,
): Promise<EstadoDaAction> {
  const gate = await requirePlatformAdmin();
  if (!gate.ok) return { erro: gate.error };

  const versionId = String(fd.get("versionId") ?? "");
  const dados = lerDados(fd);
  if (!dados.ok) return { erro: dados.error };

  const r = await editarVersao(versionId, dados.dados);
  if (!r.ok) return { erro: r.error };

  await auditarPlataforma(gate.session, "plan.version.update", `versão ${versionId} (rascunho)`, versionId);
  revalidatePath("/admin/planos");
  return { ok: "Rascunho salvo.", avisos: r.avisos };
}
