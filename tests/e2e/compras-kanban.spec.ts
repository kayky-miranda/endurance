import { expect, test } from "@playwright/test";
import { createProduct, signupWorkspace } from "./helpers";

/**
 * COMPRAS (D65) pela interface: nota de fornecedor importada no quadro →
 * fornecedor cadastrado a partir da nota → item vinculado ao produto →
 * recebimento → conferência concluída → estoque e contas a pagar.
 *
 * A captura automática (DF-e) não roda aqui: precisa de certificado real.
 * Ela é exercida contra o banco em scripts/verificar-compras.mts com o
 * provedor simulado.
 */
/** A tela já responde a cliques (hidratou)? Abre e fecha os filtros. */
const interativa = async (page: import("@playwright/test").Page) => {
  await page.getByRole("button", { name: "Filtros" }).click();
  await expect(page.getByRole("dialog", { name: "Filtros" })).toBeVisible();
  await page.keyboard.press("Escape");
};
const prints = async (page: import("@playwright/test").Page, nome: string) => {
  if (process.env.E2E_PRINTS) await page.screenshot({ path: `${process.env.E2E_PRINTS}/${nome}.png`, fullPage: true });
};

function xmlNota(chave: string, numero = 4521) {
  return `<?xml version="1.0" encoding="UTF-8"?><nfeProc><NFe><infNFe Id="NFe${chave}"><ide><mod>55</mod><serie>1</serie><nNF>${numero}</nNF><dhEmi>2026-12-10T09:00:00-03:00</dhEmi></ide>
<emit><CNPJ>11222333000181</CNPJ><xNome>Distribuidora Elétrica E2E</xNome></emit>
<det nItem="1"><prod><cProd>FIO-25</cProd><cEAN>SEM GTIN</cEAN><xProd>FIO FLEXIVEL 2,5MM 100M</xProd><NCM>85444900</NCM><uCom>RL</uCom><qCom>4</qCom><vUnCom>150.00</vUnCom><vProd>600.00</vProd></prod></det>
<total><ICMSTot><vProd>600.00</vProd><vFrete>0.00</vFrete><vDesc>0.00</vDesc><vIPI>0.00</vIPI><vST>0.00</vST><vNF>600.00</vNF></ICMSTot></total>
<cobr><dup><nDup>001</nDup><dVenc>2027-01-15</dVenc><vDup>300.00</vDup></dup><dup><nDup>002</nDup><dVenc>2027-02-15</dVenc><vDup>300.00</vDup></dup></cobr>
</infNFe></NFe></nfeProc>`;
}

