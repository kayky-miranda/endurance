/**
 * Tipos da vitrine de planos, sem dependência de servidor.
 *
 * Existem separados porque `plan-showcase` é `server-only` (lê o banco) e o
 * comparativo dentro do app é componente de cliente: importar o módulo
 * inteiro de lá quebra o build. Só os tipos atravessam a fronteira.
 */

import type { PlanFeature } from "./billing";

export type FormaDePreco =
  | "gratis"
  | "sob-consulta"
  | "fixo"
  | "hibrido"
  | "uso";

export interface PrecoVitrine {
  forma: FormaDePreco;
  mensalidadeCents: number;
  /** Base points sobre o faturamento. 50 = 0,5%. */
  percentualBps: number;
  /** Teto da assinatura, em centavos. 0 = sem teto. */
  tetoCents: number;
}

export interface PlanoVitrine {
  id: string;
  name: string;
  description: string;
  featured: boolean;
  contactSales: boolean;
  /** Versão que está sendo oferecida. Nulo no recuo ao catálogo. */
  planVersionId: string | null;
  versao: number | null;
  preco: PrecoVitrine;
  /** 0 = ilimitado. */
  seats: number;
  extraSeatCents: number | null;
  /** -1 = sem teto. */
  aiCredits: number;
  /** -1 = sem teto. */
  fiscalDocs: number;
  fiscalOverageCents: number;
  /** Linhas de destaque da tabela de preços. */
  destaques: string[];
  adds: PlanFeature[];
  origem: "banco" | "catalogo";
}
