import "server-only";
import { prisma, orgTx, type Tx } from "@/lib/db";
import { FinalizeSaleSchema, firstError } from "@/lib/validation";
import { getOpenSession } from "./cash";
import { resolveUserLocation } from "./locations";
import { createReceivablesForSale } from "./finance";
import { money } from "./money";
import { applyStockMovement, InsufficientStockError } from "./stock-ledger";
import {
  emissaoAutomaticaLigada,
  solicitarEmissaoNaVenda,
} from "./fiscal-emission";
import {
  escolherModelo,
  normalizarDocConsumidor,
  type ModeloFiscal,
} from "./fiscal-emission-rules";
import { centavos, conferirPagamentos } from "./sale-rules";

// ---------------------------------------------------------------------------
// Registro da venda do PDV (auditoria do PDV, 09/12 — D64).
//
// Era o corpo de `finalizeSaleAction`. Mudou de lugar para poder ser exercido
// direto contra o banco (concorrência, idempotência, integridade) sem uma
// sessão de navegador; a action ficou com o que é dela: autorização e
// revalidação das telas. O comportamento é o mesmo, mais as correções da
// auditoria — cada uma comentada onde está.
// ---------------------------------------------------------------------------

export interface SaleActor {
  org: string;
  sub: string;
  name: string;
}

export interface CartItem {
  productId: string;
  qty: number;
}

export interface PaymentInput {
  method: string; // dinheiro | credito | debito | pix
  amount: number;
}

export interface FinalizeInput {
  items: CartItem[];
  token: string;
  customerId?: string | null;
  discount?: number;
  payments?: PaymentInput[];
  /** Cobrança PIX já confirmada (paga) que cobre a parcela pix da venda. */
  pixChargeId?: string | null;
  /** "CPF/CNPJ na nota?" — opcional; sai na nota sem cadastrar o cliente. */
  consumerDoc?: string | null;
}

export type FinalizeResult =
  | {
      ok: true;
      total: number;
      saleId: string;
      change: number;
      /** A venda deixou a nota PEDIDA (emissão automática ligada). */
      fiscal?: { automatica: boolean; modelo: ModeloFiscal };
    }
  | { ok: false; error: string; code?: "CAIXA_FECHADO" };

const VALID_METHODS = ["dinheiro", "credito", "debito", "pix"];
const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Venda que nasce de um PEDIDO DE VENDA (D71). Só código do servidor monta
 * isto — a action do PDV não repassa este parâmetro, então o navegador continua
 * sem poder escolher preço. Aqui vale o preço negociado no orçamento.
 */
export interface VendaInterna {
  /** productId nulo = serviço: entra na venda, não mexe em estoque. */
  linhas: { productId: string | null; name: string; qty: number; unitPrice: number }[];
  payments: (PaymentInput & { parcelas?: { venc: string; valor: number }[] })[];
  /** Roda na MESMA transação da venda (marca o pedido como faturado). */
  naTransacao: (tx: Tx, saleId: string) => Promise<void>;
}
export class PedidoIndisponivelError extends Error {}

/** Caixa fechado no meio da venda (outro terminal, outra aba). */
class CaixaFechadoError extends Error {}

/**
 * Fecha a venda do PDV: valida estoque, aplica desconto, registra formas de
 * pagamento (split), baixa o saldo de cada produto e registra a venda — tudo
 * numa transação. Idempotente por `token` (protege contra duplo envio).
 */
