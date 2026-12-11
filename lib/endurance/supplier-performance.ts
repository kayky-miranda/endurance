import "server-only";
import { prisma } from "@/lib/db";
import { money } from "./money";

// ---------------------------------------------------------------------------
// Relacionamento com o fornecedor (D65): tudo o que a empresa já fez com ele,
// tirado dos pedidos, notas de entrada e contas a pagar — sem tabela nova.
// ---------------------------------------------------------------------------

const DIA = 86_400_000;
const dia = (d: Date) => d.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });

export async function getDesempenhoFornecedor(org: string, supplierId: string) {
  const sup = await prisma.supplier.findUnique({
    where: { id: supplierId },
    include: { contacts: true },
  });
  if (!sup || sup.organizationId !== org) return null;

  const [pedidos, notas, titulos, produtos, itensNota] = await Promise.all([
    prisma.purchaseOrder.findMany({
      where: { organizationId: org, supplierId },
      orderBy: { createdAt: "desc" },
      take: 200,
      select: { id: true, status: true, total: true, createdAt: true, expectedDate: true, receivedAt: true, sentAt: true },
    }),
    prisma.importedInvoice.findMany({
      where: { organizationId: org, OR: [{ supplierId }, ...(sup.cnpj ? [{ emitCnpj: sup.cnpj }] : [])] },
      orderBy: { dhEmi: "desc" },
      take: 200,
      select: { id: true, numero: true, modelo: true, total: true, dhEmi: true, etapa: true, divergencias: true, situacao: true },
    }),
    prisma.financialEntry.findMany({
      where: { organizationId: org, supplierId, kind: "pagar", status: { not: "cancelado" } },
      orderBy: { dueDate: "asc" },
      select: { id: true, description: true, amount: true, dueDate: true, status: true, bloqueado: true },
      take: 100,
    }),
    prisma.productSupplier.findMany({
      where: { organizationId: org, supplierId },
      include: { product: { select: { name: true } } },
      take: 100,
    }),
    // Histórico de preço: itens das notas CONFERIDAS deste fornecedor.
    prisma.importedInvoiceItem.findMany({
      where: {
        organizationId: org,
        productId: { not: null },
        invoice: { supplierId, etapa: "conferido" },
      },
      select: { productId: true, name: true, unitCost: true, invoice: { select: { dhEmi: true } } },
      orderBy: { invoice: { dhEmi: "asc" } },
      take: 500,
    }),
  ]);

  const recebidos = pedidos.filter((p) => p.receivedAt);
  const comPrazo = recebidos.filter((p) => p.expectedDate);
  const noPrazo = comPrazo.filter((p) => p.receivedAt! <= new Date(p.expectedDate!.getTime() + DIA - 1));
  const prazoMedio = recebidos.length
    ? Math.round(
        recebidos.reduce((a, p) => a + (p.receivedAt!.getTime() - (p.sentAt ?? p.createdAt).getTime()), 0) /
          recebidos.length /
          DIA,
      )
    : null;
  const conferidas = notas.filter((n) => n.etapa === "conferido" && n.situacao === "autorizada");
  const comprado = conferidas.reduce((a, n) => a + money(n.total), 0);

  // Preço por produto: primeiro × último × variação.
  const porProduto = new Map<string, { name: string; pontos: { data: string; valor: number }[] }>();
  for (const it of itensNota) {
    const cur = porProduto.get(it.productId!) ?? { name: it.name, pontos: [] };
    cur.pontos.push({ data: dia(it.invoice.dhEmi), valor: Number(it.unitCost) });
    porProduto.set(it.productId!, cur);
  }
  const precos = [...porProduto.entries()]
    .map(([productId, v]) => {
      const primeiro = v.pontos[0].valor;
      const ultimo = v.pontos[v.pontos.length - 1].valor;
      return {
        productId,
        name: v.name,
        compras: v.pontos.length,
        primeiro,
        ultimo,
        variacaoPct: primeiro > 0 ? Math.round(((ultimo - primeiro) / primeiro) * 1000) / 10 : 0,
        pontos: v.pontos.slice(-12),
      };
    })
    .sort((a, b) => Math.abs(b.variacaoPct) - Math.abs(a.variacaoPct))
    .slice(0, 15);

  return {
    fornecedor: {
      id: sup.id,
      name: sup.name,
      razaoSocial: sup.razaoSocial,
      cnpj: sup.cnpj,
      email: sup.email,
      phone: sup.phone,
      city: sup.city,
      state: sup.state,
      paymentTermDays: sup.paymentTermDays,
      status: sup.status,
      contatos: sup.contacts.map((c) => ({ name: c.name, role: c.role, phone: c.phone || c.mobile, email: c.email })),
    },
    indicadores: {
      volumeComprado: Math.round(comprado * 100) / 100,
      pedidos: pedidos.length,
      pedidosAbertos: pedidos.filter((p) => ["aberto", "aguardando_aprovacao", "enviado", "confirmado", "parcial"].includes(p.status)).length,
      notas: notas.length,
      pontualidadePct: comPrazo.length ? Math.round((noPrazo.length / comPrazo.length) * 100) : null,
      entregasAvaliadas: comPrazo.length,
      prazoMedioDias: prazoMedio,
      notasComDivergencia: notas.filter((n) => n.divergencias > 0).length,
      aPagar: Math.round(titulos.filter((t) => t.status === "pendente").reduce((a, t) => a + money(t.amount), 0) * 100) / 100,
    },
    pedidos: pedidos.slice(0, 20).map((p) => ({
      id: p.id,
      codigo: `PC-${p.id.slice(-6).toUpperCase()}`,
      status: p.status,
      total: money(p.total),
      criado: dia(p.createdAt),
      previsto: p.expectedDate ? dia(p.expectedDate) : null,
      recebido: p.receivedAt ? dia(p.receivedAt) : null,
      atrasado: Boolean(p.expectedDate && (p.receivedAt ?? new Date()) > new Date(p.expectedDate.getTime() + DIA)),
    })),
    notas: notas.slice(0, 20).map((n) => ({
      id: n.id,
      numero: `${n.modelo === "57" ? "CT-e" : "NF-e"} ${n.numero}`,
      total: money(n.total),
      emissao: dia(n.dhEmi),
      etapa: n.etapa,
      divergencias: n.divergencias,
      cancelada: n.situacao !== "autorizada",
    })),
    titulos: titulos.map((t) => ({
      id: t.id,
      descricao: t.description,
      valor: money(t.amount),
      vencimento: dia(t.dueDate),
      status: t.status,
      bloqueado: t.bloqueado,
    })),
    produtos: produtos.map((p) => ({
      productId: p.productId,
      name: p.product.name,
      codigoFornecedor: p.supplierSku,
      custo: money(p.unitCost),
    })),
    precos,
  };
}
