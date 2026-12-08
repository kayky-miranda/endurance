import { defineConfig } from "@playwright/test";
import { loadEnvConfig } from "@next/env";
import { prepararBancoDeTeste, chaveAsaasDeSandbox } from "./tests/e2e/banco-alvo";

// O banco vem do .env.staging.local, e a suíte RECUSA rodar contra o banco do
// .env — que neste projeto é PRODUÇÃO (ela cria e apaga organizações). Só
// depois o .env completa o resto (AUTH_SECRET etc.) sem sobrescrever o banco.
// As chaves de IA são esvaziadas adiante para os fluxos serem determinísticos.
prepararBancoDeTeste();
loadEnvConfig(process.cwd());

// Porta própria e sem reaproveitar servidor: um "npm run dev" já aberto na
// 3000 leria o .env (produção), e a suíte passaria a escrever nele.
const PORTA = 3400;

const CHAVE_ASAAS_SANDBOX = chaveAsaasDeSandbox();

export default defineConfig({
  testDir: "tests/e2e",
  globalTeardown: "./tests/e2e/global-teardown.ts",
  timeout: 120_000,
  expect: { timeout: 15_000 },
  fullyParallel: true,
  use: {
    baseURL: `http://localhost:${PORTA}`,
    locale: "pt-BR",
    trace: "retain-on-failure",
  },
  webServer: {
    command: `npm run dev -- -p ${PORTA}`,
    url: `http://localhost:${PORTA}`,
    reuseExistingServer: false,
    timeout: 180_000,
    env: {
      ...(process.env as Record<string, string>),
      // Vazias = IA desligada → onboarding usa o classificador por palavras-
      // chave e os painéis de IA caem nas heurísticas. Como já estão definidas
      // no ambiente do processo, o .env não as sobrescreve no servidor.
      GEMINI_API_KEY: "",
      GOOGLE_API_KEY: "",
      ANTHROPIC_API_KEY: "",
      AI_PROVIDER: "",
      // Vazia = e-mail em modo STUB (não chama o Resend de verdade). Garante
      // determinismo nos fluxos de verificação/reset/convite — sem isso, o app
      // tentaria enviar e-mail real para endereços @e2e.endurance.test.
      RESEND_API_KEY: "",
      // A suíte faz dezenas de signups do mesmo IP em minutos — relaxa os
      // limites (×100, só fora de produção) para os últimos specs não caírem
      // em "Muitas tentativas de cadastro".
      RATE_LIMIT_RELAXED: "1",
      // O cadastro termina num cartão (AGENTS.md §5.2) e não existe sem
      // gateway. A chave só chega ao servidor se for de SANDBOX; qualquer
      // outra vira vazia, e o cadastro para na etapa do cartão.
      ASAAS_API_KEY: "",
      ASAAS_API_KEY_B64: Buffer.from(CHAVE_ASAAS_SANDBOX).toString("base64"),
      ASAAS_ENV: CHAVE_ASAAS_SANDBOX ? "sandbox" : "",
      // Nenhum provedor externo nos E2E: nota fiscal, PIX e WhatsApp ficam
      // simulados. O .env deste projeto traz tokens reais desses serviços.
      FOCUS_NFE_TOKEN_HOMOLOGACAO: "",
      FOCUS_NFE_TOKEN_PRODUCAO: "",
      FOCUS_NFE_ALLOW_PRODUCTION: "",
      MERCADO_PAGO_ACCESS_TOKEN: "",
      WHATSAPP_TOKEN: "",
      WHATSAPP_ALLOW_SEND: "",
    },
  },
});
