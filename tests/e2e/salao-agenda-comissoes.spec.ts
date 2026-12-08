import { expect, test } from "@playwright/test";
import { signupWorkspace, verifyOwnerEmail } from "./helpers";
import { mudarRamoDaEmpresa } from "./email-tokens-helper";
import type { Page } from "@playwright/test";

/**
 * Marca o atendimento como concluído e ESPERA a gravação. O botão vira um
 * spinner no clique, então "o botão sumiu" não prova nada; o que prova é o
 * selo de status da linha passar a dizer "Atendido" sem botão de ação.
 */
async function concluirAtendimento(page: Page, cliente: string): Promise<void> {
  const linha = page.locator("li").filter({ hasText: cliente });
  await linha.getByRole("button", { name: "Atendido", exact: true }).click();
  await expect(
    linha.getByRole("button", { name: "Atendido", exact: true }),
  ).toHaveCount(0);
  await expect(linha.getByText("Atendido", { exact: true })).toBeVisible({
    timeout: 30_000,
  });
}

/**
 * Salão: agenda → atendimento concluído → comissão do profissional.
 *
 * Os dois módulos do salão saíram de "em desenvolvimento" reaproveitando o
 * motor da agenda da clínica (D60). Este spec prova o caminho inteiro pela
 * interface, com o vocabulário do salão: o horário marcado, o valor do serviço,
 * o "Atendido", e a comissão calculada sobre ele.
 */
test("salão: agenda um horário, conclui e vê a comissão", async ({ page }) => {
  test.setTimeout(300_000);
  const { slug, email } = await signupWorkspace(page, "Salão E2E", {
    withCredentials: true,
  });
  await verifyOwnerEmail(page, email);
  await mudarRamoDaEmpresa(slug, "cabelereiro");

  // ---- Agenda: vocabulário do salão --------------------------------------
  await page.goto(`/espaco/${slug}/m/agenda`);
  await expect(
    page.getByRole("heading", { name: "Agenda online" }),
  ).toBeVisible();
  await page.getByRole("button", { name: /Novo atendimento/ }).click();

  const modal = page.getByRole("dialog");
  await expect(modal.getByText("Cliente", { exact: true })).toBeVisible();
  await expect(
    modal.getByPlaceholder("Corte, escova, coloração…"),
  ).toBeVisible();

  await modal.locator("input").first().fill("Cliente do Salão");
  await modal.getByLabel("Profissional").selectOption({ label: "Dono E2E" });
  await modal
    .getByPlaceholder("Corte, escova, coloração…")
    .fill("Corte feminino");
  // No passado de hoje: o relatório de comissões vai até "agora", e um
  // horário futuro marcado como atendido ficaria fora da janela.
  const hora = String(Math.max(0, new Date().getHours() - 1)).padStart(2, "0");
  await modal.getByLabel("Hora").fill(`${hora}:00`);
  await modal.getByLabel("Valor (R$)").fill("80,00");
  await modal.getByRole("button", { name: "Agendar" }).click();
  await expect(modal).toBeHidden({ timeout: 30_000 });

  await expect(page.getByText("Cliente do Salão").first()).toBeVisible();

  // ---- Concluir o atendimento --------------------------------------------
  await concluirAtendimento(page, "Cliente do Salão");

  // ---- Comissões: definir 40% e conferir R$ 32,00 sobre R$ 80,00 ----------
  await page.goto(`/espaco/${slug}/m/comissoes`);
  await expect(
    page.getByRole("heading", { name: "Controle de comissões" }),
  ).toBeVisible();
  // Sem a coluna de registro em conselho (CRM/CRN), que é da saúde.
  await expect(
    page.getByRole("columnheader", { name: "Registro" }),
  ).toHaveCount(0);
  const tabela = page.locator("table").last();
  const dono = tabela.locator("tr", { hasText: "Dono E2E" });
  await expect(dono).toContainText("R$ 80,00");
  await dono.locator("td").nth(3).getByRole("button").click();
  await dono.locator("input").fill("40");
  await dono.locator("input").press("Enter");
  await expect(dono).toContainText("R$ 32,00", { timeout: 30_000 });
});

