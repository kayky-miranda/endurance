/**
 * Regras PURAS do orçamento ao cliente (D71): contas, situação e parcelas.
 * Sem banco, usadas pela tela (prévia) e pelo servidor (valor que vale).
 * Dinheiro em CENTAVOS inteiros.
 */
import { prazosDaCondicao } from "./purchase-rules";

export const cents = (reais: unknown) => Math.round((Number(reais) || 0) * 100);

export type QuoteStatus =
  | "rascunho"
  | "enviado"
  | "aguardando"
  | "aprovado"
  | "recusado"
  | "expirado"
  | "convertido"
  | "cancelado";

export const QUOTE_LABEL: Record<QuoteStatus, string> = {
  rascunho: "Rascunho",
  enviado: "Enviado ao cliente",
  aguardando: "Aguardando aprovação",
  aprovado: "Aprovado",
  recusado: "Recusado",
  expirado: "Expirado",
  convertido: "Convertido em pedido",
  cancelado: "Cancelado",
};
export const QUOTE_STATUSES = Object.keys(QUOTE_LABEL) as QuoteStatus[];

/** Dia civil em Brasília (AAAA-MM-DD). */
export const diaBrasilia = (d: Date) =>
  new Date(d.getTime() - 3 * 3600_000).toISOString().slice(0, 10);

/** Vale até o FIM do dia da validade. Só vence o que está com o cliente. */
export function situacaoOrcamento(status: string, validUntil: Date, agora = new Date()): QuoteStatus {
  if ((status === "enviado" || status === "aguardando") && diaBrasilia(validUntil) < diaBrasilia(agora))
    return "expirado";
  return status as QuoteStatus;
}

export type QuoteAction = "enviar" | "aguardar" | "aprovar" | "recusar" | "reabrir" | "cancelar";

/** De quais situações cada ação parte, e aonde chega. */
export const ACOES: Record<QuoteAction, { de: QuoteStatus[]; para: QuoteStatus; label: string }> = {
  enviar: { de: ["rascunho"], para: "enviado", label: "Enviar ao cliente" },
  aguardar: { de: ["enviado"], para: "aguardando", label: "Cliente está avaliando" },
  aprovar: { de: ["enviado", "aguardando"], para: "aprovado", label: "Cliente aprovou" },
  recusar: { de: ["enviado", "aguardando", "expirado"], para: "recusado", label: "Cliente recusou" },
  reabrir: { de: ["enviado", "aguardando", "expirado", "recusado"], para: "rascunho", label: "Reabrir para editar" },
  cancelar: { de: ["rascunho", "enviado", "aguardando", "expirado", "aprovado"], para: "cancelado", label: "Cancelar" },
};

export function acoesPossiveis(s: QuoteStatus): QuoteAction[] {
  return (Object.keys(ACOES) as QuoteAction[]).filter((a) => ACOES[a].de.includes(s));
}

export interface ItemCalculo {
  quantity: number;
  unitPrice: number;
  discount?: number;
}

export interface TotaisOrcamento {
  subtotalC: number;
  itemsDiscountC: number;
  discountC: number;
  totalC: number;
  linhasC: number[];
}

/**
 * Desconto do item e depois o geral, sobre o que sobrou. Nenhum desconto passa
 * da sua base. Percentual arredonda uma vez só, no total.
 */
export function calcularOrcamento(
  itens: ItemCalculo[],
  geral: { tipo: string; valor: number } = { tipo: "valor", valor: 0 },
): TotaisOrcamento {
  let subtotalC = 0;
  let itemsDiscountC = 0;
  const linhasC = itens.map((i) => {
    const bruto = Math.max(0, Math.trunc(Number(i.quantity) || 0)) * Math.max(0, cents(i.unitPrice));
    const desc = Math.min(bruto, Math.max(0, cents(i.discount)));
    subtotalC += bruto;
    itemsDiscountC += desc;
    return bruto - desc;
  });
  const base = subtotalC - itemsDiscountC;
  const v = Math.max(0, Number(geral.valor) || 0);
  const discountC = Math.min(
    base,
    geral.tipo === "percentual" ? Math.round((base * Math.min(100, v)) / 100) : cents(v),
  );
  return { subtotalC, itemsDiscountC, discountC, totalC: base - discountC, linhasC };
}

export interface Parcela {
  /** AAAA-MM-DD */
  venc: string;
  valor: number;
}

/**
 * "30/60 dias" sobre o total → parcelas. Condição que não dá para ler vira uma
 * parcela em 30 dias, que o usuário ajusta. A última leva a sobra dos centavos.
 */
export function parcelasDaCondicao(condicao: string, totalC: number, base = new Date()): Parcela[] {
  if (totalC <= 0) return [];
  const prazos = prazosDaCondicao(condicao) ?? [30];
  const cada = Math.floor(totalC / prazos.length);
  const hoje = new Date(`${diaBrasilia(base)}T12:00:00Z`).getTime();
  return prazos.map((d, i) => ({
    venc: new Date(hoje + d * 864e5).toISOString().slice(0, 10),
    valor: (i === prazos.length - 1 ? totalC - cada * (prazos.length - 1) : cada) / 100,
  }));
}
