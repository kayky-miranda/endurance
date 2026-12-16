/**
 * VERIFICAÇÃO dos cálculos que passaram a ser feitos NO BANCO (desempenho,
 * 08/12): o resumo do caixa (`cash.ts`) e a DRE do fluxo de caixa
 * (`cashflow.ts`). Antes eles traziam todas as vendas/itens para a memória e
 * somavam em JavaScript; agora agregam no Postgres. Este script monta números
 * conhecidos no STAGING, calcula o esperado à mão e confere.
 *
 *   npx tsx --conditions=react-server --env-file=.env.staging.local scripts/verificar-agregados.mts
 *
 * Aborta se o banco for o do `.env` (produção). Apaga a empresa ZZAGR no fim.
 */
import { readFileSync } from "node:fs";

const host = (u: string) => (u.match(/@([^/:?]+)/) ?? [])[1] ?? "";
const alvo = host(process.env.DATABASE_URL ?? "");
let prod = "";
try {
  prod = host(
    readFileSync(".env", "utf8").match(/^DATABASE_URL=.*$/m)?.[0] ?? "",
  );
} catch {
  /* sem .env local */
}
if (!alvo || alvo === prod) {
  console.log(
    `ABORTADO: banco alvo (${alvo || "nenhum"}) é o do .env — produção.`,
  );
  process.exit(1);
}

const { prismaAdmin: db } = await import("../lib/db.ts");
const { entrarNoEscopo } = await import("../lib/db-rls.ts");
const { getCaixaOverview } = await import("../lib/endurance/cash.ts");
const { getCashflow } = await import("../lib/endurance/cashflow.ts");

const falhas: string[] = [];
const check = (ok: boolean, d: string, x = "") => {
  console.log(`  ${ok ? "OK   " : "FALHA"} ${d}${x ? " :: " + x : ""}`);
  if (!ok) falhas.push(d);
};

