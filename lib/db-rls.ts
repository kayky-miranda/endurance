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

/**
 * UM armazenamento para o processo inteiro. O Next pode carregar este arquivo
 * mais de uma vez (camadas diferentes do mesmo servidor). Com um
 * AsyncLocalStorage por cópia, o `comEscopo` de uma rota gravava numa cópia e
 * a extensão do Prisma lia de outra: a consulta saía sem escopo e, com
 * DB_RLS=on, voltava VAZIA. Os scripts não pegavam (lá só há uma cópia); as
 * telas logadas escapavam porque também acham a empresa pelo login. Medido no
 * link público do orçamento: orgTx devolvia 1, comEscopo + prisma devolvia 0.
 */
const globalEscopo = globalThis as unknown as { __enduranceEscopo?: AsyncLocalStorage<Escopo> };
const als = (globalEscopo.__enduranceEscopo ??= new AsyncLocalStorage<Escopo>());

export const escopoAtual = () => als.getStore();

/** Liga o escopo para o resto do contexto assíncrono. Usado pelo getSession. */
export function entrarNoEscopo(orgId: string): void {
  if (!orgId) return;
  als.enterWith({ orgId, emTransacao: false });
}

/** Roda `fn` com o escopo dado, sem afetar o que vem depois. */
/**
 * Roda `fn` com o escopo da empresa ativo — e ESPERA o resultado dentro dele.
 *
 * O `await` aqui dentro não é enfeite. As promessas do Prisma são preguiçosas:
 * `() => prisma.user.update(...)` devolve uma PrismaPromise que ainda não foi
 * despachada. Sem o await, o `als.run` terminava, o contexto fechava, e a
 * consulta só era disparada depois — já sem escopo. O RLS então escondia a
 * linha e o Prisma devolvia P2025, "registro não encontrado".
 *
 * Foi assim que o LOGIN quebrou com DB_RLS=on: ele grava o último acesso com
 * `comEscopo(org, () => prisma.user.update(...))`, sem async, e tomava 500.
 * Operações de leitura mascaravam o defeito porque devolvem lista vazia em
 * vez de erro.
 */
export function comEscopo<T>(
  orgId: string,
  fn: () => T | Promise<T>,
): Promise<T> {
  return als.run({ orgId, emTransacao: false }, async () => await fn());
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

/**
 * Escopo do REQUEST, quando a cadeia assíncrona não tem um (B7).
 *
 * `entrarNoEscopo` (chamado pelo getSession) usa `enterWith`, e o escopo que
 * ele liga NÃO volta para quem chamou: o getSession faz `await` antes de ligar,
 * e a continuação do chamador roda no contexto antigo. Medido: depois de
 * `await getSession()`, `escopoAtual()` é undefined. Com DB_RLS=on toda
 * consulta das páginas saía sem escopo — e o RLS devolvia VAZIO, sem erro.
 *
 * A saída é tirar a empresa do próprio request: o cookie de sessão, com o JWT
 * ASSINADO verificado — a mesma fonte do getSession. Fora de um request
 * (scripts, testes) `cookies()` lança e o resultado é null: nada muda para
 * quem já usa `comEscopo`/`orgTx`, que continuam tendo precedência.
 *
 * Import dinâmico: auth importa db, e db importa este arquivo — o ciclo só
 * existe em tempo de carga, não na chamada.
 */
export async function escopoDoRequest(): Promise<string | null> {
  try {
    const { cookies } = await import("next/headers");
    const store = await cookies();
    const { SESSION_COOKIE, verifySession } = await import("./auth");
    const token = store.get(SESSION_COOKIE)?.value;
    if (!token) return null;
    const claims = await verifySession(token);
    return claims?.org ?? null;
  } catch {
    return null;
  }
}
