import "server-only";
import { prisma, prismaAdmin } from "@/lib/db";
import { comEscopo } from "@/lib/db-rls";
import { logger } from "@/lib/logger";
import {
  resolveBillingProvider,
  type BillingProvider,
} from "./billing-provider";
import { MIN_CHARGE_CENTS, valorAvulsoCents } from "./invoice-charge-ref";

/**
 * Cobrança da fatura de ciclo (tarefa 1.9) — onde a fatura vira dinheiro.
 *
 * O fechamento (`cycle-close.ts`) emite a fatura e NÃO cobra. A assinatura
 * recorrente do gateway cobra só a mensalidade fixa. Este módulo leva o RESTO
 * da fatura — participação, excedentes, adicionais, menos crédito — ao
 * gateway, como UMA cobrança avulsa por fatura.
 *
 * As garantias, em ordem de custo do erro:
 *
 *  1. **Desligado por padrão.** Sem `BILLING_CHARGE_INVOICES=true`, nada é
 *     cobrado. Publicar este código não começa a cobrar ninguém; ligar é uma
 *     decisão, não um efeito colateral de deploy.
 *  2. **Nunca cobrar a mesma fatura duas vezes.** Três travas: o id da
 *     cobrança gravado na fatura; a reserva por update condicional ANTES de
 *     chamar o gateway (duas execuções do cron não passam juntas); e a busca
 *     no gateway pela referência externa, que cobre o processo que morreu
 *     entre o gateway aceitar e o id ser gravado.
 *  3. **Nunca cobrar a mensalidade de novo.** O valor é o total menos a parte
 *     recorrente (`valorAvulsoCents`).
 *  4. **Não cobrar fatura antiga de surpresa.** Só faturas emitidas na janela
 *     recente entram sozinhas; as anteriores ficam para decisão humana.
 */

/** Dias entre a emissão da cobrança e o vencimento. Ver D51 e C4. */
export const PRAZO_DE_PAGAMENTO_DIAS = 5;

/**
 * Reserva mais antiga que isto, sem id gravado, é de um processo que morreu.
 * A retomada confere o gateway antes de criar — então liberar a reserva não
 * arrisca cobrança dupla, só garante que a fatura não fica presa para sempre.
 */
export const RESERVA_EXPIRA_MS = 15 * 60 * 1000;

/**
 * Faturas emitidas há mais que isto não são cobradas automaticamente. Ligar a
 * chave num ambiente com faturas pendentes antigas cobraria meses de uma vez,
 * sem aviso ao cliente — isso precisa de decisão humana, não de um cron.
 */
export const JANELA_DE_COBRANCA_DIAS = 35;

const DIA_MS = 24 * 60 * 60 * 1000;

export type MotivoNaoCobrada =
  | "coberta_pela_assinatura"
  | "abaixo_do_minimo"
  | "sem_cliente_no_gateway";

export type ResultadoCobranca =
  | {
      status: "cobrada";
      chargeId: string;
      valorCents: number;
      jaExistia: boolean;
    }
  | {
      status: "ignorada";
      motivo:
        | MotivoNaoCobrada
        | "desligado"
        | "sem_gateway"
        | "ja_cobrada"
        | "nao_pendente"
        | "nao_e_de_ciclo"
        | "fora_da_janela"
        | "em_andamento";
    }
  | { status: "falhou"; erro: string };

export function cobrancaLigada(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.BILLING_CHARGE_INVOICES === "true";
}

interface Deps {
  provider?: BillingProvider;
  agora?: Date;
  env?: Record<string, string | undefined>;
}

/** Grava o motivo de não cobrar, só se mudou e só se a fatura não foi cobrada. */
async function registrarMotivo(
  invoiceId: string,
  atual: string,
  motivo: MotivoNaoCobrada,
): Promise<void> {
  if (atual === motivo) return;
  await prisma.invoice.updateMany({
    where: { id: invoiceId, gatewayChargeId: null },
    data: { chargeSkipReason: motivo },
  });
}

/**
 * Cobra UMA fatura. Seguro para chamar repetidamente: depois da primeira
 * cobrança, devolve `ignorada: ja_cobrada`.
 *
 * Roda fora de sessão (cron), então descobre a empresa com o papel dono e faz
 * todo o resto dentro do escopo dela — o padrão de `prismaAdmin` em db.ts.
 * Com o RLS ligado, uma consulta sem escopo devolveria vazio e a fatura
 * simplesmente nunca seria cobrada, sem erro nenhum.
 */
