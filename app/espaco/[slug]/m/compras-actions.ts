"use server";

import { revalidatePath } from "next/cache";
import { requirePermission, requirePermissionVerified } from "@/lib/auth";
import { isFullAccess } from "@/lib/endurance/permissions";
import { checkPlanFeature } from "@/lib/endurance/plan-limits";
import { prisma } from "@/lib/db";
import { logActivity } from "@/lib/endurance/activity-log";
import {
  cadastrarFornecedorDaNota,
  concluirConferencia,
  conferirDocumento,
  descartarDocumento,
  definirCentroDaNota,
  liberarPagamento,
  mapearItem,
  registrarNotaManual,
  type NotaManualInput,
  registrarDocumento,
  registrarRecebimento,
  vincularPedido,
  type LinhaRecebimento,
} from "@/lib/endurance/purchase-docs";
import { manifestarDocumento, resolverDfe, sincronizarDfe } from "@/lib/endurance/dfe-service";
import type { TipoManifestacao } from "@/lib/endurance/fiscal-providers/focus-dfe";
import {
  ajustarPedido,
  aprovarEmLote,
  type AjustePedido,
  decidirPedido,
  reenviarParaAprovacao,
  salvarAprovador,
  salvarPolitica,
  type DecisaoPedido,
  type PoliticaInput,
} from "@/lib/endurance/order-approval";

// Ações do quadro de compras (D65). Toda mudança de coluna passa por aqui e
// pelas regras do serviço — arrastar um cartão na tela não move nada sozinho.

type R = { ok: boolean; error?: string };
const rev = (slug: string) => {
  for (const t of ["m/compras", "m/pedidos_compra", "m/estoque", "m/financeiro", "m/fornecedores"])
    revalidatePath(`/espaco/${slug}/${t}`);
};

export async function sincronizarDfeAction() {
  const gate = await requirePermission("purchasing.manage");
  if (!gate.ok) return gate;
  const r = await sincronizarDfe(gate.session.org, { manual: true });
  if (r.novos + r.ctes > 0) {
    await logActivity(gate.session, "purchase.dfe_sync", `Capturou ${r.novos} NF-e e ${r.ctes} CT-e emitidos contra o CNPJ`);
    rev(gate.session.slug);
  }
  return r;
}

export async function importarXmlEntradaAction(files: { name: string; text: string }[]) {
  const gate = await requirePermission("purchasing.manage");
  if (!gate.ok) return gate;
  let novos = 0;
  let repetidos = 0;
  const erros: string[] = [];
  for (const f of (files ?? []).slice(0, 50)) {
    const r = await registrarDocumento(gate.session.org, { origem: "xml", xml: f.text });
    if (!r.ok) erros.push(`${f.name}: ${r.error}`);
    else if (r.novo) novos++;
    else repetidos++;
  }
  if (novos) {
    await logActivity(gate.session, "purchase.xml_import", `Importou ${novos} nota(s) de entrada para conferência`);
    rev(gate.session.slug);
  }
  return { ok: true as const, novos, repetidos, erros };
}

/** Nota pela CHAVE: busca o XML no provedor (precisa estar capturada lá). */
export async function registrarPorChaveAction(chave: string): Promise<R & { id?: string }> {
  const gate = await requirePermission("purchasing.manage");
  if (!gate.ok) return gate;
  const c = (chave ?? "").replace(/\D/g, "");
  if (c.length !== 44) return { ok: false, error: "A chave de acesso tem 44 dígitos." };
  const disp = await resolverDfe(gate.session.org);
  if (!disp.ok) return { ok: false, error: `${disp.motivo} Sem isso, importe o XML da nota.` };
  const x = await disp.dfe.baixarXml(c.slice(20, 22) === "57" ? "cte" : "nfe", c);
  if (!x.ok)
    return { ok: false, error: `O provedor não tem o XML desta nota (${x.mensagem}). Dê ciência ou importe o XML.` };
  const r = await registrarDocumento(gate.session.org, { origem: "chave", xml: x.xml });
  if (r.ok) rev(gate.session.slug);
  return r.ok ? { ok: true, id: r.id } : r;
}

