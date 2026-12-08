import { describe, it, expect, vi } from "vitest";
import { readFileSync, existsSync } from "node:fs";

/**
 * A ligação da instrumentação — testada como ARQUIVO, não como comportamento.
 *
 * É um teste incomum e vale explicar por quê. O que quebrou aqui não foi
 * lógica: foi CONVENÇÃO de framework. O Next só chama `onRequestError` se o
 * arquivo de instrumentação exportar um símbolo com esse nome; só carrega o
 * config do navegador se o arquivo se chamar `instrumentation-client.ts`; só
 * usa `global-error.tsx` se ele estiver em `app/`. Nada disso é chamado por
 * código nosso, então nada disso pode ser verificado chamando código nosso.
 *
 * O estado anterior: `instrumentation.ts` trazia um comentário afirmando que o
 * SDK registrava o handler sozinho. Não registrava. O próprio SDK avisava em
 * TODO build de produção — e o aviso passou meses rolando no log sem ninguém
 * ler. Consequência real: erro de Server Component, que é onde vive quase toda
 * a lógica de servidor deste app, não era reportado. Com a DSN configurada em
 * produção havia 148 dias.
 *
 * Um teste que abre o arquivo e confere a exportação é feio. É também a única
 * coisa que falha no CI em vez de falhar em silêncio na produção.
 */

const ler = (p: string) => readFileSync(p, "utf8");

describe("servidor: onRequestError", () => {
  it("instrumentation.ts exporta onRequestError", () => {
    // Exatamente o que o SDK procura, e com o mesmo critério: ele faz
    // `instrumentationFile.includes("onRequestError")`.
    const s = ler("instrumentation.ts");
    expect(s).toMatch(/export\s+const\s+onRequestError/);
  });

  it("o handler é o do Sentry, não um stub nosso", () => {
    const s = ler("instrumentation.ts");
    expect(s).toMatch(/captureRequestError/);
  });

  it("captureRequestError existe no SDK instalado", async () => {
    // Guarda contra atualização do SDK que renomeie ou remova o símbolo: aí a
    // linha acima continuaria lá, e continuaria não funcionando.
    const Sentry = await import("@sentry/nextjs");
    expect(typeof Sentry.captureRequestError).toBe("function");
    // Importar o SDK inteiro custa ~1 s sozinho e passou de 5 s com a máquina
    // carregada (medido: 5.081 ms durante a suíte E2E). O limite é do import,
    // não do comportamento; o padrão de 5 s tornava o teste intermitente.
  }, 30_000);

  it("register() carrega o config de cada runtime", () => {
    const s = ler("instrumentation.ts");
    expect(s).toMatch(/sentry\.server\.config/);
    expect(s).toMatch(/sentry\.edge\.config/);
  });
});

describe("navegador: instrumentation-client", () => {
  it("exporta onRouterTransitionStart — navegação do App Router", () => {
    const s = ler("instrumentation-client.ts");
    expect(s).toMatch(/export\s+(const|function)\s+onRouterTransitionStart/);
    expect(s).toMatch(/captureRouterTransitionStart/);
  });

  it("o SDK NÃO entra estático no pacote do navegador (desempenho)", () => {
    // Import estático punha ~130 kB comprimidos (SDK + Replay) em TODAS as
    // telas, mesmo sem DSN. O SDK só pode chegar por import dinâmico, sob DSN.
    for (const arq of ["instrumentation-client.ts", "lib/report-error.ts"]) {
      const s = ler(arq);
      expect(s).not.toMatch(/^import\s+\*\s+as\s+Sentry\s+from\s+"@sentry\/nextjs"/m);
      expect(s).toMatch(/import\("@sentry\/nextjs"\)/);
    }
  });

  it("captureRouterTransitionStart existe no entry do NAVEGADOR", () => {
    // Armadilha que custou uma verificação: num `require` de Node o símbolo
    // vem `undefined`, porque o package resolve para o entry do servidor, e
    // lá ele não existe. Um teste que fizesse
    //
    //     expect(typeof Sentry.captureRouterTransitionStart).toBe("function")
    //
    // reprovaria a configuração CERTA — e, pior, convidaria alguém a "consertar"
    // removendo a linha que faz o Next instrumentar navegação.
    //
    // O que dá para afirmar daqui é que o SDK DECLARA o símbolo no lado do
    // cliente. Quem prova que ele chega ao bundle é o build: sem a exportação,
    // o SDK imprime "ACTION REQUIRED" e o aviso volta.
    const d = ler(
      "node_modules/@sentry/nextjs/build/types/client/index.d.ts",
    );
    expect(d).toMatch(/captureRouterTransitionStart/);
  });
  it("o arquivo tem o nome que o Next 15 carrega", () => {
    expect(existsSync("instrumentation-client.ts")).toBe(true);
  });

  it("o nome depreciado não voltou", () => {
    // `sentry.client.config.ts` ainda é lido pelo webpack, mas o SDK avisa que
    // para de funcionar com Turbopack. Se os dois existirem, há duas verdades.
    expect(existsSync("sentry.client.config.ts")).toBe(false);
  });

  it("inicializa o SDK só com DSN, para ficar inerte em dev e CI", () => {
    const s = ler("instrumentation-client.ts");
    expect(s).toMatch(/NEXT_PUBLIC_SENTRY_DSN/);
    expect(s).toMatch(/Sentry\.init/);
  });
});

describe("boundaries do React reportam o que engolem", () => {
  it("existe global-error.tsx — o layout raiz também pode quebrar", () => {
    expect(existsSync("app/global-error.tsx")).toBe(true);
  });

  it("global-error traz html e body próprios", () => {
    // Sem layout para herdar, um global-error sem <html>/<body> não renderiza.
    const s = ler("app/global-error.tsx");
    expect(s).toMatch(/<html/);
    expect(s).toMatch(/<body/);
  });

  it.each([
    ["app/error.tsx", "error-boundary:root"],
    ["app/espaco/[slug]/error.tsx", "error-boundary:espaco"],
    ["app/global-error.tsx", "error-boundary:global"],
  ])("%s reporta em vez de só escrever no console", (arquivo, origem) => {
    // O SDK captura erro NÃO TRATADO. Um boundary TRATA o erro — ele nunca
    // chega ao window.onerror. Sem a chamada explícita, o cliente vê a tela de
    // falha e o painel de erros não registra nada.
    const s = ler(arquivo);
    expect(s).toMatch(/reportarErro\(/);
    expect(s).toContain(origem);
    expect(s).not.toMatch(/console\.error\(\s*["'`]\[error-boundary/);
  });
});
