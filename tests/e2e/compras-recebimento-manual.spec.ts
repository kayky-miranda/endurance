import { expect, test } from "@playwright/test";
import { createProduct, signupWorkspace } from "./helpers";

/**
 * Compras sem XML (D70): nota lançada à mão pelo quadro, com fornecedor e
 * produto do cadastro, até o estoque, as contas a pagar e o painel.
 */
const prints = async (page: import("@playwright/test").Page, nome: string) => {
  if (process.env.E2E_PRINTS) await page.screenshot({ path: `${process.env.E2E_PRINTS}/${nome}.png`, fullPage: true });
};

test("compras: nota lançada à mão, da coluna ao painel", async ({ page }) => {
  test.setTimeout(300_000);
  const slug = await signupWorkspace(page, "Elétrica Manual E2E");
  await createProduct(page, slug, { name: "Tomada 10A", price: "15", stock: "0" });

  await page.goto(`/espaco/${slug}/m/fornecedores`);
  await page.getByRole("button", { name: /Novo fornecedor/ }).first().click();
  await page.getByPlaceholder("Como o fornecedor aparece nas listas").fill("Cetti Materiais");
  await page.getByRole("button", { name: "Cadastrar", exact: true }).click();
  await expect(page.getByText("Cetti Materiais").first()).toBeVisible({ timeout: 30_000 });

  await page.goto(`/espaco/${slug}/m/compras`);
  await page.getByRole("link", { name: "Novo recebimento" }).click();
  await page.waitForURL(/novo-recebimento/, { timeout: 90_000 });
  // Chave incompleta não vai ao servidor.
  await page.getByLabel("Chave de acesso").fill("123");
  await expect(page.getByRole("button", { name: /Buscar/ })).toBeDisabled();

  const hoje = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
  await page.getByLabel("Fornecedor", { exact: true }).selectOption({ label: "Cetti Materiais" });
  await page.getByLabel("Número da nota").fill("255909");
  await page.getByLabel("Emissão").fill(hoje);
  await page.getByLabel("Vencimento (opcional)").fill("2027-01-06");
  const op = await page.getByLabel("Adicionar produto à nota").locator("option", { hasText: "Tomada 10A" }).getAttribute("value");
  await page.getByLabel("Adicionar produto à nota").selectOption(op!);
  await page.getByLabel("Quantidade de Tomada 10A").fill("10");
  await page.getByLabel("Custo de Tomada 10A").fill("11,85");
  await expect(page.getByText(/Total R\$\s*118,50/)).toBeVisible();
  await prints(page, "7-novo-recebimento");
  await page.getByRole("button", { name: "Lançar nota" }).click();
  await page.waitForURL(/\/compras\/nota\//, { timeout: 90_000 });
  await expect(page.getByText("nº 255909 — Cetti Materiais")).toBeVisible();

  // Card no quadro com o vencimento, e nada no estoque ainda.
  const nota = page.url();
  await page.goto(`/espaco/${slug}/m/compras`);
  await expect(page.locator('[data-coluna="faturado"] [data-cartao]').first()).toContainText("vence 06/01/27");
  // Mercadoria a caminho não é divergência.
  await expect(page.locator('[data-coluna="faturado"]')).not.toContainText("Bloqueada");
  await prints(page, "8-quadro-rodapes");

  await page.goto(nota);
  await page.getByRole("button", { name: "Registrar recebimento" }).click();
  await expect(page.getByText(/Recebimento registrado/)).toBeVisible();
  await page.getByRole("button", { name: "Concluir conferência" }).click();
  await expect(page.getByText(/Conferência concluída: 1 entrada\(s\) no estoque, 1 título\(s\) a pagar/)).toBeVisible({ timeout: 30_000 });

  await page.goto(`/espaco/${slug}/m/compras?vista=painel`);
  const painel = page.getByLabel("Compras por nota conferida");
  await expect(painel).toBeVisible({ timeout: 60_000 });
  await expect(painel).toContainText(/R\$\s*118,50/);
  await expect(painel).toContainText("Cetti Materiais");
  await prints(page, "9-painel");

  await page.goto(`/espaco/${slug}/m/compras?vista=tabela&etapa=conferido`);
  await expect(page.getByText("1 documento(s) · página 1 de 1")).toBeVisible();

  // Lançar o mesmo número de novo é recusado na tela.
  await page.goto(`/espaco/${slug}/m/compras/novo-recebimento`);
  await page.getByLabel("Fornecedor", { exact: true }).selectOption({ label: "Cetti Materiais" });
  await page.getByLabel("Número da nota").fill("255909");
  await page.getByLabel("Emissão").fill(hoje);
  await page.getByLabel("Adicionar produto à nota").selectOption(op!);
  await page.getByRole("button", { name: "Lançar nota" }).click();
  await expect(page.getByText(/Já existe a nota nº 255909/)).toBeVisible({ timeout: 30_000 });
});