/**
 * Regressão da clínica: a tela da agenda virou compartilhada (agenda-modulo.tsx),
 * e a clínica tem de continuar com o próprio vocabulário e a própria rota.
 */
test("clínica: a agenda continua com 'Paciente' e na própria rota", async ({
  page,
}) => {
  test.setTimeout(300_000);
  const { slug, email } = await signupWorkspace(page, "Clínica E2E", {
    withCredentials: true,
  });
  await verifyOwnerEmail(page, email);
  await mudarRamoDaEmpresa(slug, "clinica");

  await page.goto(`/espaco/${slug}/m/agenda_consultas`);
  await expect(
    page.getByRole("heading", { name: "Agenda de consultas" }),
  ).toBeVisible();
  await page.getByRole("button", { name: /Novo atendimento/ }).click();
  const modal = page.getByRole("dialog");
  await expect(modal.getByText("Paciente", { exact: true })).toBeVisible();
  await expect(modal.getByPlaceholder("Consulta, sessão…")).toBeVisible();
  await modal.getByRole("button", { name: "Cancelar" }).click();

  // Navegar de dia mantém a rota da clínica (antes fixa no código, agora do perfil).
  await page.getByRole("button", { name: "Próximo" }).click();
  await expect(page).toHaveURL(/\/m\/agenda_consultas\?/);
});

/**
 * Recibo de atendimento (clínica): só de atendimento concluído e com valor,
 * pelo módulo Recibo e pelo botão do próprio atendimento, com o valor por
 * extenso e o profissional que atendeu.
 */
test("clínica: atendimento concluído gera o recibo com valor por extenso", async ({
  page,
  context,
}) => {
  test.setTimeout(300_000);
  const { slug, email } = await signupWorkspace(page, "Clínica Recibo E2E", {
    withCredentials: true,
  });
  await verifyOwnerEmail(page, email);
  await mudarRamoDaEmpresa(slug, "clinica");

  // Sem atendimento concluído, nada a emitir.
  await page.goto(`/espaco/${slug}/m/recibo`);
  await expect(
    page.getByRole("heading", { name: "Emissão de recibo" }),
  ).toBeVisible();
  await expect(page.getByText(/Nenhum atendimento concluído/)).toBeVisible();

  await page.goto(`/espaco/${slug}/m/agenda_consultas`);
  await page.getByRole("button", { name: /Novo atendimento/ }).click();
  const modal = page.getByRole("dialog");
  await modal.locator("input").first().fill("Paciente do Recibo");
  await modal.getByLabel("Profissional").selectOption({ label: "Dono E2E" });
  await modal.getByPlaceholder("Consulta, sessão…").fill("Consulta de retorno");
  const hora = String(Math.max(0, new Date().getHours() - 1)).padStart(2, "0");
  await modal.getByLabel("Hora").fill(`${hora}:00`);
  await modal.getByLabel("Valor (R$)").fill("150,00");
  await modal.getByRole("button", { name: "Agendar" }).click();
  await expect(modal).toBeHidden({ timeout: 30_000 });
  await concluirAtendimento(page, "Paciente do Recibo");

  // O atendimento concluído aparece no módulo Recibo.
  await page.goto(`/espaco/${slug}/m/recibo`);
  const linha = page.locator("tr", { hasText: "Paciente do Recibo" });
  await expect(linha).toContainText("R$ 150,00");
  const [doc] = await Promise.all([
    context.waitForEvent("page"),
    linha.getByRole("link", { name: /Emitir recibo/ }).click(),
  ]);
  const corpo = doc.locator("body");
  await expect(corpo).toContainText("Paciente do Recibo", { timeout: 60_000 });
  await expect(corpo).toContainText("cento e cinquenta reais");
  await expect(corpo).toContainText("Consulta de retorno");
  await expect(corpo).toContainText("Dono E2E");
  await expect(corpo).toContainText(/R\$\s?150,00/);
  await expect(corpo).toContainText(
    'referente ao atendimento "Consulta de retorno"',
  );
  // Artefato para conferência visual do documento impresso.
  await doc.emulateMedia({ media: "print" });
  await doc.screenshot({
    path: "test-results/recibo-atendimento.png",
    fullPage: true,
  });
});