export async function registrarVenda(
  s: SaleActor,
  raw: FinalizeInput,
  interno?: VendaInterna,
): Promise<FinalizeResult> {
  // Higiene de dados na porta: NaN, quantidade fracionária/absurda, método de
  // pagamento desconhecido etc. param aqui com mensagem clara (não com 500).
  let input: FinalizeInput = raw;
  if (!interno) {
    const v = FinalizeSaleSchema.safeParse(raw);
    if (!v.success) return { ok: false, error: firstError(v.error) };
    input = { ...raw, ...v.data };
  }

  const { token } = input;
  if (!token) return { ok: false, error: "Token de venda ausente." };
  const existing = await prisma.sale.findUnique({
    where: { token },
    include: { fiscalEmission: { select: { modelo: true } } },
  });
  // AUDITORIA: o token de OUTRA empresa devolvia a venda dela (id e valores).
  // Token é gerado no navegador — não é segredo. Confere a empresa.
  if (existing && existing.organizationId !== s.org)
    return { ok: false, error: "Token de venda inválido. Recarregue o caixa." };
  if (existing)
    return {
      ok: true,
      total: money(existing.total),
      saleId: existing.id,
      change: money(existing.change),
      fiscal: existing.fiscalEmission
        ? {
            automatica: true,
            modelo: existing.fiscalEmission.modelo === "55" ? "55" : "65",
          }
        : undefined,
    };

  // AUDITORIA: venda sem caixa aberto entrava com cashSessionId nulo — fora
  // de qualquer fechamento, dinheiro que a conferência do dia nunca via.
  // Em paralelo: a empresa emite a nota sozinha? (lido antes da transação)
  const [openSession, autoFiscal] = await Promise.all([
    getOpenSession(s.org, s.sub),
    emissaoAutomaticaLigada(s.org),
  ]);
  if (!openSession)
    return {
      ok: false,
      code: "CAIXA_FECHADO",
      error: "Abra o caixa antes de vender.",
    };

  // CPF/CNPJ na nota: validado pelos dígitos verificadores AQUI, antes de
  // gravar a venda — descobrir na rejeição da SEFAZ seria tarde demais.
  const docCheck = normalizarDocConsumidor(input.consumerDoc);
  if (!docCheck.ok) return { ok: false, error: docCheck.error };
  const consumerDoc = docCheck.doc;

  // Cliente (só se existir e for do mesmo espaço).
  let saleCustomerId: string | null = null;
  let customerDoc = "";
  if (input.customerId) {
    const c = await prisma.customer.findUnique({
      where: { id: input.customerId },
    });
    if (c && c.organizationId === s.org) {
      saleCustomerId = c.id;
      customerDoc = c.document;
    }
  }

  // O que mexe em estoque. No pedido de venda, os serviços ficam de fora daqui.
  const clean: CartItem[] = interno
    ? interno.linhas.flatMap((l) => (l.productId ? [{ productId: l.productId, qty: l.qty }] : []))
    : (input.items ?? []).filter(
        (i) => i && i.productId && Number.isFinite(i.qty) && i.qty > 0,
      );
  if (interno ? interno.linhas.length === 0 : clean.length === 0)
    return { ok: false, error: "Carrinho vazio." };

  const ids = clean.map((i) => i.productId);
  // A venda baixa o estoque DO LOCAL em que o operador trabalha — a checagem
  // prévia (mensagem amigável) usa o saldo de lá, não o total da rede.
  const locationId = await resolveUserLocation(s.org, s.sub);
  const [products, localStocks] = await Promise.all([
    prisma.product.findMany({
      where: { id: { in: ids }, organizationId: s.org },
    }),
    prisma.productStock.findMany({
      where: { productId: { in: ids }, locationId },
      select: { productId: true, qty: true },
    }),
  ]);
  const byId = new Map(products.map((p) => [p.id, p]));
  const qtyHere = new Map(localStocks.map((r) => [r.productId, r.qty]));

  // Mesmo produto em duas linhas do pedido soma antes de checar o saldo.
  const pedido = new Map<string, number>();
  for (const it of clean)
    pedido.set(it.productId, (pedido.get(it.productId) ?? 0) + it.qty);
  for (const [productId, qty] of pedido) {
    const p = byId.get(productId);
    if (!p)
      return { ok: false, error: "Produto não encontrado no seu espaço." };
    const available = qtyHere.get(productId) ?? 0;
    if (available < qty)
      return {
        ok: false,
        error: `Estoque insuficiente de "${p.name}" (${available} disponível neste local).`,
      };
  }

  // Preço SEMPRE do cadastro (nunca do navegador); conta em centavos. No
  // pedido de venda, o preço é o do orçamento aprovado, lido do banco.
  const linhas = interno
    ? interno.linhas
    : clean.map((it) => {
        const p = byId.get(it.productId)!;
        return { productId: p.id as string | null, name: p.name, qty: it.qty, unitPrice: money(p.price) };
      });
  const subtotal =
    linhas.reduce((sum, l) => sum + centavos(l.unitPrice) * l.qty, 0) / 100;
  const discount = Math.min(Math.max(0, round2(input.discount ?? 0)), subtotal);
  const total = round2(subtotal - discount);
  const itemsCount = linhas.reduce((n, l) => n + l.qty, 0);
  const temServico = linhas.some((l) => !l.productId);

  // Pagamentos (split). Se nenhum informado, assume dinheiro à vista.
  const informados = (interno ? interno.payments : (input.payments ?? []))
    .filter(
      (p) =>
        p &&
        (VALID_METHODS.includes(p.method) || (interno && p.method === "prazo")) &&
        p.amount > 0,
    )
    .map((p) => ({ method: p.method, amount: round2(p.amount) }));
  const pag = conferirPagamentos(total, informados);
  if (!pag.ok) return { ok: false, error: pag.error };
  const { payments, change } = pag;

  // PIX: a parcela paga em PIX exige uma cobrança JÁ CONFIRMADA (paga), do mesmo
  // token e valor. O fluxo do PDV é assíncrono: gera o QR, o cliente paga, a
  // cobrança vira `pago`, e só então a venda é finalizada com este id.
  const pixTotalC = payments
    .filter((p) => p.method === "pix")
    .reduce((a, p) => a + centavos(p.amount), 0);
  let pixCharge: { id: string; txid: string } | null = null;
  if (pixTotalC > 0) {
    const chId = (input.pixChargeId ?? "").trim();
    if (!chId)
      return {
        ok: false,
        error: "Confirme o pagamento PIX antes de finalizar.",
      };
    const ch = await prisma.pixCharge.findUnique({ where: { id: chId } });
    if (!ch || ch.organizationId !== s.org)
      return { ok: false, error: "Cobrança PIX não encontrada." };
    if (ch.token !== token)
      return { ok: false, error: "Cobrança PIX não corresponde a esta venda." };
    if (ch.status !== "pago")
      return { ok: false, error: "O pagamento PIX ainda não foi confirmado." };
    if (ch.saleId)
      return { ok: false, error: "Cobrança PIX já vinculada a outra venda." };
    if (centavos(money(ch.amount)) !== pixTotalC)
      return {
        ok: false,
        error: "Valor pago em PIX difere da parcela da venda.",
      };
    pixCharge = { id: ch.id, txid: ch.txid };
  }

  // Modelo da nota pelo documento que vai nela (digitado ou do cadastro).
  const modeloEscolhido = escolherModelo(consumerDoc || customerDoc);
  const modelo: ModeloFiscal = modeloEscolhido.ok
    ? modeloEscolhido.modelo
    : "65";

  let saleId = "";
  try {
    saleId = await orgTx(s.org, async (tx) => {
      // AUDITORIA: o caixa era lido ANTES da transação. Fechado nesse
      // intervalo (outro terminal, outra aba), a venda entrava num caixa já
      // conferido — e o fechamento gravado deixava de bater. Relê aqui dentro.
      const aindaAberto = await tx.cashSession.findFirst({
        where: { id: openSession.id, organizationId: s.org, status: "aberto" },
        select: { id: true },
      });
      if (!aindaAberto) throw new CaixaFechadoError();

      const sale = await tx.sale.create({
        data: {
          organizationId: s.org,
          customerId: saleCustomerId,
          userId: s.sub,
          cashSessionId: openSession.id,
          locationId,
          token,
          consumerDoc,
          subtotal,
          discount,
          total,
          change,
          itemsCount,
          items: {
            create: linhas.map((l) => ({
              productId: l.productId,
              name: l.name,
              quantity: l.qty,
              unitPrice: l.unitPrice,
            })),
          },
          payments: { create: payments },
        },
      });

      // Baixa de estoque pelo RAZÃO (saída/venda): condicional/race-safe e com
      // registro auditável. Se faltar saldo, reverte a venda inteira.
      for (const it of clean) {
        await applyStockMovement(tx, {
          organizationId: s.org,
          productId: it.productId,
          delta: -it.qty,
          reason: "venda",
          refType: "sale",
          refId: sale.id,
          actor: { id: s.sub, name: s.name },
          locationId,
        });
      }

      // Recebíveis na MESMA transação: venda sem lançamento financeiro (ou
      // vice-versa) nunca persiste.
      await createReceivablesForSale(
        {
          organizationId: s.org,
          saleId: sale.id,
          saleCode: `#${sale.id.slice(-6).toUpperCase()}`,
          when: new Date(),
          payments,
          parcelas: interno?.payments.find((p) => p.method === "prazo")?.parcelas,
        },
        tx,
      );
      await interno?.naTransacao(tx, sale.id);

      // Conciliação imediata da parcela PIX. Condicional: a mesma cobrança
      // não pode fechar duas vendas (dois cliques com tokens diferentes).
      if (pixCharge) {
        const now = new Date();
        const ligou = await tx.pixCharge.updateMany({
          where: { id: pixCharge.id, saleId: null },
          data: { saleId: sale.id, reconciledAt: now },
        });
        if (ligou.count === 0)
          throw new Error("Cobrança PIX já vinculada a outra venda.");
        await tx.financialEntry.updateMany({
          where: { saleId: sale.id, method: "pix" },
          data: { reconciledAt: now, externalRef: pixCharge.txid },
        });
      }

      // Nota fiscal PEDIDA na mesma transação (não transmitida). Venda com
      // serviço não vira NFC-e/NF-e: serviço é NFS-e.
      if (autoFiscal && !temServico)
        await solicitarEmissaoNaVenda(tx, {
          org: s.org,
          saleId: sale.id,
          modelo,
          actorName: s.name,
        });

      return sale.id;
    });
  } catch (e) {
    if (e instanceof InsufficientStockError)
      return { ok: false, error: e.message };
    if (e instanceof PedidoIndisponivelError)
      return { ok: false, error: "O pedido já foi faturado ou cancelado. Recarregue a página." };
    if (e instanceof CaixaFechadoError)
      return {
        ok: false,
        code: "CAIXA_FECHADO",
        error: "O caixa foi fechado. Abra o caixa e finalize de novo.",
      };
    if ((e as Error).message === "Cobrança PIX já vinculada a outra venda.")
      return { ok: false, error: (e as Error).message };
    if ((e as { code?: string }).code === "P2002") {
      const dup = await prisma.sale.findUnique({ where: { token } });
      if (dup && dup.organizationId === s.org)
        return {
          ok: true,
          total: money(dup.total),
          saleId: dup.id,
          change: money(dup.change),
        };
    }
    throw e;
  }

  return {
    ok: true,
    total,
    saleId,
    change,
    fiscal: autoFiscal && !temServico ? { automatica: true, modelo } : undefined,
  };
}