export async function vincularPedidoAction(invoiceId: string, orderId: string | null): Promise<R> {
  const gate = await requirePermission("purchasing.manage");
  if (!gate.ok) return gate;
  const r = await vincularPedido(gate.session.org, invoiceId, orderId);
  if (r.ok) rev(gate.session.slug);
  return r;
}

export async function mapearItemAction(itemId: string, productId: string): Promise<R> {
  const gate = await requirePermission("purchasing.manage");
  if (!gate.ok) return gate;
  const r = await mapearItem(gate.session.org, itemId, productId);
  if (r.ok) rev(gate.session.slug);
  return r;
}

export async function cadastrarFornecedorAction(invoiceId: string): Promise<R> {
  const gate = await requirePermission("suppliers.manage");
  if (!gate.ok) return gate;
  const r = await cadastrarFornecedorDaNota(gate.session.org, invoiceId);
  if (r.ok) {
    await logActivity(gate.session, "supplier.create_from_invoice", "Cadastrou fornecedor a partir de nota de entrada", r.supplierId);
    rev(gate.session.slug);
  }
  return r;
}

export async function registrarRecebimentoAction(
  invoiceId: string,
  linhas: LinhaRecebimento[],
  note: string,
): Promise<R> {
  const gate = await requirePermission("purchasing.manage");
  if (!gate.ok) return gate;
  const s = gate.session;
  const r = await registrarRecebimento(s.org, invoiceId, linhas, { id: s.sub, name: s.name }, note);
  if (r.ok) {
    await logActivity(s, "purchase.receive", "Registrou o recebimento físico de uma nota de entrada", invoiceId);
    rev(s.slug);
  }
  return r;
}

export async function conferirAction(invoiceId: string) {
  const gate = await requirePermission("purchasing.manage");
  if (!gate.ok) return gate;
  return conferirDocumento(gate.session.org, invoiceId);
}

export async function concluirConferenciaAction(
  invoiceId: string,
  opts: { cargaJaRecebida?: boolean; frete?: boolean } = {},
) {
  const gate = await requirePermission("purchasing.manage");
  if (!gate.ok) return gate;
  const s = gate.session;
  // CT-e não tem itens nem mercadoria: conclui direto, só com o título do frete.
  if (opts.frete) {
    const d = await prisma.importedInvoice.findFirst({ where: { id: invoiceId, organizationId: s.org }, select: { modelo: true } });
    if (d?.modelo !== "57") return { ok: false as const, error: "Só CT-e é lançado como frete." };
  }
  const r = await concluirConferencia(s.org, invoiceId, { id: s.sub, name: s.name }, {
    cargaJaRecebida: opts.cargaJaRecebida,
    ...(opts.frete ? { permitirSemRecebimento: true, aplicarEstoque: false } : {}),
  });
  if (r.ok && !r.jaConcluido) {
    await logActivity(s, "purchase.check", `Concluiu a conferência: ${r.entradas} entrada(s) no estoque, ${r.titulos} título(s) a pagar`, invoiceId);
    rev(s.slug);
  }
  return r;
}

export async function descartarDocumentoAction(invoiceId: string): Promise<R> {
  const gate = await requirePermission("purchasing.manage");
  if (!gate.ok) return gate;
  const r = await descartarDocumento(gate.session.org, invoiceId);
  if (r.ok) {
    await logActivity(gate.session, "purchase.discard", "Descartou um documento de entrada", invoiceId);
    rev(gate.session.slug);
  }
  return r;
}

