import { expect, test, type Page } from "@playwright/test";
import { createProduct, signupWorkspace } from "./helpers";
import { disconnectTokens } from "./email-tokens-helper";

/**
 * AUDITORIA DO PDV (D64) — os cenários que só existem no navegador:
 *
 *  1. caixa fechado: "Iniciar venda" travado e abertura do caixa no próprio PDV;
 *  2. F2 inicia a venda; recarregar a página NO MEIO recupera o carrinho;
 *  3. a venda é gravada mas a RESPOSTA se perde (rede cai na volta): o
 *     operador vê o aviso, finaliza de novo com F9 e NÃO duplica a venda;
 *  4. histórico do caixa mostra UMA venda; cancelamento pela tela, com motivo
 *     e as instruções de devolução; o recibo passa a dizer "Venda cancelada".
 */
test.afterAll(async () => {
  await disconnectTokens();
});

const prints = async (page: Page, nome: string) => {
  if (process.env.E2E_PRINTS)
    await page.screenshot({ path: `${process.env.E2E_PRINTS}/${nome}.png` });
};

test("PDV: caixa, recuperação, resposta perdida sem duplicar e cancelamento", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const slug = await signupWorkspace(page, "Mercadinho Auditoria PDV");
  await createProduct(page, slug, { name: "Biscoito E2E", price: "5", stock: "10" });

  // ---- 1. Caixa fechado ----
  await page.goto(`/espaco/${slug}/m/pdv`);
  await expect(page.getByText("Caixa fechado — abra o caixa para vender")).toBeVisible();
  await expect(page.getByRole("button", { name: "Iniciar venda" })).toBeDisabled();
  await prints(page, "a-caixa-fechado");
  await page.getByLabel("Valor de abertura do caixa").fill("50");
  await page.getByRole("button", { name: "Abrir caixa" }).click();
  await expect(page.getByRole("button", { name: "Iniciar venda" })).toBeEnabled();

  // ---- 2. F2 + recarregar no meio da venda ----
  await page.keyboard.press("F2");
  await page.getByRole("button").filter({ hasText: "Biscoito E2E" }).first().click();
  await page.getByRole("button").filter({ hasText: "Biscoito E2E" }).first().click();
  await page.reload();
  await expect(page.getByText(/Venda em andamento recuperada/)).toBeVisible();
  await prints(page, "b-venda-recuperada");
  await page.getByRole("button", { name: "Dinheiro", exact: true }).click();

  // ---- 3. Resposta perdida depois de gravar ----
  // A 1ª finalização VAI ao servidor (route.fetch grava a venda) e a resposta
  // é descartada — exatamente a rede caindo na volta.
  let derrubou = false;
  await page.route(`**/espaco/${slug}/m/pdv`, async (route) => {
    const req = route.request();
    const corpo = req.postData() ?? "";
    if (!derrubou && req.method() === "POST" && corpo.includes('"items"') && corpo.includes('"token"')) {
      derrubou = true;
      await route.fetch();
      await route.abort("connectionreset");
      return;
    }
    await route.continue();
  });
  await page.getByRole("button", { name: /Finalizar venda/ }).click();
  await expect(page.getByText(/Sem resposta do servidor/)).toBeVisible({ timeout: 20_000 });
  expect(derrubou).toBe(true);
  await prints(page, "c-resposta-perdida");
  await page.unroute(`**/espaco/${slug}/m/pdv`);
  await page.keyboard.press("F9");
  await expect(page.getByText(/Venda finalizada — R\$\s*10,00/)).toBeVisible();

  // ---- 4. Histórico: UMA venda; cancelamento pela tela ----
  await page.goto(`/espaco/${slug}/m/caixa`);
  const linhas = page.locator("tr[data-venda]");
  await expect(linhas).toHaveCount(1);
  await expect(page.getByText(/1 venda · R\$\s*10,00/)).toBeVisible();
  await linhas.first().getByRole("button", { name: "Cancelar venda" }).click();
  await page.getByLabel("Motivo (mínimo 15 caracteres)").fill("Cliente desistiu no balcão do caixa");
  await page.getByRole("button", { name: "Confirmar cancelamento" }).click();
  await expect(page.getByText("Venda cancelada.")).toBeVisible();
  await expect(page.getByText(/Devolva R\$\s*10,00 em dinheiro/)).toBeVisible();
  await expect(linhas.first()).toContainText("cancelada");
  await prints(page, "d-venda-cancelada");

  // Estoque voltou (10 → 8 → 10).
  await page.goto(`/espaco/${slug}/m/produtos`);
  await expect(page.locator("tr", { hasText: "Biscoito E2E" })).toContainText("10");

  // Recibo da venda cancelada diz que foi cancelada.
  await page.goto(`/espaco/${slug}/m/caixa`);
  const href = await linhas.first().getByRole("link", { name: "Recibo" }).getAttribute("href");
  await page.goto(href!);
  await expect(page.getByText("Venda cancelada", { exact: false })).toBeVisible();
});