export async function cobrarFatura(
  invoiceId: string,
  deps: Deps = {},
): Promise<ResultadoCobranca> {
  if (!cobrancaLigada(deps.env))
    return { status: "ignorada", motivo: "desligado" };

  const provider = deps.provider ?? resolveBillingProvider();
  // Sem gateway real, cobrança é manual: a fatura fica pendente para uma
  // pessoa resolver, e o stub não finge ter cobrado.
  if (!provider.external) return { status: "ignorada", motivo: "sem_gateway" };

  const dona = await prismaAdmin.invoice.findUnique({
    where: { id: invoiceId },
    select: { organizationId: true },
  });
  if (!dona) return { status: "falhou", erro: "Fatura não encontrada." };

  return comEscopo(dona.organizationId, () =>
    cobrarNoEscopo(invoiceId, provider, deps.agora ?? new Date()),
  );
}

async function cobrarNoEscopo(
  invoiceId: string,
  provider: BillingProvider,
  agora: Date,
): Promise<ResultadoCobranca> {
  const inv = await prisma.invoice.findUnique({
    where: { id: invoiceId },
    include: {
      lines: { select: { kind: true, totalCents: true } },
      subscription: { select: { asaasCustomerId: true } },
    },
  });
  if (!inv) return { status: "falhou", erro: "Fatura não encontrada." };
  // Fatura de troca de plano ou de ativação já foi paga no checkout.
  if (!inv.cycleKey) return { status: "ignorada", motivo: "nao_e_de_ciclo" };
  if (inv.gatewayChargeId) return { status: "ignorada", motivo: "ja_cobrada" };
  if (inv.status !== "pendente")
    return { status: "ignorada", motivo: "nao_pendente" };
  if (agora.getTime() - inv.issuedAt.getTime() > JANELA_DE_COBRANCA_DIAS * DIA_MS)
    return { status: "ignorada", motivo: "fora_da_janela" };

  const valor = valorAvulsoCents(inv.totalCents, inv.lines);
  if (valor === 0) {
    await registrarMotivo(inv.id, inv.chargeSkipReason, "coberta_pela_assinatura");
    return { status: "ignorada", motivo: "coberta_pela_assinatura" };
  }
  if (valor < MIN_CHARGE_CENTS) {
    await registrarMotivo(inv.id, inv.chargeSkipReason, "abaixo_do_minimo");
    return { status: "ignorada", motivo: "abaixo_do_minimo" };
  }
  const customerId = inv.subscription?.asaasCustomerId;
  if (!customerId) {
    await registrarMotivo(inv.id, inv.chargeSkipReason, "sem_cliente_no_gateway");
    return { status: "ignorada", motivo: "sem_cliente_no_gateway" };
  }

  // Reserva. É um update CONDICIONAL: só uma execução consegue, porque a
  // segunda já encontra `chargeClaimedAt` recente. A garantia é do banco.
  const reserva = await prisma.invoice.updateMany({
    where: {
      id: inv.id,
      gatewayChargeId: null,
      OR: [
        { chargeClaimedAt: null },
        { chargeClaimedAt: { lt: new Date(agora.getTime() - RESERVA_EXPIRA_MS) } },
      ],
    },
    data: { chargeClaimedAt: agora },
  });
  if (reserva.count === 0) return { status: "ignorada", motivo: "em_andamento" };

  const r = await provider.chargeInvoice({
    orgId: inv.organizationId,
    invoiceId: inv.id,
    customerId,
    valueCents: valor,
    description: `ENDURANCE — fatura ${inv.number}: participação, excedentes e adicionais do ciclo`,
    dueDate: new Date(agora.getTime() + PRAZO_DE_PAGAMENTO_DIAS * DIA_MS),
  });

  if (r.ok && r.chargeId) {
    // Se esta escrita falhar, a reserva fica, o id não: depois de expirar, a
    // retomada encontra a cobrança no gateway pela referência e grava.
    await prisma.invoice.update({
      where: { id: inv.id },
      data: {
        gatewayChargeId: r.chargeId,
        gatewayChargeUrl: r.invoiceUrl ?? "",
        chargedCents: valor,
        chargeSkipReason: "",
      },
    });
    return {
      status: "cobrada",
      chargeId: r.chargeId,
      valorCents: valor,
      jaExistia: Boolean(r.alreadyExisted),
    };
  }

  // Falhou: solta a reserva para a próxima execução tentar de novo.
  await prisma.invoice.update({
    where: { id: inv.id },
    data: {
      chargeClaimedAt: null,
      ...(r.belowMinimum ? { chargeSkipReason: "abaixo_do_minimo" } : {}),
    },
  });
  if (r.belowMinimum) return { status: "ignorada", motivo: "abaixo_do_minimo" };

  logger.error("Cobrança avulsa da fatura falhou no gateway", {
    invoiceId: inv.id,
    orgId: inv.organizationId,
    erro: r.error,
  });
  return { status: "falhou", erro: r.error ?? "Falha desconhecida no gateway." };
}

