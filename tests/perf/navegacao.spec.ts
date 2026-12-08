import { test } from "@playwright/test";
import { writeFileSync, mkdirSync } from "node:fs";
import { signupWorkspace, verifyOwnerEmail } from "../e2e/helpers";

/**
 * Tempo de navegação entre módulos, como o usuário sente: do CLIQUE no menu
 * lateral até o título do módulo novo aparecer com o conteúdo do servidor.
 *
 * Duas voltas pelos mesmos módulos: a 1ª é a primeira visita (compila nada —
 * é build de produção — mas o servidor ainda não serviu aquela rota); a 2ª é
 * a volta a módulos já visitados. Para cada transição: tempo, requisições e
 * bytes transferidos. Resultado em test-results/perf-<PERF_ROTULO>.json.
 */
const MODULOS = [
  "produtos",
  "estoque",
  "movimentacoes",
  "caixa",
  "crm",
  "financeiro",
  "relatorios",
  "fornecedores",
  "compras",
  "nfce",
];

test("navegação entre módulos", async ({ page }) => {
  const rotulo = process.env.PERF_ROTULO ?? "medicao";
  const { slug, email } = await signupWorkspace(page, "Perf Navegação", {
    withCredentials: true,
  });
  await verifyOwnerEmail(page, email);
  await page.goto(`/espaco/${slug}`);
  await page.waitForLoadState("networkidle");

  const errosDaPagina: string[] = [];
  page.on("pageerror", (e) => errosDaPagina.push(e.message.slice(0, 200)));
  page.on("console", (m) => {
    if (m.type() === "error") errosDaPagina.push(m.text().slice(0, 200));
  });
  page.on("console", (m) => {
    if (m.text().startsWith("TRAVOU")) console.log(m.text());
  });
  let reqs = 0;
  let bytes = 0;
  // Tempo de SERVIDOR da navegação: a requisição RSC da página nova.
  let rscMs = 0;
  page.on("requestfinished", (req) => {
    const h = req.headers();
    if (h["rsc"] === "1" && !h["next-router-prefetch"]) {
      const t = req.timing();
      rscMs = Math.max(rscMs, Math.round(t.responseEnd - t.requestStart));
    }
  });
  page.on("response", async (r) => {
    reqs++;
    const len = Number(r.headers()["content-length"] ?? 0);
    if (len) bytes += len;
    else {
      try {
        bytes += (await r.body()).length;
      } catch {
        /* resposta sem corpo */
      }
    }
  });

  const resultados: {
    volta: number;
    modulo: string;
    ms: number;
    requisicoes: number;
    kb: number;
    servidorMs: number;
  }[] = [];

  for (const volta of [1, 2]) {
    for (const m of MODULOS) {
      const link = page.locator(`nav a[href="/espaco/${slug}/m/${m}"]`).first();
      if ((await link.count()) === 0) continue;
      // Separador no log do servidor (DB_QUERY_LOG=1): o health faz SELECT 1.
      await page.request.get(`/api/health?marca=${volta}-${m}`);
      console.log(`MARCA>> ${volta}-${m}`);
      reqs = 0;
      bytes = 0;
      rscMs = 0;
      // Medido DENTRO do navegador: performance.now() no clique e um laço por
      // quadro até a tela nova estar pronta (URL do módulo, nada com
      // aria-busy, conteúdo presente). Sem a espera própria do Playwright.
      const alvo = `/espaco/${slug}/m/${m}`;
      const ms = await page.evaluate(
        (destino) =>
          new Promise<number>((res) => {
            const a = document.querySelector<HTMLAnchorElement>(
              `nav a[href="${destino}"]`,
            )!;
            const t0 = performance.now();
            a.click();
            const pronto = () =>
              location.pathname === destino &&
              !document.querySelector("main [aria-busy='true']") &&
              (document.querySelector("main")?.textContent?.length ?? 0) > 40;
            const laco = () => {
              if (pronto()) return res(Math.round(performance.now() - t0));
              // Travou: devolve -1 com o que se via, em vez de pendurar.
              if (performance.now() - t0 > 20_000) {
                console.log(
                  "TRAVOU",
                  location.pathname,
                  document.querySelector("main")?.textContent?.length,
                  !!document.querySelector("main [aria-busy='true']"),
                );
                return res(-1);
              }
              requestAnimationFrame(laco);
            };
            requestAnimationFrame(laco);
          }),
        alvo,
      );
      if (ms < 0) {
        await page.screenshot({
          path: `test-results/travou-${volta}-${m}.png`,
          fullPage: true,
        });
        console.log(
          "TRAVOU-URL",
          page.url(),
          "erros:",
          errosDaPagina.slice(-3).join(" | "),
        );
      }
      // Deixa terminar o que a tela ainda busca, para contar requisições.
      await page.waitForLoadState("networkidle").catch(() => {});
      resultados.push({
        volta,
        modulo: m,
        ms,
        requisicoes: reqs,
        kb: Math.round(bytes / 1024),
        servidorMs: rscMs,
      });
    }
  }

  const media = (v: number) => {
    const xs = resultados.filter((r) => r.volta === v).map((r) => r.ms);
    return Math.round(xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length));
  };
  const mediana = (v: number) => {
    const xs = resultados
      .filter((r) => r.volta === v)
      .map((r) => r.ms)
      .sort((a, b) => a - b);
    return xs[Math.floor(xs.length / 2)] ?? 0;
  };

  // Carregamento inicial (página inteira) de um módulo: TTFB, LCP e JS.
  const inicial = await page.goto(`/espaco/${slug}/m/estoque`);
  await page.waitForLoadState("networkidle");
  const nav = await page.evaluate(() => {
    const n = performance.getEntriesByType(
      "navigation",
    )[0] as PerformanceNavigationTiming;
    const js = performance
      .getEntriesByType("resource")
      .filter(
        (r) => (r as PerformanceResourceTiming).initiatorType === "script",
      )
      .reduce(
        (s, r) => s + ((r as PerformanceResourceTiming).transferSize || 0),
        0,
      );
    return {
      ttfb: Math.round(n.responseStart - n.requestStart),
      domContentLoaded: Math.round(n.domContentLoadedEventEnd),
      load: Math.round(n.loadEventEnd),
      jsKb: Math.round(js / 1024),
    };
  });
  const lcp = await page.evaluate(
    () =>
      new Promise<number>((res) => {
        new PerformanceObserver((l) => {
          const e = l.getEntries();
          res(Math.round(e[e.length - 1].startTime));
        }).observe({ type: "largest-contentful-paint", buffered: true });
        setTimeout(() => res(-1), 3000);
      }),
  );

  const resumo = {
    rotulo,
    quando: new Date().toISOString(),
    status: inicial?.status(),
    volta1: { media: media(1), mediana: mediana(1) },
    volta2: { media: media(2), mediana: mediana(2) },
    servidorMedio: Math.round(
      resultados.reduce((a, r) => a + r.servidorMs, 0) /
        Math.max(1, resultados.length),
    ),
    requisicoesMedias: +(
      resultados.reduce((a, r) => a + r.requisicoes, 0) /
      Math.max(1, resultados.length)
    ).toFixed(1),
    carregamentoInicial: { ...nav, lcp },
    transicoes: resultados,
  };
  mkdirSync("test-results", { recursive: true });
  writeFileSync(
    `test-results/perf-${rotulo}.json`,
    JSON.stringify(resumo, null, 2),
  );
  console.log(
    "PERF>>",
    JSON.stringify({
      rotulo,
      volta1: resumo.volta1,
      volta2: resumo.volta2,
      servidorMedio: resumo.servidorMedio,
      requisicoesMedias: resumo.requisicoesMedias,
      inicial: resumo.carregamentoInicial,
    }),
  );
  console.log(
    "TRANS>>",
    JSON.stringify(
      resultados
        .filter((r) => r.volta === 1)
        .map((r) => [r.modulo, r.ms, r.servidorMs, r.requisicoes]),
    ),
  );
});