// ---------------------------------------------------------------------------
// CANCELAMENTO DE VENDA CONCLUÍDA (D64)
//
// Não existia: o motivo de estoque `cancelamento_venda` estava no catálogo e
// nada o usava. Venda errada no caixa ficava valendo — estoque, recebível,
// relatório, base da cobrança — e o "conserto" era ajuste manual de estoque,
// que não mexia no dinheiro.
//
// Ordem deliberada:
//   1. NOTA PRIMEIRO, fora da transação: se a SEFAZ recusar (prazo vencido),
//      nada é desfeito — venda sem nota cancelada com nota autorizada seria
//      inconsistência fiscal. Fora do prazo, o caminho é devolução.
//   2. Uma transação: marca a venda (condicional — dois cliques cancelam uma
//      vez só), devolve o estoque pelo razão, cancela os recebíveis, tira a
//      nota da fila e, se o caixa da venda já foi fechado, registra a saída do
//      dinheiro devolvido no caixa aberto de quem cancela.
//   3. Dinheiro de cartão/PIX volta pela maquininha/banco — o sistema avisa o
//      valor; não estorna sozinho (não há integração de estorno).
// ---------------------------------------------------------------------------

export type CancelResult =
  | { ok: true; jaCancelada: boolean; avisos: string[] }
  | { ok: false; error: string };

