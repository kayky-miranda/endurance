/**
 * Um lugar só para reportar erro que um boundary do React engoliu.
 *
 * ──────────────────────────────────────────────────────────────────────────
 * O problema que isto resolve
 * ──────────────────────────────────────────────────────────────────────────
 *
 * O SDK do navegador captura erro NÃO TRATADO. Um boundary do React (`error.tsx`,
 * `global-error.tsx`) por definição TRATA o erro: ele o pega, troca a árvore
 * pela tela de falha, e o erro nunca chega ao `window.onerror`. O resultado é o
 * pior possível para quem opera: o cliente vê "algo deu errado", e o painel de
 * erros não registra nada. A tela de falha mais bonita do mundo não ajuda se
 * ninguém souber que ela apareceu.
 *
 * Os boundaries deste projeto faziam `console.error` e nada mais — o que no
 * servidor vai para o log do Vercel e no navegador do cliente vai para lugar
 * nenhum.
 *
 * `Sentry.captureException` é seguro de chamar sem DSN: fica inerte. Por isso
 * esta função não pergunta se o Sentry está configurado — chamar sempre é mais
 * barato que manter um `if` que alguém vai esquecer de atualizar quando a
 * credencial chegar.
 */

import * as Sentry from "@sentry/nextjs";

/**
 * @param origem  de onde veio, no formato `error-boundary:<escopo>` — é o que
 *                separa, no painel, uma falha da landing de uma falha dentro
 *                do espaço de trabalho de um cliente.
 */
export function reportarErro(
  origem: string,
  error: Error & { digest?: string },
): void {
  // Continua indo para o console: no servidor é o log do Vercel, e em
  // desenvolvimento é a única coisa que existe.
  console.error(`[${origem}]`, error);

  Sentry.captureException(error, {
    tags: { origem },
    // O digest é o que o cliente lê na tela ("Código: abc123") e o único
    // identificador que ele consegue repetir no suporte. Sem ele no painel,
    // ligar o relato à falha é impossível.
    extra: error.digest ? { digest: error.digest } : undefined,
  });
}
