import { defineConfig } from "@playwright/test";
import { loadEnvConfig } from "@next/env";
import {
  prepararBancoDeTeste,
  chaveAsaasDeSandbox,
} from "./tests/e2e/banco-alvo";

/**
 * Medição de navegação entre módulos na BUILD DE PRODUÇÃO (`next start`),
 * contra o staging. Não é teste de regressão: produz números (tempo de clique
 * até o conteúdo, requisições, bytes) em test-results/perf-*.json.
 *
 *   npm run build
 *   DB_QUERY_LOG=1 npx playwright test -c playwright.perf.config.ts
 *
 * Mesma trava da suíte E2E: recusa o banco do .env (produção).
 */
prepararBancoDeTeste();
loadEnvConfig(process.cwd());

const PORTA = 3500;
const CHAVE = chaveAsaasDeSandbox();

export default defineConfig({
  testDir: "tests/perf",
  globalTeardown: "./tests/e2e/global-teardown.ts",
  timeout: 600_000,
  workers: 1,
  use: {
    baseURL: `http://localhost:${PORTA}`,
    locale: "pt-BR",
  },
  webServer: {
    command: `npx next start -p ${PORTA}`,
    url: `http://localhost:${PORTA}`,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: "pipe",
    env: {
      ...(process.env as Record<string, string>),
      GEMINI_API_KEY: "",
      GOOGLE_API_KEY: "",
      ANTHROPIC_API_KEY: "",
      RESEND_API_KEY: "",
      RATE_LIMIT_RELAXED: "1",
      FOCUS_NFE_TOKEN_HOMOLOGACAO: "",
      FOCUS_NFE_TOKEN_PRODUCAO: "",
      MERCADO_PAGO_ACCESS_TOKEN: "",
      WHATSAPP_TOKEN: "",
      ASAAS_API_KEY: "",
      ASAAS_API_KEY_B64: Buffer.from(CHAVE).toString("base64"),
      ASAAS_ENV: CHAVE ? "sandbox" : "",
    },
  },
});