test("compras: nota importada no quadro até a conferência, com estoque e contas a pagar", async ({ page }) => {
  test.setTimeout(300_000);
  const slug = await signupWorkspace(page, "Elétrica Compras E2E");
  await createProduct(page, slug, { name: "Fio 2,5mm rolo", price: "220", stock: "0" });

  // ---- Quadro: seis colunas, captura desligada explicada ----
  await page.goto(`/espaco/${slug}/m/compras`);
  await expect(page.locator("[data-coluna]")).toHaveCount(6);
  await expect(page.getByText(/Captura automática de notas desligada/)).toBeVisible();

  // ---- Importar XML → coluna Faturado ----
  const chave = `3526121122233300018155001000004521${String(Date.now()).slice(-9)}7`.slice(0, 44);
  await interativa(page);
  await page.getByLabel("Arquivos XML de notas de entrada").setInputFiles({
    name: "nota.xml",
    mimeType: "application/xml",
    buffer: Buffer.from(xmlNota(chave)),
  });
  await expect(page.getByText(/1 nota\(s\) na coluna Faturado/)).toBeVisible({ timeout: 30_000 });
  const faturado = page.locator('[data-coluna="faturado"]');
  await expect(faturado.locator("[data-contador]")).toHaveText("1");
  await expect(faturado.getByText("Fornecedor não cadastrado")).toBeVisible();
  await prints(page, "1-quadro-faturado");
  // O quadro cabe inteiro em notebook e monitor; no celular, uma etapa por vez.
  for (const [w, h] of [[1280, 800], [1920, 950], [390, 844]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await expect(page.locator('[data-coluna="faturado"] [data-cartao]').first()).toBeVisible();
    const passa = await page.locator("[data-coluna]").first().evaluate((e) => e.parentElement!.scrollWidth - e.parentElement!.clientWidth);
    expect(passa, `quadro em ${w}px`).toBeLessThanOrEqual(0);
    await prints(page, `quadro-${w}`);
  }
  await page.setViewportSize({ width: 1280, height: 720 });

  // Filtros somam, viram etiqueta e saem um a um.
  await page.getByRole("button", { name: "Filtros" }).click();
  await page.getByRole("dialog", { name: "Filtros" }).getByLabel("Pendência").selectOption("sem_pedido");
  await expect(page).toHaveURL(/situacao=sem_pedido/);
  await page.getByRole("dialog", { name: "Filtros" }).getByLabel("De", { exact: true }).fill("2026-12-11");
  await expect(page).toHaveURL(/de=2026-12-11/);
  await expect(faturado.locator("[data-contador]")).toHaveText("0"); // a nota é de 10/12
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /^De: 11\/12\/2026/ }).click();
  await expect(faturado.locator("[data-contador]")).toHaveText("1");
  await page.getByRole("button", { name: "Limpar tudo" }).click();
  await expect(page).not.toHaveURL(/situacao=/);

  // Arrastar não pula regra: Faturado → Recebido abre o recebimento, e a nota
  // continua em Faturado até ele ser registrado.
  await faturado.locator("[data-cartao]").first().dragTo(page.locator('[data-coluna="recebido"]'));
  await page.waitForURL(/\/compras\/nota\//, { timeout: 90_000 });
  await expect(page.locator("[data-etapa]")).toHaveAttribute("data-etapa", "faturado");
  await page.goto(`/espaco/${slug}/m/compras`);

  // Importar o mesmo XML de novo não duplica.
  await interativa(page);
  await page.getByLabel("Arquivos XML de notas de entrada").setInputFiles({
    name: "nota.xml",
    mimeType: "application/xml",
    buffer: Buffer.from(xmlNota(chave)),
  });
  await expect(page.getByText(/1 já existiam/)).toBeVisible({ timeout: 30_000 });
  await expect(faturado.locator("[data-contador]")).toHaveText("1");

  // ---- Documento: fornecedor, vínculo, recebimento, conferência ----
  await faturado.locator("[data-cartao]").first().getByRole("link").first().click();
  // 1ª visita compila a rota no servidor de desenvolvimento: dá folga.
  await page.waitForURL(/\/compras\/nota\//, { timeout: 90_000 });
  await expect(page.getByText("nº 4521 — Distribuidora Elétrica E2E")).toBeVisible();
  await page.getByRole("button", { name: /Cadastrar Distribuidora Elétrica E2E/ }).click();
  await expect(page.getByText("Fornecedor cadastrado com os dados da nota.")).toBeVisible();

  await expect(page.getByText(/sem produto do cadastro vinculado/)).toBeVisible();
  const opcao = await page
    .getByLabel("Produto para FIO FLEXIVEL 2,5MM 100M")
    .locator("option", { hasText: "Fio 2,5mm rolo" })
    .getAttribute("value");
  await page.getByLabel("Produto para FIO FLEXIVEL 2,5MM 100M").selectOption(opcao!);
  await expect(page.getByText(/Produto vinculado/)).toBeVisible();

  // Chegaram 3 dos 4 rolos: divergência que bloqueia.
  await page.getByLabel("Recebido de FIO FLEXIVEL 2,5MM 100M").fill("3");
  await page.getByRole("button", { name: "Registrar recebimento" }).click();
  await expect(page.getByText(/Recebimento registrado/)).toBeVisible();
  await expect(page.getByText(/Nota 4, recebido 3/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Concluir conferência" })).toBeDisabled();
  await prints(page, "2-divergencia-faltante");

  // O quarto rolo apareceu: atualiza e conclui.
  await page.getByLabel("Recebido de FIO FLEXIVEL 2,5MM 100M").fill("4");
  await page.getByRole("button", { name: "Atualizar recebimento" }).click();
  await expect(page.getByText("Sem divergências.")).toBeVisible();
  await page.getByRole("button", { name: "Concluir conferência" }).click();
  await expect(page.getByText(/Conferência concluída: 1 entrada\(s\) no estoque, 2 título\(s\) a pagar/)).toBeVisible();
  await expect(page.locator("[data-etapa]")).toHaveAttribute("data-etapa", "conferido");
  await expect(page.getByText(/Parcela 1 · vence 15\/01\/2027/)).toBeVisible();
  await prints(page, "3-conferido");

  // Evidência do recebimento: anexo privado, lido só pela rota da empresa.
  await page.getByLabel(/Arquivo para Evidências do recebimento/).setInputFiles({
    name: "canhoto.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.4 canhoto assinado"),
  });
  const link = page.getByRole("link", { name: "canhoto.pdf" });
  await expect(link).toBeVisible({ timeout: 30_000 });
  const resp = await page.request.get((await link.getAttribute("href"))!);
  expect(resp.status()).toBe(200);
  expect(await resp.text()).toContain("canhoto assinado");

  // ---- Quadro: conferido; estoque; financeiro; fornecedor ----
  await page.goto(`/espaco/${slug}/m/compras`);
  await expect(page.locator('[data-coluna="conferido"] [data-contador]')).toHaveText("1");
  await expect(page.locator('[data-coluna="faturado"] [data-contador]')).toHaveText("0");

  await page.goto(`/espaco/${slug}/m/produtos`);
  await expect(page.locator("tr", { hasText: "Fio 2,5mm rolo" })).toContainText("4");

  await page.goto(`/espaco/${slug}/m/financeiro`);
  await page.getByRole("button", { name: "A pagar" }).click();
  await expect(page.getByText(/NF-e 4521 · parc\. 1\/2/).first()).toBeVisible();

  await page.goto(`/espaco/${slug}/m/fornecedores`);
  await page.getByRole("link", { name: "Desempenho e histórico" }).first().click();
  await expect(page.getByText("Volume comprado (notas conferidas)")).toBeVisible();
  await expect(page.getByText(/R\$\s*600,00/).first()).toBeVisible();
  await prints(page, "4-fornecedor");

  // ---- Pedido DIRETO (sem cotação) com frete e desconto → coluna Pedido ----
  await page.goto(`/espaco/${slug}/m/pedidos_compra`);
  await expect(page.getByText("Novo pedido de compra")).toBeVisible();
  const prod = await page
    .getByLabel("Adicionar produto ao pedido")
    .locator("option", { hasText: "Fio 2,5mm rolo" })
    .getAttribute("value");
  await page.getByLabel("Adicionar produto ao pedido").selectOption(prod!);
  await page.getByLabel("Quantidade do item").fill("3");
  await page.getByLabel("Frete").fill("20");
  await page.getByLabel("Desconto").fill("5");
  await page.getByRole("button", { name: "Criar pedido" }).click();
  // Sucesso limpa o formulário (os itens somem); erro apareceria aqui.
  await expect(page.getByLabel("Quantidade do item")).toHaveCount(0, { timeout: 30_000 });
  await page.goto(`/espaco/${slug}/m/compras`);
  const ped = page.locator('[data-coluna="pedido"]');
  await expect(ped.locator("[data-contador]")).toHaveText("1");
  await expect(ped.locator("[data-cartao]").first()).toContainText("Distribuidora Elétrica E2E");

  // ---- Ajustar o rascunho: 4 rolos a R$ 150, sem frete nem desconto ----
  await ped.getByRole("link", { name: "Ajustar pedido" }).click();
  await page.waitForURL(/\/compras\/pedido\//, { timeout: 90_000 });
  // Tema claro: campo nativo não pode herdar o esquema escuro da landing.
  await expect(page.getByLabel("Quantidade de Fio 2,5mm rolo")).toHaveCSS("color-scheme", "light");
  await page.getByLabel("Quantidade de Fio 2,5mm rolo").fill("4");
  await page.getByLabel("Custo de Fio 2,5mm rolo").fill("150");
  await page.getByLabel("Frete").fill("0");
  await page.getByLabel("Desconto").fill("0");
  await page.getByRole("button", { name: "Salvar ajuste" }).click();
  await expect(page.getByText("Ajuste salvo.")).toBeVisible({ timeout: 30_000 });
  await prints(page, "5-ajuste-pedido");

  // ---- Enviado e recebido INTEIRO pelo pedido, antes de a nota chegar ----
  await page.goto(`/espaco/${slug}/m/pedidos_compra`);
  await page.locator("tr", { hasText: "Distribuidora Elétrica E2E" }).first().getByRole("button").first().click();
  const confirmar = page.getByRole("button", { name: "Confirmar", exact: true });
  await confirmar.click();
  await expect(confirmar).toHaveCount(0, { timeout: 30_000 });
  await page.goto(`/espaco/${slug}/m/recebimento`);
  await page.getByRole("button", { name: "Receber" }).first().click();
  await page.getByRole("button", { name: "Confirmar recebimento" }).click();
  await expect(page.getByRole("button", { name: "Confirmar recebimento" })).toHaveCount(0, { timeout: 30_000 });

  // ---- A nota chega depois: vincula sozinha e PERGUNTA de qual carga é ----
  await page.goto(`/espaco/${slug}/m/compras`);
  await interativa(page);
  await page.getByLabel("Arquivos XML de notas de entrada").setInputFiles({
    name: "nota2.xml",
    mimeType: "application/xml",
    buffer: Buffer.from(xmlNota(`3526121122233300018155001000004522${String(Date.now()).slice(-9)}7`.slice(0, 44), 4522)),
  });
  await expect(faturado.locator("[data-contador]")).toHaveText("1", { timeout: 30_000 });
  await faturado.locator("[data-cartao]").first().getByRole("link").first().click();
  await page.waitForURL(/\/compras\/nota\//, { timeout: 90_000 });
  await page.getByRole("button", { name: "Registrar recebimento" }).click();
  await expect(page.getByText(/Recebimento registrado/)).toBeVisible();
  await page.getByRole("button", { name: "Concluir conferência" }).click();
  await expect(page.getByText("Esta nota é da mercadoria que já foi recebida neste pedido?")).toBeVisible();
  await prints(page, "6-pergunta-carga");
  await page.getByRole("button", { name: /Sim, é a mesma carga/ }).click();
  await expect(page.locator("[data-etapa]")).toHaveAttribute("data-etapa", "conferido", { timeout: 30_000 });

  // 4 da primeira nota + 4 do pedido = 8 (antes: 12).
  await page.goto(`/espaco/${slug}/m/produtos`);
  await expect(page.locator("tr", { hasText: "Fio 2,5mm rolo" })).toContainText("8");
});
