import { expect, test } from "@playwright/test";
import {
  configureFiscal,
  createProduct,
  signupWorkspace,
  verifyOwnerEmail,
} from "./helpers";
import { disconnectTokens } from "./email-tokens-helper";

/**
 * NFC-e NO ATO DA VENDA (D63), pela interface real:
 *
 *   cadastro fiscal → liga a emissão automática na central → venda no PDV com
 *   "CPF na nota" → a nota sai sozinha no fechamento → cupom e XML disponíveis
 *   → a central mostra a nota com o histórico → CPF inválido barra a venda
 *   ANTES de gravar.
 *
 * Emissão simulada (homologação): o staging não tem certificado de empresa
 * real. O caminho do provedor é coberto por scripts/verificar-nfce-pdv.mts.
 */
/** Capturas opcionais para documentação: E2E_PRINTS=<pasta>. */
const print = async (page: import("@playwright/test").Page, nome: string) => {
  if (process.env.E2E_PRINTS)
    await page.screenshot({ path: `${process.env.E2E_PRINTS}/${nome}.png`, fullPage: false });
};

test.afterAll(async () => {
  await disconnectTokens();
});

test("PDV emite a NFC-e sozinho ao finalizar a venda, com CPF na nota", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const { slug, email } = await signupWorkspace(page, "Mercadinho NFC-e PDV", {
    withCredentials: true,
  });
  await verifyOwnerEmail(page, email);
  await createProduct(page, slug, {
    name: "Água E2E 500ml",
    price: "4",
    stock: "10",
  });
  await configureFiscal(page, slug);

  // Liga a emissão automática na central fiscal.
  await page.goto(`/espaco/${slug}/m/nfce`);
  await page.getByRole("button", { name: "Ligar emissão automática" }).click();
  await expect(page.getByRole("button", { name: "Desligar" })).toBeVisible();

  // ---- CPF inválido: a venda NÃO é gravada ----
  await page.goto(`/espaco/${slug}/m/pdv`);
  await page.getByRole("button", { name: "Iniciar venda" }).click();
  await page.getByRole("button").filter({ hasText: "Água E2E 500ml" }).first().click();
  await page.getByLabel(/CPF\/CNPJ na nota/).fill("52998224724"); // dígito errado
  await page.getByRole("button", { name: "Dinheiro", exact: true }).click();
  await page.getByRole("button", { name: /Finalizar venda/ }).click();
  await expect(page.getByText("CPF inválido — confira os dígitos.")).toBeVisible();
  await print(page, "0-pdv-cpf-invalido");

  // ---- Corrige o CPF e finaliza: a nota sai sozinha ----
  await page.getByLabel(/CPF\/CNPJ na nota/).fill("529.982.247-25");
  await page.getByRole("button", { name: /Finalizar venda/ }).click();
  await expect(page.getByText(/Venda finalizada/)).toBeVisible();
  const nota = page.locator("[data-nota-status]");
  await expect(nota).toHaveAttribute("data-nota-status", "autorizada", {
    timeout: 30_000,
  });
  await expect(nota).toContainText(/NFC-e nº \d+ autorizada/);
  await expect(nota.getByRole("link", { name: /Imprimir cupom fiscal/ })).toBeVisible();
  await print(page, "1-pdv-nota-autorizada");

  // XML baixável pela mesma sessão (e só por ela).
  const xmlHref = await nota.getByRole("link", { name: "XML" }).getAttribute("href");
  const xml = await page.request.get(xmlHref!);
  expect(xml.status()).toBe(200);
  expect(xml.headers()["content-type"]).toContain("application/xml");
  const corpo = await xml.text();
  expect(corpo).toContain("52998224725"); // CPF do consumidor no XML

  // ---- Central: autorizada, com histórico ----
  await page.goto(`/espaco/${slug}/m/nfce?status=autorizada`);
  const linha = page.locator("tr[data-sale]").first();
  await expect(linha.getByText("Autorizada")).toBeVisible();
  await linha.getByRole("button", { name: "Histórico" }).click();
  await expect(page.getByText("solicitada", { exact: true })).toBeVisible();
  await expect(page.getByText("autorizada", { exact: true })).toBeVisible();
  await print(page, "2-central-historico");

  // Filtro "Rejeitadas" não traz a venda autorizada.
  await page.goto(`/espaco/${slug}/m/nfce?status=rejeitada`);
  await expect(page.getByText("Nenhuma venda encontrada.")).toBeVisible();
});