const marca = Date.now();
const org = await db.organization.create({
  data: {
    slug: `zzagr-${marca}`,
    name: "ZZAGR",
    niche: "mercado_varejo",
    nicheLabel: "x",
  },
});
try {
  console.log(`Banco: ${alvo}`);
  const op = await db.user.create({
    data: {
      organizationId: org.id,
      email: `zzagr-${marca}@e2e.endurance.test`,
      passwordHash: "x",
      name: "Operador",
      role: "OWNER",
    },
  });
  const outro = await db.user.create({
    data: {
      organizationId: org.id,
      email: `zzagr2-${marca}@e2e.endurance.test`,
      passwordHash: "x",
      name: "Outro",
      role: "MEMBER",
    },
  });
  const pa = await db.product.create({
    data: {
      organizationId: org.id,
      name: "A",
      price: "10.00",
      cost: "4.00",
      stock: 50,
    },
  });
  const pb = await db.product.create({
    data: {
      organizationId: org.id,
      name: "B",
      price: "25.50",
      cost: "11.25",
      stock: 50,
    },
  });
  const pc = await db.product.create({
    data: {
      organizationId: org.id,
      name: "C (apagado)",
      price: "8.00",
      cost: "3.00",
      stock: 50,
    },
  });

  // Caixa do operador: abertura 100, suprimento 50, sangria 30.
  const cx = await db.cashSession.create({
    data: {
      organizationId: org.id,
      userId: op.id,
      status: "aberto",
      openingAmount: "100.00",
    },
  });
  await db.cashMovement.createMany({
    data: [
      { sessionId: cx.id, type: "suprimento", amount: "50.00" },
      { sessionId: cx.id, type: "sangria", amount: "30.00" },
    ],
  });
  // Caixa de OUTRO operador aberto (aparece para o gestor): abertura 20 + venda 5 em dinheiro.
  const cx2 = await db.cashSession.create({
    data: {
      organizationId: org.id,
      userId: outro.id,
      status: "aberto",
      openingAmount: "20.00",
    },
  });

  const venda = async (
    sessao: string | null,
    total: string,
    itens: [string, number, string][],
    pags: [string, string][],
  ) =>
    db.sale.create({
      data: {
        organizationId: org.id,
        token: `zzagr-${marca}-${Math.random()}`,
        total,
        subtotal: total,
        itemsCount: itens.reduce((a, i) => a + i[1], 0),
        cashSessionId: sessao,
        items: {
          create: itens.map(([productId, quantity, unitPrice]) => ({
            productId,
            name: "x",
            quantity,
            unitPrice,
          })),
        },
        payments: {
          create: pags.map(([method, amount]) => ({ method, amount })),
        },
      },
    });
  // Venda 1: 2×A + 1×B = 45.50, paga 30 dinheiro + 15.50 pix.
  await venda(
    cx.id,
    "45.50",
    [
      [pa.id, 2, "10.00"],
      [pb.id, 1, "25.50"],
    ],
    [
      ["dinheiro", "30.00"],
      ["pix", "15.50"],
    ],
  );
  // Venda 2: 3×C = 24.00, toda em dinheiro (C será apagado → custo 0 na DRE).
  await venda(cx.id, "24.00", [[pc.id, 3, "8.00"]], [["dinheiro", "24.00"]]);
  // Venda no caixa do outro: 5.00 em dinheiro (1×A a 5).
  await venda(cx2.id, "5.00", [[pa.id, 1, "5.00"]], [["dinheiro", "5.00"]]);
  await db.product.update({
    where: { id: pc.id },
    data: { deletedAt: new Date() },
  });

  // Financeiro: um recebido hoje 70, uma conta a pagar vencida ontem 12.30.
  await db.financialEntry.createMany({
    data: [
      {
        organizationId: org.id,
        kind: "receber",
        description: "r",
        amount: "70.00",
        status: "pago",
        paidAt: new Date(),
        dueDate: new Date(),
      },
      {
        organizationId: org.id,
        kind: "pagar",
        description: "p",
        amount: "12.30",
        status: "pendente",
        dueDate: new Date(Date.now() - 864e5),
      },
    ],
  });

  console.log("\nCaixa");
  entrarNoEscopo(org.id);
  const ov = await getCaixaOverview(org.id, op.id, "OWNER");
  const b = ov.open?.breakdown;
  check(
    b?.cashSales === 54,
    "vendas em dinheiro = 30 + 24",
    String(b?.cashSales),
  );
  check(
    b?.suprimentos === 50 && b?.sangrias === 30,
    "suprimento 50, sangria 30",
    `${b?.suprimentos}/${b?.sangrias}`,
  );
  check(
    b?.expected === 174,
    "esperado = 100 + 54 + 50 − 30 = 174",
    String(b?.expected),
  );
  check(
    b?.salesTotal === 69.5 && b?.salesCount === 2,
    "total 69,50 em 2 vendas",
    `${b?.salesTotal} / ${b?.salesCount}`,
  );
  check(
    ov.open?.movements.length === 2,
    "movimentos do caixa listados",
    String(ov.open?.movements.length),
  );
  check(
    ov.others.length === 1 && ov.others[0].expected === 25,
    "caixa do outro operador: 20 + 5 = 25",
    JSON.stringify(ov.others.map((o) => o.expected)),
  );
  const ovMembro = await getCaixaOverview(org.id, outro.id, "MEMBER");
  check(
    ovMembro.others.length === 0,
    "quem não é gestor não vê o caixa dos outros",
  );

  console.log("\nDRE");
  const cf = await getCashflow(org.id, 30);
  // Receita = 45.50 + 24 + 5 = 74.50. CMV = 2×4 + 1×11.25 + 3×0 (apagado) + 1×4 = 23.25.
  check(cf.dre.receita === 74.5, "receita = 74,50", String(cf.dre.receita));
  check(
    cf.dre.cmv === 23.25,
    "CMV = 23,25 (produto apagado com custo zero, como antes)",
    String(cf.dre.cmv),
  );
  check(
    cf.dre.lucroBruto === 51.25,
    "lucro bruto = 51,25",
    String(cf.dre.lucroBruto),
  );
  check(
    cf.dre.despesas === 12.3,
    "despesas (a pagar no período) = 12,30",
    String(cf.dre.despesas),
  );
  check(
    cf.dre.resultado === 38.95,
    "resultado = 38,95",
    String(cf.dre.resultado),
  );
  check(
    cf.totalEntradas === 70 && cf.hasData,
    "entradas realizadas = 70",
    String(cf.totalEntradas),
  );
} catch (e) {
  falhas.push("exceção: " + (e as Error).message);
  console.log((e as Error).stack);
} finally {
  // Remove só a empresa criada acima (cascade leva o resto).
  await db.organization.delete({ where: { id: org.id } });
  console.log(falhas.length ? `\n${falhas.length} FALHA(S)` : "\n0 falhas");
  await db.$disconnect();
  process.exit(falhas.length ? 1 : 0);
}
