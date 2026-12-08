import "server-only";
import { prisma } from "@/lib/db";
import { decimalParaCents } from "./usage-metering";

/**
 * Atendimentos dos quais se pode emitir recibo: CONCLUÍDOS e com valor.
 * É a mesma regra do documento (`document-data.ts`), para a lista nunca
 * oferecer um recibo que a impressão recusaria.
 */
export interface AtendimentoComRecibo {
  id: string;
  realizadoEm: string; // ISO
  cliente: string;
  servico: string;
  profissional: string;
  valorCents: number;
}

export async function atendimentosComRecibo(
  org: string,
  de: Date,
  ate: Date,
): Promise<AtendimentoComRecibo[]> {
  const rows = await prisma.appointment.findMany({
    where: {
      organizationId: org,
      status: "atendido",
      price: { gt: 0 },
      startsAt: { gte: de, lt: ate },
    },
    orderBy: { startsAt: "desc" },
    take: 500,
    select: {
      id: true,
      startsAt: true,
      customerName: true,
      service: true,
      professional: true,
      price: true,
      customer: { select: { name: true } },
    },
  });
  return rows.map((r) => ({
    id: r.id,
    realizadoEm: r.startsAt.toISOString(),
    cliente: r.customer?.name || r.customerName || "—",
    servico: r.service,
    profissional: r.professional,
    valorCents: decimalParaCents(r.price),
  }));
}
