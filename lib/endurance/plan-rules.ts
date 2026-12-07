/**
 * Regras do catálogo comercial que NÃO tocam o banco.
 *
 * Mora separado de `plan-admin` por um motivo concreto: a tela de planos é
 * um componente de cliente e precisa saber se uma versão está travada para
 * decidir entre "editar rascunho" e um cadeado. `plan-admin` é
 * `server-only` (importa Prisma), e importá-lo do cliente quebra o build.
 *
 * A alternativa seria calcular a situação no servidor e mandar um booleano
 * pronto. Seria pior: a MESMA função decide o que a tela mostra e o que a
 * action aceita, então os dois nunca discordam sobre o que é editável.
 */

import type { EstrategiaPreco } from "./billing-engine";

export const ESTRATEGIAS: EstrategiaPreco[] = ["FIXED", "HYBRID", "USAGE_BASED"];

/** Campos comerciais de uma versão. Espelha `PlanVersion`, sem identidade. */
export interface DadosDaVersao {
  estrategia: EstrategiaPreco;
  mensalidadeCents: number;
  percentualBps: number;
  tetoCents: number;
  seats: number;
  extraSeatCents: number | null;
  aiCredits: number;
  fiscalDocs: number;
  fiscalOverageCents: number;
  adds: string[];
  highlights: string[];
  notes: string;
}

export type Resultado<T> =
  | { ok: true; valor: T; avisos: string[] }
  | { ok: false; error: string };


/**
 * Coerência interna dos dados de uma versão. Pura: não toca banco.
 *
 * Recusa o que o motor de preço IGNORARIA em silêncio. Uma versão FIXED com
 * `percentualBps = 50` não cobra 0,5% de nada — `calcularAssinatura` só lê o
 * percentual quando a estratégia é HYBRID. O administrador que digitou aquele
 * 50 acha que configurou receita variável, e a fatura sai sem ela. Erro que
 * aparece no fim do mês, em dinheiro, é erro que tem de virar recusa no
 * formulário.
 *
 * Devolve a mensagem de erro (pt-BR) ou `null`.
 */
export function validarDados(d: DadosDaVersao): string | null {
  const inteiro = (n: number) => Number.isInteger(n);

  if (!ESTRATEGIAS.includes(d.estrategia))
    return "Estratégia de preço inválida.";
  if (!inteiro(d.mensalidadeCents) || d.mensalidadeCents < 0)
    return "Mensalidade tem de ser um número inteiro de centavos, não negativo.";
  if (!inteiro(d.percentualBps) || d.percentualBps < 0 || d.percentualBps > 10_000)
    return "Percentual tem de estar entre 0 e 10000 base points (0% a 100%).";
  if (!inteiro(d.tetoCents) || d.tetoCents < 0)
    return "Teto tem de ser um número inteiro de centavos, não negativo.";

  if (d.estrategia === "FIXED" && d.percentualBps > 0)
    return "Plano FIXED não cobra percentual: o valor informado seria ignorado. Use HYBRID.";
  if (d.estrategia === "USAGE_BASED" && d.mensalidadeCents > 0)
    return "Plano USAGE_BASED não cobra mensalidade: o valor informado seria ignorado.";
  if (d.tetoCents > 0 && d.tetoCents < d.mensalidadeCents)
    return "Teto abaixo da mensalidade cobraria menos que o valor fixo do plano.";

  if (!inteiro(d.seats) || d.seats < 0)
    return "Usuários inclusos tem de ser inteiro (0 = ilimitado).";
  if (
    d.extraSeatCents != null &&
    (!inteiro(d.extraSeatCents) || d.extraSeatCents < 0)
  )
    return "Preço do usuário adicional tem de ser inteiro de centavos.";
  if (!inteiro(d.aiCredits) || d.aiCredits < -1)
    return "Créditos de IA tem de ser inteiro (-1 = sem teto).";
  if (!inteiro(d.fiscalDocs) || d.fiscalDocs < -1)
    return "Documentos fiscais tem de ser inteiro (-1 = sem teto).";
  if (!inteiro(d.fiscalOverageCents) || d.fiscalOverageCents < 0)
    return "Preço do documento excedente tem de ser inteiro de centavos.";

  return null;
}

/** Observações que não impedem salvar, mas o administrador deve ler. */
export function avisosDosDados(d: DadosDaVersao): string[] {
  const avisos: string[] = [];
  if (d.estrategia === "HYBRID" && d.percentualBps === 0)
    avisos.push("HYBRID com percentual zero cobra igual a um plano FIXED.");
  if (d.tetoCents > 0 && d.estrategia !== "HYBRID")
    avisos.push("Teto só tem efeito quando há percentual sobre vendas.");
  if (d.fiscalDocs === 0)
    avisos.push("Franquia de 0 documentos: toda nota emitida vira excedente.");
  if (d.seats === 0) avisos.push("0 usuários inclusos significa ILIMITADO.");
  if (d.aiCredits === -1) avisos.push("Créditos de IA sem teto.");
  return avisos;
}

export interface VersaoParaAdmin {
  id: string;
  planId: string;
  version: number;
  effectiveFrom: Date;
  effectiveTo: Date | null;
  dados: DadosDaVersao;
  /** Quantas assinaturas apontam para esta versão. */
  contratos: number;
}

export type SituacaoDaVersao = "rascunho" | "vigente" | "encerrada";

export function situacaoDaVersao(
  v: { effectiveFrom: Date; effectiveTo: Date | null },
  em: Date = new Date(),
): SituacaoDaVersao {
  if (v.effectiveFrom > em) return "rascunho";
  if (v.effectiveTo && v.effectiveTo <= em) return "encerrada";
  return "vigente";
}

/**
 * Se esta versão pode ser alterada no lugar, e por que não.
 *
 * Duas condições, as duas necessárias:
 *
 * 1. Ainda não entrou em vigor. Editar uma versão vigente reprecifica todo
 *    contrato novo do dia sem deixar rastro de que mudou — e o cliente que
 *    assinou às 10h e o que assinou às 15h teriam preços diferentes sob o
 *    mesmo número de versão, que é justamente o que a versão deveria provar.
 * 2. Nenhuma assinatura aponta para ela. Mesmo com início no futuro, uma
 *    assinatura já vinculada transforma a edição em alteração retroativa de
 *    contrato.
 */
export function versaoEditavel(
  v: { effectiveFrom: Date; effectiveTo: Date | null; contratos: number },
  em: Date = new Date(),
): { editavel: boolean; motivo: string } {
  const situacao = situacaoDaVersao(v, em);
  if (situacao === "vigente")
    return {
      editavel: false,
      motivo:
        "Versão em vigor não é editável. Crie uma versão nova para mudar o preço.",
    };
  if (situacao === "encerrada")
    return {
      editavel: false,
      motivo:
        "Versão encerrada é histórico de contrato: nunca é editável.",
    };
  if (v.contratos > 0)
    return {
      editavel: false,
      motivo: `${v.contratos} assinatura(s) já apontam para esta versão.`,
    };
  return { editavel: true, motivo: "" };
}
