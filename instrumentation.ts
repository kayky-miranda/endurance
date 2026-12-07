// Hook do Next 15 para inicializar instrumentação (Sentry) no startup do
// servidor. Lê o config certo pra cada runtime.
import * as Sentry from "@sentry/nextjs";

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("./sentry.server.config");
  }
  if (process.env.NEXT_RUNTIME === "edge") {
    await import("./sentry.edge.config");
  }
}

/**
 * Erros de Server Component e de rota — o hook `onRequestError` do Next 15.
 *
 * O comentário que estava aqui antes afirmava que o `register()` acima já
 * registrava este handler automaticamente na v10 do SDK. **Não registra.** O
 * próprio SDK avisa o contrário em todo build, e o aviso aparecia no log de
 * produção sem que ninguém o lesse:
 *
 *   [@sentry/nextjs] Could not find `onRequestError` hook in instrumentation
 *   file. This indicates outdated configuration of the Sentry SDK.
 *
 * E não é só textual: o Next só CHAMA `onRequestError` se o arquivo de
 * instrumentação o exportar. Sem esta linha, nenhum erro de Server Component —
 * que é onde vive quase toda a lógica de servidor deste app — seria reportado,
 * mesmo com a DSN configurada. Falha silenciosa exatamente no lugar que a
 * instrumentação existe para iluminar.
 */
export const onRequestError = Sentry.captureRequestError;
