import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Escopo de empresa para o RLS do banco.
 *
 * O isolamento multi-empresa sempre viveu só na aplicação: todo `where` leva
 * `organizationId`. Funciona enquanto ninguém esquece. O RLS move a garantia
 * para o Postgres, que não esquece — mas o banco precisa saber DE QUEM é o
 * request, e é isso que este arquivo carrega.
 *
 * Por que AsyncLocalStorage e não um parâmetro: são 782 chamadas ao Prisma. Um
 * parâmetro novo em todas seria uma migração enorme cujo único erro possível é
 * silencioso — a chamada que ficasse para trás continuaria funcionando, sem
 * escopo. Com ALS o escopo viaja pelo contexto assíncrono do request.
 *
 * Por que `enterWith` dentro do getSession e não um wrapper em cada rota: o
 * getSession já é o gargalo por onde todo caminho autenticado passa. Se o
 * escopo vazasse para um contexto vizinho, o efeito seria uma consulta
 * devolvendo ZERO linhas, nunca a linha de outra empresa — a política compara
 * igualdade com o dono real da linha. O modo de falha é perda de dado na tela,
 * que aparece na hora, não vazamento, que não aparece nunca.
 */

interface Escopo {
  orgId: string;
  /**
   * Já existe uma transação interativa aberta com o escopo aplicado. A
   * extensão não pode abrir outra por cima: seria uma segunda conexão, fora
   * da transação do chamador, e o `SET LOCAL` não valeria para ela.
   */
  emTransacao: boolean;
}

const als = new AsyncLocalStorage<Escopo>();

export const escopoAtual = () => als.getStore();

/** Liga o escopo para o resto do contexto assíncrono. Usado pelo getSession. */
export function entrarNoEscopo(orgId: string): void {
  if (!orgId) return;
  als.enterWith({ orgId, emTransacao: false });
}

/** Roda `fn` com o escopo dado, sem afetar o que vem depois. */
export function comEscopo<T>(orgId: string, fn: () => T): T {
  return als.run({ orgId, emTransacao: false }, fn);
}

/**
 * Marca "já estou dentro de uma transação com escopo aplicado". Chamado pelo
 * `orgTx`, não pelos call-sites.
 */
export function dentroDaTransacao<T>(orgId: string, fn: () => T): T {
  return als.run({ orgId, emTransacao: true }, fn);
}

/**
 * O RLS só entra em vigor quando o app conecta com o papel restrito. Enquanto
 * a DATABASE_URL apontar para o papel dono (que tem BYPASSRLS), as políticas
 * existem no banco e não afetam nada — o que torna a virada um único env var,
 * e a volta atrás o mesmo env var. Sem migração de ida e volta.
 */
export const rlsLigado = process.env.DB_RLS === "on";

/** SQL que fixa o escopo pela duração da transação (`is_local = true`). */
export const SQL_SET_ESCOPO = `SELECT set_config('app.org_id', $1, true)`;
