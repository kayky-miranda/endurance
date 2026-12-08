/**
 * Ajusta os dados de DEMONSTRAÇÃO da org "mercado-boa-compra" para captura de
 * vídeo. Reversível: grava o estado anterior em scripts/demo-backup.json.
 *
 *   npx tsx --conditions=react-server --env-file=.env scripts/demo-ajustar.mts          (aplica)
 *   npx tsx --conditions=react-server --env-file=.env scripts/demo-ajustar.mts --desfazer
 *
 * Duas correções, ambas de dado, nenhuma de código:
 *
 * 1. Quatro produtos com preço zero ("PAPEL MAXPLOT…") poluem o catálogo e o
 *    PDV, e ainda disparam alerta de estoque baixo em vermelho. São itens de
 *    teste de outro contexto — papel de plotter num mercado. Recebem exclusão
 *    LÓGICA (deletedAt), que é o mecanismo do próprio produto: somem das
 *    listagens e o histórico de vendas continua íntegro.
 *
 * 2. As 40 vendas são mais antigas que a janela de 30 dias do painel, que por
 *    isso mostra "R$ 72,00 · 1 venda". Elas são redistribuídas nos últimos 26
 *    dias, preservando a ordem relativa e a hora do dia de cada uma.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { prisma } from "../lib/db";

const SLUG = "mercado-boa-compra";
const BACKUP = "scripts/demo-backup.json";
const desfazer = process.argv.includes("--desfazer");

const org = await prisma.organization.findUnique({
  where: { slug: SLUG },
  select: { id: true },
});
if (!org) throw new Error(`org ${SLUG} não encontrada`);

interface Backup {
  produtos: { id: string; deletedAt: string | null }[];
  vendas: { id: string; createdAt: string }[];
}

if (desfazer) {
  if (!existsSync(BACKUP)) throw new Error("sem backup para desfazer");
  const b: Backup = JSON.parse(readFileSync(BACKUP, "utf8"));
  for (const p of b.produtos)
    await prisma.product.update({
      where: { id: p.id },
      data: { deletedAt: p.deletedAt ? new Date(p.deletedAt) : null },
    });
  for (const v of b.vendas)
    await prisma.sale.update({
      where: { id: v.id },
      data: { createdAt: new Date(v.createdAt) },
    });
  console.log(`desfeito: ${b.produtos.length} produtos, ${b.vendas.length} vendas`);
  await prisma.$disconnect();
  process.exit(0);
}

// --- 1. Produtos sem preço --------------------------------------------------
// `deletedAt` explícito no where: a extensão de soft-delete do lib/db injeta
// `deletedAt: null` quando o campo não vem, e aí um produto já apagado ficaria
// invisível para o próprio script.
const semPreco = await prisma.product.findMany({
  where: { organizationId: org.id, price: 0, deletedAt: null },
  select: { id: true, name: true, deletedAt: true },
});

// --- 2. Vendas fora da janela ----------------------------------------------
const vendas = await prisma.sale.findMany({
  where: { organizationId: org.id },
  select: { id: true, createdAt: true },
  orderBy: { createdAt: "asc" },
});

writeFileSync(
  BACKUP,
  JSON.stringify(
    {
      produtos: semPreco.map((p) => ({ id: p.id, deletedAt: p.deletedAt })),
      vendas: vendas.map((v) => ({ id: v.id, createdAt: v.createdAt.toISOString() })),
    },
    null,
    2,
  ),
);
console.log(`backup: ${semPreco.length} produtos + ${vendas.length} vendas -> ${BACKUP}\n`);

for (const p of semPreco) {
  await prisma.product.update({
    where: { id: p.id },
    data: { deletedAt: new Date() },
  });
  console.log(`  oculto: ${p.name.slice(0, 42)}`);
}

// Espalha as vendas nos últimos 26 dias, mantendo a ordem e a hora original —
// venda de mercado se concentra em certos horários, e achatar isso deixaria o
// gráfico de "vendas por dia" com cara de dado sintético.
const DIAS = 26;
const agora = Date.now();
let i = 0;
for (const v of vendas) {
  const diaAtras = DIAS - Math.floor((i / vendas.length) * DIAS);
  const base = new Date(agora - diaAtras * 86400_000);
  base.setHours(
    v.createdAt.getHours(),
    v.createdAt.getMinutes(),
    v.createdAt.getSeconds(),
    0,
  );
  await prisma.sale.update({ where: { id: v.id }, data: { createdAt: base } });
  i++;
}
console.log(`\n  ${vendas.length} vendas redistribuídas nos últimos ${DIAS} dias`);

const trinta = new Date(agora - 30 * 86400_000);
const [n30, soma] = await Promise.all([
  prisma.sale.count({ where: { organizationId: org.id, createdAt: { gte: trinta } } }),
  prisma.sale.aggregate({
    where: { organizationId: org.id, createdAt: { gte: trinta } },
    _sum: { total: true },
  }),
]);
console.log(`  janela de 30 dias agora: ${n30} vendas, R$ ${soma._sum.total ?? 0}`);

await prisma.$disconnect();