/** Manifestação do destinatário: evento fiscal — exige e-mail verificado. */
export async function manifestarAction(invoiceId: string, tipo: TipoManifestacao, justificativa: string): Promise<R> {
  const gate = await requirePermissionVerified("fiscal.manage");
  if (!gate.ok) return gate;
  const r = await manifestarDocumento(gate.session.org, invoiceId, tipo, justificativa ?? "");
  if (r.ok) {
    await logActivity(gate.session, "nfe.manifest", `Manifestação do destinatário: ${tipo}`, invoiceId);
    rev(gate.session.slug);
  }
  return r;
}

export async function decidirPedidoAction(orderId: string, decisao: DecisaoPedido, note: string) {
  const gate = await requirePermission("purchasing.approve");
  if (!gate.ok) return gate;
  const s = gate.session;
  const r = await decidirPedido(s.org, orderId, decisao, note ?? "", {
    id: s.sub,
    name: s.name,
    fullAccess: isFullAccess(s.role),
  });
  if (r.ok) {
    await logActivity(s, "purchase.approval", `Pedido PC-${orderId.slice(-6).toUpperCase()}: ${decisao}${note ? ` (${note.slice(0, 60)})` : ""}`, orderId);
    rev(s.slug);
  }
  return r;
}

export async function reenviarAprovacaoAction(orderId: string) {
  const gate = await requirePermission("purchasing.manage");
  if (!gate.ok) return gate;
  const r = await reenviarParaAprovacao(gate.session.org, orderId, gate.session.name);
  if (r.ok) rev(gate.session.slug);
  return r;
}

export async function salvarPoliticaAction(p: PoliticaInput): Promise<R> {
  const gate = await requirePermissionVerified("settings.general");
  if (!gate.ok) return gate;
  // Aprovação com alçada é capacidade de plano (MODULE_PLAN_FEATURE já cobra
  // "fluxo com alçada" — solicitação/aprovação/cotação). O núcleo de compras
  // (quadro, DF-e, recebimento, conferência) é de todos os planos.
  if (p.exigeAprovacao) {
    const f = await checkPlanFeature(gate.session.org, "purchasing.workflow");
    if (!f.ok) return { ok: false, error: `Aprovação de pedidos: ${f.error}` };
  }
  await salvarPolitica(gate.session.org, p);
  await logActivity(gate.session, "purchase.settings", `Regras de compras: aprovação ${p.exigeAprovacao ? "ligada" : "desligada"}, automática até R$ ${p.autoAprovarAte}, ${p.aprovacoesNecessarias} aprovação(ões)`);
  rev(gate.session.slug);
  return { ok: true };
}

export async function salvarAprovadorAction(userId: string, aprovador: boolean, limite: number): Promise<R> {
  const gate = await requirePermissionVerified("settings.general");
  if (!gate.ok) return gate;
  const r = await salvarAprovador(gate.session.org, userId, aprovador, limite);
  if (r.ok) await logActivity(gate.session, "purchase.settings", `${aprovador ? "Definiu" : "Removeu"} aprovador de compras`, userId);
  return r;
}

/** Reposição → pedidos por fornecedor + solicitação do que não tem fornecedor. */
export async function gerarComprasReposicaoAction(linhas: { productId: string; qty: number }[]) {
  const gate = await requirePermission("purchasing.manage");
  if (!gate.ok) return gate;
  const s = gate.session;
  const { gerarComprasDaReposicao } = await import("@/lib/endurance/replenishment");
  const r = await gerarComprasDaReposicao(s.org, linhas, { id: s.sub, name: s.name });
  if (r.ok) {
    await logActivity(s, "purchase.from_replenishment", `Gerou ${r.pedidos.length} pedido(s)${r.solicitacao ? " e 1 solicitação" : ""} pela reposição de estoque`);
    rev(s.slug);
  }
  return r;
}

