// Sentry — navegador. Roda no cliente; sem DSN pública o SDK fica inerte.
//
// O arquivo se chamava `sentry.client.config.ts`. O SDK avisava em todo build
// que esse nome está depreciado e PARA DE FUNCIONAR com Turbopack, que é para
// onde o Next está indo. Renomear agora custa um `git mv`; descobrir depois,
// quando o build mudar de bundler, custa não ter erro de navegador nenhum
// reportado sem ninguém notar.
//
// Carregamento SOB DEMANDA (desempenho, 08/12). O `import * as Sentry` no topo
// punha o SDK inteiro — com o Replay — no pacote compartilhado de TODAS as
// telas: ~130 kB comprimidos baixados e interpretados em cada carga, mesmo com
// o SDK inerte por falta de DSN (o caso da produção). Agora o SDK só entra no
// pacote se a DSN existir no build, e mesmo assim carrega depois da tela.
const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;

type GanchoDeNavegacao = (href: string, navigationType: string) => void;
let ganchoDeNavegacao: GanchoDeNavegacao | undefined;

if (dsn) {
  void import("@sentry/nextjs").then((Sentry) => {
    Sentry.init({
      dsn,
      environment: process.env.NEXT_PUBLIC_SENTRY_ENV || process.env.NODE_ENV,
      tracesSampleRate: 0.05,
      // Replay de sessão só em erro — economiza cota e respeita privacidade.
      replaysSessionSampleRate: 0,
      replaysOnErrorSampleRate: 0.1,
      integrations: [
        Sentry.replayIntegration({
          // Mascara textos e mídia por padrão (LGPD/PII).
          maskAllText: true,
          blockAllMedia: true,
        }),
      ],
      ignoreErrors: [
        "ResizeObserver loop limit exceeded",
        "Non-Error promise rejection captured",
        // Erros típicos de extensões de navegador
        /chrome-extension/i,
        /moz-extension/i,
      ],
      release: process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA,
    });
    ganchoDeNavegacao = Sentry.captureRouterTransitionStart;
  });
}

/**
 * Navegações do App Router.
 *
 * Sem este hook, o Sentry não sabe que uma transição de rota começou: as
 * transações de navegação do lado do cliente simplesmente não existem, e o SDK
 * avisa "ACTION REQUIRED" em todo build. Mesma família de defeito que o
 * `onRequestError` do servidor — convenção de framework que nenhum código
 * nosso chama, e que por isso nenhum teste de comportamento pegaria.
 */
export function onRouterTransitionStart(href: string, navigationType: string) {
  ganchoDeNavegacao?.(href, navigationType);
}
