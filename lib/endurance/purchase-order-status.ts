/**
 * Status do Pedido de Compra — PURO (sem banco / sem server-only), para o
 * serviço (server) e a UI (client). Ciclo de vida:
 *   aberto → [aguardando_aprovacao → aberto | reprovado] → enviado →
 *   confirmado → (parcial) → recebido | cancelado
 */

export const PO_STATUSES = [
  "aberto",
  "aguardando_aprovacao",
  "reprovado",
  "enviado",
  "confirmado",
  "parcial",
  "recebido",
  "cancelado",
] as const;
export type PoStatus = (typeof PO_STATUSES)[number];

const LABEL: Record<string, string> = {
  aberto: "Aberto",
  aguardando_aprovacao: "Aguardando aprovação",
  reprovado: "Reprovado",
  enviado: "Enviado",
  confirmado: "Confirmado",
  parcial: "Parcialmente recebido",
  recebido: "Recebido",
  cancelado: "Cancelado",
};

export function poStatusLabel(s: string): string {
  return LABEL[s] ?? s;
}

/** Status que ainda permitem cancelar / agir sobre o pedido. */
export function poIsOpen(s: string): boolean {
  return s !== "recebido" && s !== "cancelado";
}
