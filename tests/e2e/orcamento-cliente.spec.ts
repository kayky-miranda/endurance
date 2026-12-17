import { expect, test, type Page } from "@playwright/test";
import { abrirCaixa, createProduct, signupWorkspace } from "./helpers";

/**
 * COMERCIAL (D71) pela interface: cliente novo → orçamento com produto e
 * desconto → PDF → envio por link → aprovação → pedido de venda → faturamento,
 * com estoque e contas a receber. E as telas em celular, notebook e monitor.
 */
const prints = async (page: Page, nome: string) => {
  if (process.env.E2E_PRINTS) await page.screenshot({ path: `${process.env.E2E_PRINTS}/${nome}.png`, fullPage: true });
};
/** Quantos pixels a página passa da largura da tela (0 = sem rolagem lateral). */
const sobra = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test("orçamento: do cadastro do cliente ao pedido faturado", async ({ page, browser, baseURL }) => {
  test.setTimeout(420_000);
  const slug = await signupWorkspace(page, "Elétrica Orçamento E2E");
  await createProduct(page, slug, { name: "Cabo 2,5mm rolo", price: "200", stock: "10" });
  await createProduct(page, slug, { name: "Disjuntor 20A", price: "18.5", stock: "50" });

  // ---- Menu: vender e comprar em grupos separados ----
  await page.goto(`/espaco/${slug}/m/orcamentos`);
  const menu = page.locator("aside nav");
  await expect(menu.getByText("Comercial", { exact: true })).toBeVisible();
  await expect(menu.getByText("Suprimentos", { exact: true })).toBeVisible();
  await expect(page.getByText("Nenhum orçamento ainda")).toBeVisible();

  // ---- Criar ----
  await page.getByRole("link", { name: "Novo orçamento" }).click();
  await page.waitForURL(/orcamentos\/novo/, { timeout: 90_000 });
  await page.getByRole("button", { name: "Salvar rascunho" }).click();
  await expect(page.getByText("Escolha o cliente.")).toBeVisible();
  await page.getByRole("button", { name: "Novo cliente" }).click();
  await page.getByLabel("Nome ou razão social").fill("Construtora Ávila");
  await page.getByLabel("CPF ou CNPJ").fill("11.222.333/0001-80");
  await page.getByLabel("Telefone").fill("19 99999-0000");
  await page.getByRole("button", { name: "Cadastrar e usar" }).click();
  await expect(page.getByText(/CNPJ inválido/)).toBeVisible({ timeout: 30_000 });
  await page.getByLabel("CPF ou CNPJ").fill("11.222.333/0001-81");
  await page.getByRole("button", { name: "Cadastrar e usar" }).click();
  await expect(page.locator("[data-cliente]")).toContainText("Construtora Ávila", { timeout: 30_000 });

  const busca = page.getByRole("combobox", { name: "Adicionar produto" });
  await busca.fill("cabo");
  await page.getByRole("option", { name: /Cabo 2,5mm rolo/ }).click();
  await busca.fill("disj");
  await page.getByRole("option", { name: /Disjuntor 20A/ }).click();
  await page.getByRole("button", { name: "Serviço" }).click();
  await page.getByRole("button", { name: "Remover Serviço 3" }).click();
  await page.getByLabel("Quantidade de Cabo 2,5mm rolo").fill("3");
  await page.getByLabel("Valor unitário de Cabo 2,5mm rolo").fill("189,90");
  await page.getByLabel("Desconto (R$) de Cabo 2,5mm rolo").fill("9,70");
  await page.getByLabel("Quantidade de Disjuntor 20A").fill("7");
  await page.getByLabel("Valor unitário de Disjuntor 20A").fill("17,33");
  await page.getByLabel("Desconto geral", { exact: true }).fill("10");
  await page.getByLabel("Tipo do desconto geral").selectOption("percentual");
  await expect(page.locator("[data-total]")).toHaveText(/R\$\s*613,18/);
  await page.getByLabel("Condição de pagamento").fill("30/60 dias");
  await page.getByLabel("Prazo de entrega").fill("5 dias úteis");
  await prints(page, "o1-editor");
  await page.getByRole("button", { name: "Salvar rascunho" }).click();
  await page.waitForURL(/orcamentos\/(?!novo)[^/]+$/, { timeout: 90_000 });
  await expect(page.getByRole("heading", { name: "ORC-00001" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/R\$\s*613,18/).first()).toBeVisible();

  // ---- Editar e duplicar ----
  const url = page.url();
  await page.getByRole("link", { name: "Editar" }).click();
  await page.waitForURL(/\/editar$/, { timeout: 90_000 });
  await expect(page.getByLabel("Quantidade de Cabo 2,5mm rolo")).toHaveValue("3");
  await expect(page.locator("[data-total]")).toHaveText(/R\$\s*613,18/);
  await page.getByRole("button", { name: "Salvar alterações" }).click();
  await page.waitForURL(url, { timeout: 60_000 });
  await page.getByRole("button", { name: "Duplicar" }).click();
  await expect(page.getByRole("heading", { name: "ORC-00002" })).toBeVisible({ timeout: 60_000 });

  // ---- PDF de verdade, e enviar ----
  await page.goto(url);
  const pdf = await page.request.get(`${url}/pdf?baixar=1`);
  expect(pdf.status()).toBe(200);
  expect(pdf.headers()["content-type"]).toBe("application/pdf");
  expect(pdf.headers()["content-disposition"]).toContain("ORC-00001.pdf");
  expect((await pdf.body()).subarray(0, 5).toString()).toBe("%PDF-");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.getByRole("button", { name: "Marcar como enviado" }).click();
  await expect(page.locator('h1 + [data-status="enviado"]')).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Copiar link" }).click();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  expect(link).toMatch(/\/orcamento\/[\w-]{32}$/);

  // O cliente abre sem conta; token errado e PDF interno não abrem.
  const anonimo = await browser.newContext({ baseURL });
  const pub = await anonimo.request.get(link);
  expect(pub.status(), `${pub.status()} ${(await pub.text()).slice(0, 200)}`).toBe(200);
  expect((await pub.body()).subarray(0, 5).toString()).toBe("%PDF-");
  expect((await anonimo.request.get(`${link.slice(0, -4)}AAAA`)).status()).toBe(404);
  const interno = await anonimo.request.get(`${url}/pdf`, { maxRedirects: 0 });
  expect(interno.status()).not.toBe(200);

  // ---- Aprovar → pedido ----
  await page.getByRole("button", { name: "Cliente aprovou" }).click();
  await expect(page.locator('h1 + [data-status="aprovado"]')).toBeVisible({ timeout: 30_000 });
  await prints(page, "o2-aprovado");
  await page.getByRole("button", { name: "Converter em pedido de venda" }).click();
  await page.waitForURL(/pedidos_venda\//, { timeout: 90_000 });
  const pedido = page.url();
  await expect(page.getByRole("heading", { name: "PV-00001" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByLabel("Valor da parcela 1")).toHaveValue("306,59");
  await expect(page.getByText("Pagamento fecha com o total.")).toBeVisible();

  // Sem caixa aberto: recusa com o caminho para abrir.
  await page.getByRole("button", { name: "Faturar pedido" }).click();
  await expect(page.getByText(/Abra o caixa antes de vender/)).toBeVisible({ timeout: 30_000 });
  await abrirCaixa(page, slug, "50");
  await page.goto(pedido);
  // Parte agora, parte a prazo — tem de fechar o total.
  await page.getByLabel("Recebido agora").fill("306,59");
  await expect(page.getByRole("button", { name: "Faturar pedido" })).toBeDisabled();
  await page.getByRole("button", { name: "Remover parcela 1" }).click();
  await prints(page, "o3-pedido");
  await page.getByRole("button", { name: "Faturar pedido" }).click();
  await expect(page.locator('h1 + [data-status="faturado"]')).toBeVisible({ timeout: 60_000 });

  // ---- Efeitos: estoque e contas a receber ----
  await page.goto(`/espaco/${slug}/m/produtos`);
  await expect(page.locator("tr", { hasText: "Cabo 2,5mm rolo" })).toContainText("7");
  await page.goto(`/espaco/${slug}/m/financeiro`);
  await expect(page.getByText(/A prazo 1\/1/).first()).toBeVisible();

  // ---- Lista, filtro por situação e painel ----
  await page.goto(`/espaco/${slug}/m/orcamentos`);
  await expect(page.locator('[data-orcamento="ORC-00001"]')).toContainText("Convertido em pedido");
  await page.getByRole("navigation", { name: "Situação" }).getByRole("link", { name: /Rascunho/ }).click();
  await expect(page.locator("[data-orcamento]")).toHaveCount(1);
  await expect(page.locator('[data-orcamento="ORC-00002"]')).toBeVisible();
  await page.goto(`/espaco/${slug}/m/orcamentos?q=avila`);
  await expect(page.getByRole("searchbox", { name: "Pesquisar" })).toHaveValue("avila");
  await page.goto(`/espaco/${slug}/m/orcamentos?vista=painel`);
  await expect(page.locator("[data-painel]")).toContainText("100%", { timeout: 60_000 });
  await expect(page.locator(".recharts-bar-rectangle path").last()).toBeVisible({ timeout: 30_000 });
  await prints(page, "o4-painel");

  // ---- Responsividade: nenhuma tela passa da largura ----
  for (const [w, h] of [[390, 844], [768, 1024], [1280, 800], [1920, 1000]] as const) {
    await page.setViewportSize({ width: w, height: h });
    for (const r of ["m/orcamentos", "m/orcamentos/novo", "m/pedidos_venda", "m/compras", "m/compras?vista=tabela", "m/compras?vista=painel"]) {
      await page.goto(`/espaco/${slug}/${r}`);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 60_000 });
      expect(await sobra(page), `${r} em ${w}px`).toBeLessThanOrEqual(0);
    }
    await page.goto(url);
    await expect(page.getByRole("heading", { name: "ORC-00001" })).toBeVisible();
    expect(await sobra(page), `orçamento em ${w}px`).toBeLessThanOrEqual(0);
    if (w === 390) await prints(page, "o5-celular");
  }
  await anonimo.close();
});