class JaCanceladaError extends Error {}

const brl = (n: number) =>
  n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

export async function cancelarVenda(
  s: SaleActor,
  saleId: string,
  motivoRaw: string,
): Promise<CancelResult> {
  const motivo = (motivoRaw ?? "").trim().slice(0, 255);
  // 15 caracteres: o mínimo que a SEFAZ exige na justificativa da NFC-e.
  if (motivo.length < 15)
    return {
      ok: false,
      error: "Descreva o motivo do cancelamento (mínimo 15 caracteres).",
    };

  const sale = await prisma.sale.findUnique({
    where: { id: saleId },
    include: {
      items: true,
      payments: true,
      fiscalDoc: { select: { id: true, status: true, modelo: true } },
      fiscalEmission: { select: { status: true, lockedAt: true } },
      cashSession: { select: { id: true, status: true } },
    },
  });
  if (!sale || sale.organizationId !== s.org)
    return { ok: false, error: "Venda não encontrada." };
  if (sale.canceledAt) return { ok: true, jaCancelada: true, avisos: [] };

  // Nota em transmissão AGORA: cancelar a venda no meio deixaria a nota sair
  // autorizada para uma venda cancelada.
  if (sale.fiscalEmission?.status === "processando")
    return {
      ok: false,
      error:
        "A nota fiscal desta venda está sendo transmitida. Aguarde alguns segundos e tente de novo.",
    };

  const avisos: string[] = [];

  // 1. Nota fiscal autorizada → cancela na SEFAZ antes de mexer em qualquer coisa.
  if (sale.fiscalDoc?.status === "autorizada") {
    const { cancelNfce } = await import("./fiscal-service");
    const { registrarCancelamentoNaFila } = await import("./fiscal-emission");
    const c = await cancelNfce(s.org, sale.fiscalDoc.id, motivo);
    if (!c.ok)
      return {
        ok: false,
        error: `A venda não foi cancelada porque a nota fiscal não pôde ser cancelada: ${c.error}`,
      };
    await registrarCancelamentoNaFila(s.org, sale.fiscalDoc.id, motivo, s.name);
    avisos.push(
      `${sale.fiscalDoc.modelo === "55" ? "NF-e" : "NFC-e"} cancelada na SEFAZ.`,
    );
  }

  // Dinheiro em espécie da venda (líquido do troco — é o que entrou na gaveta).
  const dinheiro =
    sale.payments
      .filter((p) => p.method === "dinheiro")
      .reduce((a, p) => a + centavos(money(p.amount)), 0) / 100;
  const outros = sale.payments.filter(
    (p) => p.method !== "dinheiro" && money(p.amount) > 0,
  );
  // Caixa da venda já conferido: o fechamento gravado não pode mudar. A
  // devolução em dinheiro sai do caixa ABERTO de quem cancela, como sangria.
  const caixaDaVendaFechado =
    dinheiro > 0 && sale.cashSession && sale.cashSession.status !== "aberto";
  const caixaAtual = caixaDaVendaFechado
    ? await getOpenSession(s.org, s.sub)
    : null;
  if (caixaDaVendaFechado && !caixaAtual)
    return {
      ok: false,
      error: `O caixa desta venda já foi fechado e ${brl(dinheiro)} em dinheiro serão devolvidos. Abra o seu caixa para registrar a saída e cancele de novo.`,
    };

  try {
    await orgTx(s.org, async (tx) => {
      const marcou = await tx.sale.updateMany({
        where: { id: saleId, organizationId: s.org, canceledAt: null },
        data: {
          canceledAt: new Date(),
          cancelReason: motivo,
          canceledByName: s.name.slice(0, 120),
        },
      });
      if (marcou.count === 0) throw new JaCanceladaError();

      for (const it of sale.items) {
        if (!it.productId) continue;
        await applyStockMovement(tx, {
          organizationId: s.org,
          productId: it.productId,
          delta: it.quantity,
          reason: "cancelamento_venda",
          refType: "sale",
          refId: saleId,
          actor: { id: s.sub, name: s.name },
          locationId: sale.locationId ?? undefined,
          note: motivo,
        });
      }

      await tx.financialEntry.updateMany({
        where: { organizationId: s.org, saleId },
        data: { status: "cancelado" },
      });

      // Veio de um pedido de venda (D71): o pedido volta a ficar aberto e pode
      // ser faturado de novo (a tentativa nova muda o token da venda).
      const pedidos = await tx.salesOrder.findMany({
        where: { organizationId: s.org, saleId },
        select: { id: true },
      });
      for (const o of pedidos) {
        await tx.salesOrder.update({
          where: { id: o.id },
          data: { status: "aberto", saleId: null, invoicedAt: null, billingAttempt: { increment: 1 } },
        });
        await tx.salesEvent.create({
          data: {
            organizationId: s.org,
            refId: o.id,
            action: "venda_cancelada",
            detail: `Venda #${saleId.slice(-6).toUpperCase()} cancelada: ${motivo}`.slice(0, 300),
            actorName: s.name.slice(0, 120),
          },
        });
      }

      // Nota ainda não emitida: sai da fila (o reenvio não pode emitir
      // nota para venda cancelada).
      await tx.fiscalEmission.updateMany({
        where: {
          organizationId: s.org,
          saleId,
          status: { in: ["pendente", "erro", "rejeitada"] },
        },
        data: { status: "cancelada", proximaTentativa: null, lockedAt: null },
      });

      if (caixaDaVendaFechado && caixaAtual) {
        await tx.cashMovement.create({
          data: {
            sessionId: caixaAtual.id,
            type: "sangria",
            amount: dinheiro,
            reason: `Devolução — venda #${saleId.slice(-6).toUpperCase()} cancelada`.slice(0, 120),
          },
        });
      }
    });
  } catch (e) {
    if (e instanceof JaCanceladaError)
      return { ok: true, jaCancelada: true, avisos: [] };
    throw e;
  }

  if (dinheiro > 0)
    avisos.push(
      caixaDaVendaFechado
        ? `Devolva ${brl(dinheiro)} em dinheiro — registrado como saída no seu caixa.`
        : `Devolva ${brl(dinheiro)} em dinheiro ao cliente — o caixa já desconta.`,
    );
  for (const p of outros)
    avisos.push(
      p.method === "prazo"
        ? `${brl(money(p.amount))} a prazo: os títulos foram cancelados. Se alguma parcela já foi paga, devolva ao cliente.`
        : p.method === "pix"
        ? `Estorne ${brl(money(p.amount))} do PIX pelo banco ou aplicativo de cobrança.`
        : `Estorne ${brl(money(p.amount))} no ${p.method === "credito" ? "crédito" : "débito"} pela maquininha.`,
    );
  return { ok: true, jaCancelada: false, avisos };
}

