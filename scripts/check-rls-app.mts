/**
 * VERIFICADOR DO LADO DA APLICAÇÃO.
 *
 * O check-rls.mts prova que o BANCO segura um atacante em SQL puro. Este prova
 * a outra metade: que o app, passando pelo Prisma e pela extensão de escopo,
 * enxerga exatamente a empresa certa — nem menos (tela vazia) nem mais
 * (vazamento). Roda com DB_RLS ligado à força, independente do ambiente.
 */
process.env.DB_RLS = "on";
const { prisma, prismaAdmin, orgTx } = await import("../lib/db");
const { comEscopo } = await import("../lib/db-rls");

const falhas: string[] = [];
const conf = (ok: boolean, rot: string, det: string) => {
  console.log(`  ${ok ? "ok    " : "FALHOU"} ${rot}${det ? " :: " + det : ""}`);
  if (!ok) falhas.push(rot + " :: " + det);
};

const papel = await prisma.$queryRawUnsafe<{ current_user: string }[]>("SELECT current_user");
conf(papel[0].current_user === "endurance_app", "o app conecta como papel restrito", papel[0].current_user);

const orgs = await prismaAdmin.organization.findMany({ select: { id: true, name: true } });
const comDado = [];
for (const o of orgs)
  comDado.push({ ...o, n: await prismaAdmin.customer.count({ where: { organizationId: o.id } }) });
comDado.sort((a, b) => b.n - a.n);
const [A, B] = comDado;
const total = comDado.reduce((s, o) => s + o.n, 0);
console.log(`\n  ${orgs.length} empresas, ${total} clientes no total`);
console.log(`  A="${A.name}" tem ${A.n} | B="${B.name}" tem ${B.n}\n`);

// Cada operação precisa dar o número da empresa escopada — não o total.
for (const op of ["count", "findMany", "findFirst", "aggregate"] as const) {
  const roda = (o: { id: string }) =>
    comEscopo(o.id, async () => {
      if (op === "count") return prisma.customer.count();
      if (op === "findMany") return (await prisma.customer.findMany()).length;
      if (op === "findFirst") return (await prisma.customer.findFirst()) ? 1 : 0;
      return (await prisma.customer.aggregate({ _count: true }))._count;
    });
  const rA = (await roda(A)) as number;
  const esperaA = op === "findFirst" ? (A.n > 0 ? 1 : 0) : A.n;
  conf(rA === esperaA, `${op.padEnd(9)} escopado na A`, `${rA} (esperado ${esperaA})`);
  const rB = (await roda(B)) as number;
  const esperaB = op === "findFirst" ? (B.n > 0 ? 1 : 0) : B.n;
  conf(rB === esperaB, `${op.padEnd(9)} escopado na B`, `${rB} (esperado ${esperaB})`);
  conf(rA !== total || total === A.n, `${op.padEnd(9)} não devolve o total geral`, `${rA} vs total ${total}`);
}

conf((await prisma.customer.count()) === 0, "sem escopo o app não lê nada (falha fechada)", "");

// Excluídos e cancelados somem também pelo client do app. Regressão de um
// defeito real: o gancho do RLS re-despachava a consulta ANTES do filtro de
// soft delete, e com DB_RLS=on o app mostrava excluído e contava cancelada.
{
  const m = "ZZAPP excluido " + Date.now();
  const p = await prismaAdmin.product.create({
    data: { organizationId: A.id, name: m, price: "1", deletedAt: new Date() },
  });
  const v = await prismaAdmin.sale.create({
    data: { organizationId: A.id, total: 5, itemsCount: 1, token: m, canceledAt: new Date() },
  });
  try {
    await comEscopo(A.id, async () => {
      const n = [
        (await prisma.product.findMany({ where: { name: m } })).length,
        await prisma.product.count({ where: { name: m } }),
        (await prisma.product.updateMany({ where: { name: m }, data: { price: 2 } })).count,
      ];
      conf(n.every((x) => x === 0), "produto excluído não aparece nem é alterado", n.join("/"));
      const c = await prisma.sale.count({ where: { id: v.id } });
      conf(c === 0, "venda cancelada não conta", String(c));
      const q = await prisma.sale.count({ where: { id: v.id, canceledAt: { not: null } } });
      conf(q === 1, "cancelada aparece quando pedida", String(q));
    });
  } finally {
    await prismaAdmin.sale.delete({ where: { id: v.id } });
    await prismaAdmin.product.delete({ where: { id: p.id } });
  }
}

// Escrita: carimbar outra empresa tem que ser recusado pelo banco.
let plantou = false;
try {
  await comEscopo(A.id, () =>
    prisma.customer.create({ data: { organizationId: B.id, name: "ZZAPP invasor" } }),
  );
  plantou = true;
} catch (e) {
  console.log(`     recusado: ${(e as Error).message.split("\n").pop()?.slice(0, 70)}`);
}
conf(!plantou, "create carimbando a organização da B", plantou ? "PLANTOU" : "");
if (plantou)
  await prismaAdmin.customer.deleteMany({ where: { name: "ZZAPP invasor" } });

