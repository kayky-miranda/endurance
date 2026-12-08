/**
 * Peças PURAS da cobrança avulsa de fatura (1.9): referência externa, mínimo
 * do gateway e o valor que cabe cobrar fora da assinatura recorrente.
 *
 * Sem `server-only` e sem dependências de propósito: o adapter do gateway, o
 * webhook, o serviço e os testes leem daqui, e nenhum deles pode puxar o
 * outro por tabela (billing-provider importa os adapters — um import de volta
 * seria circular).
 */

/**
 * Prefixo da referência externa de uma cobrança avulsa de fatura.
 *
 * A assinatura usa `externalReference = orgId`, e o webhook aplica o evento de
 * pagamento na ASSINATURA a partir dele — "active" renova o período. Se a
 * cobrança avulsa usasse o mesmo valor, o cliente pagar a participação do mês
 * giraria o ciclo da assinatura, e um atraso nela marcaria a conta inteira
 * como inadimplente. O prefixo é o que permite ao webhook separar os dois.
 */
export const INVOICE_REF_PREFIX = "invoice:";

export function invoiceExternalReference(invoiceId: string): string {
  return `${INVOICE_REF_PREFIX}${invoiceId}`;
}

/** Devolve o id da fatura se a referência for de cobrança avulsa; senão null. */
export function invoiceIdFromReference(ref: string): string | null {
  return ref.startsWith(INVOICE_REF_PREFIX)
    ? ref.slice(INVOICE_REF_PREFIX.length) || null
    : null;
}

/**
 * Menor valor que o gateway aceita numa cobrança avulsa em que o cliente
 * escolhe a forma de pagamento. Medido no sandbox do Asaas em 08/12/2026:
 * R$ 4,99 é recusado com "O valor mínimo… é R$ 5,00", R$ 5,00 é aceito.
 */
export const MIN_CHARGE_CENTS = 500;

/** Forma mínima de uma linha de fatura para os cálculos daqui. */
export interface LinhaCobravel {
  kind: string;
  totalCents: number;
}

/**
 * Parte da fatura que a assinatura recorrente JÁ cobra: as linhas
 * `assinatura` (a mensalidade fixa). Participação, teto, excedentes,
 * adicionais e descontos ficam de fora.
 */
export function parteRecorrenteCents(linhas: LinhaCobravel[]): number {
  return linhas
    .filter((l) => l.kind === "assinatura")
    .reduce((t, l) => t + l.totalCents, 0);
}

/**
 * Quanto cobrar AVULSO: o total da fatura menos a parte que a assinatura
 * recorrente já cobra. Nunca negativo.
 *
 * Por que subtrair em vez de somar as linhas variáveis: o total já carrega o
 * teto (linha negativa) e o crédito aplicado (desconto), e somar à mão abriria
 * a porta para uma conta que diverge da fatura que o cliente recebeu.
 */
export function valorAvulsoCents(
  totalCents: number,
  linhas: LinhaCobravel[],
): number {
  return Math.max(0, totalCents - parteRecorrenteCents(linhas));
}