// ---------------------------------------------------------------------------
// HISTÓRICO DE VENDAS (D64). Só existia o "Vendas recentes" do painel (5
// linhas, sem filtro, sem cancelamento). Lista do dia, com canceladas
// destacadas — a auditoria de um caixa começa por "o que foi vendido hoje".
// ---------------------------------------------------------------------------

export interface VendaRow {
  id: string;
  codigo: string;
  quando: string;
  cliente: string;
  vendedor: string;
  total: number;
  desconto: number;
  pagamentos: string;
  cancelada: boolean;
  motivoCancelamento: string;
  canceladaPor: string;
  nota: string;
}

const PAG_LABEL: Record<string, string> = {
  dinheiro: "Dinheiro",
  credito: "Crédito",
  debito: "Débito",
  pix: "Pix",
  prazo: "A prazo",
};

/** Dia AAAA-MM-DD de Brasília → [início, fim) como instantes reais (T5). */
export function janelaDoDia(dia?: string): { inicio: Date; fim: Date; dia: string } {
  const valido = dia && /^\d{4}-\d{2}-\d{2}$/.test(dia) ? dia : null;
  const hoje = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
  const d = valido ?? hoje;
  const inicio = new Date(`${d}T00:00:00-03:00`);
  return { inicio, fim: new Date(inicio.getTime() + 864e5), dia: d };
}

