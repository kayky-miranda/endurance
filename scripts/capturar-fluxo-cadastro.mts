/**
 * Captura, tela a tela, o fluxo de cadastro de um novo cliente.
 *
 *   npx tsx --conditions=react-server scripts/capturar-fluxo-cadastro.mts
 *
 * Roda contra um servidor de desenvolvimento em http://localhost:3300 e grava
 * PNGs em endurance-prints/fluxo-cadastro/.
 *
 * ATENÇÃO — este script CRIA uma empresa de verdade no banco para onde o
 * servidor aponta, porque as telas das etapas 2 e 3 só existem com conta
 * criada. Ele não apaga nada: a remoção é um passo separado e consciente
 * (limpar-fluxo-cadastro), para ninguém rodar isto sem saber o que fica para
 * trás. Se o servidor apontar para produção, é em produção que a empresa
 * nasce.
 *
 * Playwright puro, sem importar o Prisma: assim o script funciona contra
 * qualquer versão do código, inclusive uma em que o schema local e o do banco
 * estejam diferentes.
 */
import { chromium, type Page } from "playwright";
import { mkdirSync } from "node:fs";

const BASE = "http://localhost:3300";
const SAIDA = "C:/Users/kayky/Downloads/endurance-prints/fluxo-cadastro";

/** Dados fictícios, consistentes do começo ao fim. */
const CLIENTE = {
  nome: "Mariana Alves de Souza",
  // Domínio reservado (RFC 2606): o e-mail de verificação não chega a
  // ninguém real, mesmo com o Resend configurado.
  email: "mariana@mercadinhodabarra.example",
  telefone: "(19) 98877-6655",
  senha: "barra2026",
  razao: "Mercadinho da Barra Comercio de Alimentos LTDA",
  fantasia: "Mercadinho da Barra",
  segmento: "Comércio",
  uf: "SP",
  cidade: "Campinas",
};

const DESCRICAO_RUIM =
  "Tenho um mercadinho de bairro em Campinas, SP. Somos 6 funcionarios, " +
  "vendemos no balcao e no caixa com leitor de codigo de barras. Controlamos " +
  "estoque de hortifruti, mercearia e bebidas, compramos de uns 12 " +
  "fornecedores e emitimos nota fiscal em toda venda. Hoje controlo tudo em " +
  "caderno e planilha, e minha maior dificuldade e saber o que esta acabando " +
  "e quanto sobra no fim do mes.";

const DESCRICAO_BOA =
  "Somos um comercio varejista de alimentos: um mercadinho de bairro em " +
  "Campinas, SP, com 6 funcionarios. Vendemos no balcao e no caixa com leitor " +
  "de codigo de barras. Controlamos estoque de hortifruti, mercearia e " +
  "bebidas, compramos de uns 12 fornecedores e emitimos nota fiscal do " +
  "consumidor em toda venda. Hoje controlo tudo em caderno e planilha; minha " +
  "maior dificuldade e saber o que esta acabando e quanto sobra no fim do mes.";

let n = 0;
async function tirar(page: Page, nome: string) {
  n += 1;
  const arquivo = `${SAIDA}/${String(n).padStart(2, "0")}-${nome}.png`;
  await page.screenshot({ path: arquivo });
  console.log(`  ${String(n).padStart(2, "0")} ${nome}`);
}

/** O banner de cookies tapa o conteúdo; escondido por CSS, nada é aceito. */
async function esconderBanner(page: Page) {
  await page.addStyleTag({
    content:
      '[class*="fixed"]:has-text("Usamos cookies"), .cookie-consent { display: none !important; }',
  });
  await page
    .locator("text=Usamos cookies neste site")
    .first()
    .evaluate((el) => {
      let n: HTMLElement | null = el as HTMLElement;
      while (n && getComputedStyle(n).position !== "fixed")
        n = n.parentElement as HTMLElement | null;
      (n ?? (el as HTMLElement)).style.display = "none";
    })
    .catch(() => {});
}

mkdirSync(SAIDA, { recursive: true });

const browser = await chromium.launch();
const ctx = await browser.newContext({
  viewport: { width: 1280, height: 1750 },
  deviceScaleFactor: 2,
  locale: "pt-BR",
});
const page = await ctx.newPage();