/**
 * Cobra as faturas de ciclo pendentes. É o que o cron chama, depois de fechar
 * os ciclos. Uma fatura que falha não impede as outras.
 */
export async function cobrarFaturasPendentes(deps: Deps = {}): Promise<{
  desligado: boolean;
  cobradas: number;
  ignoradas: number;
  erros: { invoiceId: string; erro: string }[];
}> {
  if (!cobrancaLigada(deps.env))
    return { desligado: true, cobradas: 0, ignoradas: 0, erros: [] };

  const agora = deps.agora ?? new Date();
  // Atravessa todas as empresas: só o papel dono enxerga. Cada fatura é
  // cobrada depois dentro do escopo da sua empresa (ver cobrarFatura).
  const candidatas = await prismaAdmin.invoice.findMany({
    where: {
      cycleKey: { not: null },
      status: "pendente",
      gatewayChargeId: null,
      issuedAt: { gte: new Date(agora.getTime() - JANELA_DE_COBRANCA_DIAS * DIA_MS) },
    },
    select: { id: true },
    orderBy: { issuedAt: "asc" },
    // Teto por execução: o cron roda todo dia, e um lote limitado não deixa
    // um backlog grande estourar o tempo da função.
    take: 200,
  });

  let cobradas = 0;
  let ignoradas = 0;
  const erros: { invoiceId: string; erro: string }[] = [];
  for (const { id } of candidatas) {
    try {
      const r = await cobrarFatura(id, { ...deps, agora });
      if (r.status === "cobrada") cobradas++;
      else if (r.status === "ignorada") ignoradas++;
      else erros.push({ invoiceId: id, erro: r.erro });
    } catch (e) {
      erros.push({ invoiceId: id, erro: (e as Error).message });
    }
  }
  return { desligado: false, cobradas, ignoradas, erros };
}

/**
 * Aplica o evento do gateway sobre uma cobrança AVULSA de fatura. Chamado pelo
 * webhook quando a referência externa tem o prefixo de fatura — e NUNCA passa
 * pela assinatura: pagar a participação não renova o período, e atrasá-la não
 * marca a conta como inadimplente. O que fazer com atraso da parte variável é
 * decisão comercial pendente (C4); até lá, só fica registrado.
 */
export async function aplicarEventoDeFatura(
  invoiceId: string,
  event: string,
  agora: Date = new Date(),
): Promise<{ invoiceId: string; mudou: boolean; orgId: string | null }> {
  // O id vem do payload do gateway (token já conferido). Descobre a empresa
  // com o papel dono e escreve dentro do escopo dela: mesmo que o payload
  // mentisse, o banco recusaria tocar fatura de outra empresa.
  const inv = await prismaAdmin.invoice.findUnique({
    where: { id: invoiceId },
    select: { id: true, organizationId: true },
  });
  if (!inv) return { invoiceId, mudou: false, orgId: null };

  if (event === "PAYMENT_CONFIRMED" || event === "PAYMENT_RECEIVED") {
    // Condicional: reentrega do mesmo evento não reescreve `paidAt`.
    const r = await comEscopo(inv.organizationId, () =>
      prisma.invoice.updateMany({
        where: {
          id: inv.id,
          organizationId: inv.organizationId,
          status: { not: "paga" },
        },
        data: { status: "paga", paidAt: agora },
      }),
    );
    return { invoiceId, mudou: r.count > 0, orgId: inv.organizationId };
  }

  if (
    event === "PAYMENT_OVERDUE" ||
    event === "PAYMENT_REFUNDED" ||
    event.startsWith("PAYMENT_CHARGEBACK")
  )
    logger.warn("Cobrança avulsa de fatura com evento sem regra (C4)", {
      invoiceId,
      orgId: inv.organizationId,
      event,
    });

  return { invoiceId, mudou: false, orgId: inv.organizationId };
}
