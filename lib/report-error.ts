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
 * Sem DSN não há para onde reportar: o SDK nem é baixado (ver abaixo). Com
 * DSN, o reporte vai assim que o SDK termina de carregar.
 */

// Import DINÂMICO e só com DSN: o estático punha o SDK inteiro no pacote de
// todas as telas (ver instrumentation-client.ts). Sem DSN o Sentry seria
// inerte de qualquer forma — agora ele simplesmente não é baixado.
const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;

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

  if (!dsn) return;
  void import("@sentry/nextjs").then((Sentry) =>
    Sentry.captureException(error, {
      tags: { origem },
      // O digest é o que o cliente lê na tela ("Código: abc123") e o único
      // identificador que ele consegue repetir no suporte. Sem ele no painel,
      // ligar o relato à falha é impossível.
      extra: error.digest ? { digest: error.digest } : undefined,
    }),
  );
}