export async function listarVendasDoDia(
  org: string,
  opts: { dia?: string; userId?: string | null; page?: number },
): Promise<{
  rows: VendaRow[];
  dia: string;
  total: number;
  page: number;
  pageCount: number;
  resumo: { vendas: number; valor: number; canceladas: number };
}> {
  const { inicio, fim, dia } = janelaDoDia(opts.dia);
  const PAGE = 20;
  const where = {
    organizationId: org,
    createdAt: { gte: inicio, lt: fim },
    // Inclui as canceladas de propósito: o histórico precisa mostrá-las.
    canceledAt: undefined,
    ...(opts.userId ? { userId: opts.userId } : {}),
  };
  const page = Math.max(1, Math.trunc(opts.page ?? 1));
  const [total, rows, resumo, canceladas] = await Promise.all([
    prisma.sale.count({ where }),
    prisma.sale.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * PAGE,
      take: PAGE,
      include: {
        payments: true,
        customer: { select: { name: true } },
        seller: { select: { name: true } },
        fiscalDoc: { select: { status: true, numero: true, modelo: true } },
      },
    }),
    // Resumo só das válidas (a extensão tira as canceladas).
    prisma.sale.aggregate({
      where: { ...where, canceledAt: null },
      _sum: { total: true },
      _count: true,
    }),
    prisma.sale.count({ where: { ...where, canceledAt: { not: null } } }),
  ]);
  return {
    dia,
    total,
    page,
    pageCount: Math.max(1, Math.ceil(total / PAGE)),
    resumo: {
      vendas: resumo._count,
      valor: money(resumo._sum.total),
      canceladas,
    },
    rows: rows.map((v) => ({
      id: v.id,
      codigo: `#${v.id.slice(-6).toUpperCase()}`,
      quando: v.createdAt.toLocaleTimeString("pt-BR", {
        timeZone: "America/Sao_Paulo",
        hour: "2-digit",
        minute: "2-digit",
      }),
      cliente:
        v.customer?.name ?? (v.consumerDoc ? `Doc. ${v.consumerDoc}` : "—"),
      vendedor: v.seller?.name ?? "—",
      total: money(v.total),
      desconto: money(v.discount),
      pagamentos: v.payments
        .map((p) => `${PAG_LABEL[p.method] ?? p.method} ${brl(money(p.amount))}`)
        .join(" + "),
      cancelada: Boolean(v.canceledAt),
      motivoCancelamento: v.cancelReason,
      canceladaPor: v.canceledByName,
      nota: v.fiscalDoc
        ? `${v.fiscalDoc.modelo === "55" ? "NF-e" : "NFC-e"} nº ${v.fiscalDoc.numero} · ${v.fiscalDoc.status}`
        : "",
    })),
  };
}