/** Anexo (FormData: entidade, entidadeId, arquivo). O arquivo vai ao storage privado. */
export async function anexarAction(form: FormData) {
  const gate = await requirePermission("purchasing.request");
  if (!gate.ok) return gate;
  const f = form.get("arquivo");
  if (!(f instanceof File)) return { ok: false as const, error: "Selecione um arquivo." };
  const { anexar, TAMANHO_MAXIMO } = await import("@/lib/endurance/attachments");
  if (f.size > TAMANHO_MAXIMO) return { ok: false as const, error: "Arquivo acima de 10 MB." };
  const r = await anexar(
    gate.session.org,
    {
      entidade: String(form.get("entidade") ?? ""),
      entidadeId: String(form.get("entidadeId") ?? ""),
      nome: f.name,
      mime: f.type,
      dados: Buffer.from(await f.arrayBuffer()),
    },
    gate.session.name,
  );
  if (r.ok) await logActivity(gate.session, "purchase.attach", `Anexou "${f.name.slice(0, 60)}"`, String(form.get("entidadeId") ?? ""));
  return r;
}

export async function listarAnexosAction(entidade: "requisicao" | "documento_entrada", entidadeId: string) {
  const gate = await requirePermission("purchasing.request");
  if (!gate.ok) return gate;
  const { listarAnexos } = await import("@/lib/endurance/attachments");
  return { ok: true as const, anexos: await listarAnexos(gate.session.org, entidade, entidadeId) };
}

export async function removerAnexoAction(id: string): Promise<R> {
  const gate = await requirePermission("purchasing.manage");
  if (!gate.ok) return gate;
  const { removerAnexo } = await import("@/lib/endurance/attachments");
  const r = await removerAnexo(gate.session.org, id);
  if (r.ok) await logActivity(gate.session, "purchase.attach_remove", "Removeu um anexo", id);
  return r;
}

export async function liberarPagamentoAction(entryId: string): Promise<R> {
  const gate = await requirePermission("purchasing.approve");
  if (!gate.ok) return gate;
  const r = await liberarPagamento(gate.session.org, entryId);
  if (r.ok) {
    await logActivity(gate.session, "purchase.payment_release", "Liberou pagamento travado por divergência de valor", entryId);
    rev(gate.session.slug);
  }
  return r;
}

export async function ajustarPedidoAction(orderId: string, a: AjustePedido) {
  const gate = await requirePermission("purchasing.manage");
  if (!gate.ok) return gate;
  const r = await ajustarPedido(gate.session.org, orderId, a, gate.session.name);
  if (r.ok) {
    await logActivity(gate.session, "purchase.adjust", `Ajustou o pedido PC-${orderId.slice(-6).toUpperCase()}`, orderId);
    rev(gate.session.slug);
  }
  return r;
}

export async function aprovarEmLoteAction(ids: string[]) {
  const gate = await requirePermission("purchasing.approve");
  if (!gate.ok) return gate;
  const s = gate.session;
  const r = await aprovarEmLote(s.org, ids, { id: s.sub, name: s.name, fullAccess: isFullAccess(s.role) });
  const n = r.aprovados.length + r.pendentes.length;
  if (n) {
    await logActivity(s, "purchase.approval", `Aprovou em lote ${n} pedido(s) de compra`);
    rev(s.slug);
  }
  return { ok: true as const, ...r };
}

export async function registrarNotaManualAction(n: NotaManualInput) {
  const gate = await requirePermission("purchasing.manage");
  if (!gate.ok) return gate;
  const r = await registrarNotaManual(gate.session.org, n);
  if (r.ok) {
    await logActivity(gate.session, "purchase.manual_invoice", `Lançou à mão a nota nº ${n.numero}`, r.id);
    rev(gate.session.slug);
  }
  return r;
}

export async function definirCentroDaNotaAction(invoiceId: string, costCenterId: string | null): Promise<R> {
  const gate = await requirePermission("purchasing.manage");
  if (!gate.ok) return gate;
  const r = await definirCentroDaNota(gate.session.org, invoiceId, costCenterId);
  if (r.ok) rev(gate.session.slug);
  return r;
}