// orgTx: escopo E atomicidade. O segundo caso é regressão de um defeito real —
// numa $transaction comum a extensão tira a operação da transação do chamador
// e a escrita SOBREVIVE ao rollback.
const marca = "ZZAPP tx " + Date.now();
conf((await orgTx(A.id, (tx) => tx.customer.count())) === A.n, "orgTx enxerga só a empresa escopada", "");
try {
  await orgTx(A.id, async (tx) => {
    await tx.customer.create({ data: { organizationId: A.id, name: marca } });
    throw new Error("rollback proposital");
  });
} catch { /* esperado */ }
const sobrou = await prismaAdmin.customer.count({ where: { name: marca } });
conf(sobrou === 0, "orgTx desfaz a escrita no rollback", `${sobrou} linha(s) sobreviveram`);
await orgTx(A.id, (tx) => tx.customer.create({ data: { organizationId: A.id, name: marca } }));
conf((await prismaAdmin.customer.count({ where: { name: marca } })) === 1, "orgTx commita quando não há erro", "");
await prismaAdmin.customer.deleteMany({ where: { name: marca } });

// UPDATE e DELETE por id, fora de transação. Faltavam aqui, e foi
// exatamente por onde o login quebrou: `prisma.user.update` dentro de
// comEscopo estourava P2025 e devolvia 500.
{
  const alvo = await prismaAdmin.customer.create({
    data: { organizationId: A.id, name: "ZZAPP alvo update" },
  });

  let erroUpdate = "";
  const atualizou = await comEscopo(A.id, () =>
    prisma.customer.update({
      where: { id: alvo.id },
      data: { name: "ZZAPP alvo renomeado" },
    }),
  ).catch((e: Error) => {
    erroUpdate = e.message.split("\n").slice(-2).join(" ").trim().slice(0, 90);
    return null;
  });
  conf(
    atualizou !== null,
    "update por id dentro de comEscopo",
    erroUpdate || "ok",
  );

  // Mesmo update, agora dentro de orgTx com o `tx`. Separa duas causas
  // possíveis: política do banco recusando, ou o caminho da extensão.
  let erroTx = "";
  const viaOrgTx = await orgTx(A.id, (tx) =>
    tx.customer.update({
      where: { id: alvo.id },
      data: { name: "ZZAPP alvo via tx" },
    }),
  ).catch((e: Error) => {
    erroTx = e.message.split("\n").slice(-2).join(" ").trim().slice(0, 90);
    return null;
  });
  conf(viaOrgTx !== null, "update por id com o tx de orgTx", erroTx || "ok");

  let erroDelete = "";
  const apagou = await comEscopo(A.id, () =>
    prisma.customer.delete({ where: { id: alvo.id } }),
  ).catch((e: Error) => {
    erroDelete = e.message.split("\n").slice(-2).join(" ").trim().slice(0, 90);
    return null;
  });
  conf(apagou !== null, "delete por id dentro de comEscopo", erroDelete || "ok");

  await prismaAdmin.customer.deleteMany({ where: { id: alvo.id } });
}

// SQL cru não é operação de modelo, então a extensão que carimba o escopo
// não o alcança: quem carimba é a transação. Um relatório em `$queryRaw`
// rodando fora de `orgTx` encontra o RLS fechado e devolve ZERO — tela vazia,
// sem erro nenhum. É o pior tipo de defeito, e por isso tem checagem própria.
{
  const { T } = await import("../lib/endurance/sql");
  const contarCru = async () => {
    const r = await prisma.$queryRaw<
      { n: number }[]
    >`SELECT count(*)::int AS n FROM ${T("Customer")} c`;
    return Number(r[0]?.n ?? -1);
  };

  // Dentro de orgTx é obrigatório usar o `tx`: o escopo foi carimbado NAQUELA
  // conexão. Chamar o `prisma` de fora aqui dentro roda noutra conexão, sem
  // carimbo, e volta zero — por isso o teste usa `tx`, como o código deve.
  const viaTx = await orgTx(A.id, async (tx) => {
    const r = await tx.$queryRaw<
      { n: number }[]
    >`SELECT count(*)::int AS n FROM ${T("Customer")} c`;
    return Number(r[0]?.n ?? -1);
  });
  conf(
    viaTx === A.n,
    "$queryRaw com o tx de orgTx enxerga a empresa",
    `${viaTx} (esperado ${A.n})`,
  );

  const soComEscopo = await comEscopo(A.id, contarCru);
  conf(
    soComEscopo === A.n,
    "$queryRaw só com comEscopo enxerga a empresa",
    `${soComEscopo} (esperado ${A.n}) — zero aqui = relatório vazio em produção`,
  );
}

console.log(falhas.length ? `\n  ${falhas.length} falha(s)` : "\n  App isolado: tudo bateu.");
await prisma.$disconnect();
await prismaAdmin.$disconnect();
process.exit(falhas.length ? 1 : 0);