try {
  console.log("Entrada");
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto(BASE, { waitUntil: "networkidle" });
  await esconderBanner(page);
  await tirar(page, "landing-criar-conta");

  console.log("Etapa 1 — seus dados");
  await page.setViewportSize({ width: 1280, height: 1750 });
  await page.goto(`${BASE}/onboarding`, { waitUntil: "networkidle" });
  await esconderBanner(page);
  await tirar(page, "etapa1-vazia");

  await page.getByPlaceholder("Como podemos te chamar").fill(CLIENTE.nome);
  await page.getByPlaceholder("voce@empresa.com.br").fill(CLIENTE.email);
  await page.getByPlaceholder("(00) 00000-0000").fill(CLIENTE.telefone);
  await page
    .getByPlaceholder("Nome registrado da empresa")
    .fill(CLIENTE.razao);
  await page
    .getByPlaceholder("Como a empresa é conhecida")
    .fill(CLIENTE.fantasia);
  const selects = page.locator("select");
  await selects.nth(0).selectOption({ label: CLIENTE.segmento });
  await selects.nth(1).selectOption(CLIENTE.uf);
  await page.getByPlaceholder("Cidade").fill(CLIENTE.cidade);

  const senha = page.locator('input[type="password"]');
  const continuar = page.getByRole("button", { name: "Continuar" });

  // Erro 1: senha curta demais. A política do servidor recusa antes de
  // qualquer escrita — nada é criado aqui.
  await senha.nth(0).fill("abc");
  await senha.nth(1).fill("abc");
  await continuar.click();
  await page.waitForTimeout(2500);
  await tirar(page, "erro-senha-curta");

  // Erro 2: confirmação diferente. Aparece duas vezes — inline enquanto
  // digita e no aviso acima do botão ao enviar.
  await senha.nth(0).fill(CLIENTE.senha);
  await senha.nth(1).fill("barra2020");
  await continuar.click();
  await page.waitForTimeout(2000);
  await tirar(page, "erro-senhas-diferentes");

  // Correção e envio de verdade.
  await senha.nth(1).fill(CLIENTE.senha);
  await tirar(page, "etapa1-corrigida");
  await continuar.click();
  await page.waitForURL("**/onboarding/empresa", { timeout: 60_000 });
  await page.waitForTimeout(1500);

  console.log("Etapa 2 — sua empresa");
  await tirar(page, "etapa2-descricao-vazia");

  const texto = page.locator("textarea");
  await texto.fill(DESCRICAO_RUIM);
  await page.waitForTimeout(400);
  await tirar(page, "etapa2-descricao-preenchida");

  // A tela de carregamento dura poucos segundos: captura sem esperar.
  await page.getByRole("button", { name: "Continuar" }).click();
  await page.waitForTimeout(700);
  await tirar(page, "analisando");

  await page.waitForSelector("text=Entendemos sua operação", {
    timeout: 90_000,
  });
  await page.waitForTimeout(1200);
  console.log("Etapa 3 — revisão");
  await tirar(page, "revisao-1");

  // Volta e corrige: o texto é preservado.
  await page.getByRole("button", { name: "Ajustar a descrição" }).click();
  await page.waitForTimeout(1200);
  await tirar(page, "voltar-e-corrigir");

  await texto.fill(DESCRICAO_BOA);
  await page.getByRole("button", { name: "Continuar" }).click();
  await page.waitForSelector("text=Entendemos sua operação", {
    timeout: 90_000,
  });
  await page.waitForTimeout(1200);
  await tirar(page, "revisao-2-apos-correcao");

  await page.getByRole("button", { name: "Ir para a plataforma" }).click();
  await page.waitForURL("**/espaco/**", { timeout: 90_000 });
  await page.waitForTimeout(4000);

  console.log("Conclusão — espaço criado");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.waitForTimeout(1500);
  await tirar(page, "espaco-criado");

  const slug = new URL(page.url()).pathname.split("/")[2];
  await page.goto(`${BASE}/espaco/${slug}/assinatura`, {
    waitUntil: "networkidle",
  });
  await page.waitForTimeout(1500);
  await tirar(page, "assinatura-hoje");

  console.log(`\nEmpresa criada: ${slug}`);
  console.log("Remova-a com o passo de limpeza antes de encerrar.");
} finally {
  await browser.close();
}
