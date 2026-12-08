// Fecha um ciclo de verdade no banco apontado e confere os critérios de aceite.
//
// Uso: npx tsx --conditions=react-server --env-file=.env.staging.local scripts/check-fechamento.mts
//
// NÃO cria nem apaga assinatura: fotografa os campos mutáveis da assinatura que
// já existe, aponta-a temporariamente para o Flex com uma janela que contém
// vendas reais, fecha, confere, e restaura o estado exato. Apaga apenas a
// fatura que ele mesmo criou, identificada pelo cycleKey.
//
// Nunca rode apontando para produção.
import { prisma } from "@/lib/db";
import { chaveDoCiclo, fecharCiclo } from "@/lib/endurance/cycle-close";
import { centsParaBRL } from "@/lib/endurance/billing-engine";
import { versaoVigente } from "@/lib/endurance/plan-store";

const SLUG = "mercado-boa-compra";
let falhas = 0;
const ok = (cond: boolean, msg: string) => {
  if (!cond) falhas++;
  console.log(`  ${cond ? "✓" : "✗"} ${msg}`);
};

const org = await prisma.organization.findUnique({ where: { slug: SLUG } });
if (!org) {
  console.error(`organização ${SLUG} não encontrada`);
  process.exit(1);
}

const original = await prisma.subscription.findUnique({
  where: { organizationId: org.id },
});
if (!original) {
  console.error(`${SLUG} não tem assinatura — nada a fechar.`);
  process.exit(1);
}

const flex = await versaoVigente("flex");
if (!flex?.planVersionId) {
  console.error("plano flex não semeado — rode seed-catalogo-comercial");
  process.exit(1);
}

// Janela de 30 dias a partir da primeira venda real da organização.
const primeira = await prisma.sale.findFirst({
  where: { organizationId: org.id },
  orderBy: { createdAt: "asc" },
  select: { createdAt: true },
});
if (!primeira) {
  console.error(`${SLUG} não tem vendas — o teste do híbrido ficaria vazio.`);
  process.exit(1);
}
const inicio = new Date(primeira.createdAt);
inicio.setUTCHours(0, 0, 0, 0);
const fim = new Date(inicio);
fim.setUTCDate(fim.getUTCDate() + 30);
const cycleKey = chaveDoCiclo(inicio);

console.log(`\nCiclo de teste: ${cycleKey} → ${fim.toISOString().slice(0, 10)}`);
console.log(
  `Estado original: plano ${original.plan}, versão ${
    original.planVersionId ?? "(catálogo)"
  }, ${original.status}`,
);

// Se já houver fatura com este cycleKey, é de outra coisa — não mexe.
const colisao = await prisma.invoice.findFirst({
  where: { organizationId: org.id, cycleKey },
});
if (colisao) {
  console.error(
    `já existe fatura com cycleKey ${cycleKey} (${colisao.number}) — abortando para não apagar dado alheio.`,
  );
  process.exit(1);
}

// Ids das faturas que já existiam. Tudo que aparecer além destas foi criado por
// este script e tem de sair — a primeira versão limpava só a fatura do próprio
// cycleKey, e quando o teste descobriu o bug do fechamento encadeado deixou uma
// fatura órfã no staging.
const faturasAntes = new Set(
  (
    await prisma.invoice.findMany({
      where: { organizationId: org.id },
      select: { id: true },
    })
  ).map((i) => i.id),
);

const snapshot = {
  plan: original.plan,
  planRefId: original.planRefId,
  planVersionId: original.planVersionId,
  status: original.status,
  seats: original.seats,
  currentPeriodStart: original.currentPeriodStart,
  currentPeriodEnd: original.currentPeriodEnd,
  fiscalDocsUsed: original.fiscalDocsUsed,
  fiscalDocsSince: original.fiscalDocsSince,
  aiCreditsUsed: original.aiCreditsUsed,
  aiCreditsSince: original.aiCreditsSince,
  creditoCents: original.creditoCents,
};

await prisma.subscription.update({
  where: { id: original.id },
  data: {
    plan: "flex",
    planRefId: "flex",
    planVersionId: flex.planVersionId,
    status: "active",
    currentPeriodStart: inicio,
    currentPeriodEnd: fim,
    fiscalDocsUsed: 250, // 50 além da franquia de 200
    fiscalDocsSince: inicio,
    creditoCents: 0,
  },
});

try {
  console.log("\n1. Primeiro fechamento");
  const r1 = await fecharCiclo(org.id, { em: new Date(), forcar: cycleKey });
  if (!r1.ok) {
    console.error("  ✗ recusou:", r1.motivo);
    falhas++;
  } else {
    console.log(
      `  fatura ${r1.fatura.number} · ${centsParaBRL(r1.fatura.totalCents)}`,
    );
    for (const l of r1.fatura.linhas)
      console.log(
        `    [${l.kind}] ${l.descricao}` +
          (l.quantidade > 1 ? ` ×${l.quantidade}` : "") +
          ` = ${centsParaBRL(l.totalCents)}`,
      );

    const soma = r1.fatura.linhas.reduce((t, l) => t + l.totalCents, 0);
    ok(soma === r1.fatura.totalCents, `soma das linhas = total (${soma})`);
    ok(!r1.jaExistia, "primeira execução criou a fatura");
    ok(
      r1.fatura.linhas.some(
        (l) => l.kind === "excedente" && l.quantidade === 50,
      ),
      "50 documentos excedentes cobrados",
    );
    ok(
      r1.fatura.linhas.some((l) => l.descricao.includes("0,5%")),
      "participação no faturamento cobrada",
    );

    const persistida = await prisma.invoice.findFirst({
      where: { organizationId: org.id, cycleKey },
      include: { lines: true },
    });
    ok(persistida != null, "fatura persistida no banco");
    ok(
      persistida?.lines.length === r1.fatura.linhas.length,
      `linhas persistidas (${persistida?.lines.length})`,
    );
    ok(
      Math.round(Number(persistida?.amount) * 100) === persistida?.totalCents,
      `amount Decimal em sincronia (${persistida?.amount})`,
    );
    ok(
      persistida?.planVersionId === flex.planVersionId,
      "versão de plano gravada na fatura",
    );
    ok(persistida?.status === "pendente", "fatura nasce pendente, não paga");
  }

  console.log("\n2. Segundo fechamento (idempotência)");
  const antes = await prisma.invoice.count({
    where: { organizationId: org.id },
  });
  // Forçar o MESMO ciclo de novo: o período já girou, então a chave não
  // corresponde mais e o fechamento recusa. É o que impede o suporte de cobrar
  // dois ciclos apertando o botão duas vezes.
  const r2 = await fecharCiclo(org.id, { em: new Date(), forcar: cycleKey });
  const depois = await prisma.invoice.count({
    where: { organizationId: org.id },
  });
  ok(depois === antes, `não criou segunda fatura (${antes} → ${depois})`);
  ok(!r2.ok, `recusou repetir: ${r2.ok ? "" : r2.motivo}`);

  console.log("\n3. Virada do ciclo");
  const atual = await prisma.subscription.findUnique({
    where: { id: original.id },
  });
  ok(
    atual?.currentPeriodStart.getTime() === fim.getTime(),
    "período girou para o ciclo seguinte",
  );
  ok(atual?.fiscalDocsUsed === 0, "contador de documentos zerado");

  console.log("\n4. Recuperação de atraso (caminho do cron)");
  // Esta assinatura estava com o ciclo vencido há meses. O cron sem forçar
  // fecha o ciclo SEGUINTE, um por execução, até alcançar o presente. Isso é
  // correto: ciclo consumido e não faturado é ciclo devido.
  //
  // A garantia que importa não é "não fatura nada" — é que nenhum cycleKey
  // recebe duas faturas. Quem garante é o índice único.
  const r4 = await fecharCiclo(org.id, { em: new Date() });
  ok(r4.ok, "fechou o ciclo seguinte (recuperação de atraso)");
  ok(
    r4.ok && r4.fatura.cycleKey !== cycleKey,
    `ciclo diferente do primeiro (${r4.ok ? r4.fatura.cycleKey : "—"})`,
  );

  const chaves = (
    await prisma.invoice.findMany({
      where: { organizationId: org.id, cycleKey: { not: null } },
      select: { cycleKey: true },
    })
  ).map((i) => i.cycleKey);
  ok(
    chaves.length === new Set(chaves).size,
    `nenhum cycleKey duplicado (${chaves.length} faturas de ciclo)`,
  );

  // E quando alcança o presente, para.
  const emFuturo = await prisma.subscription.findUnique({
    where: { id: original.id },
  });
  const jaAlcancou = emFuturo!.currentPeriodEnd > new Date();
  if (jaAlcancou) {
    const r5 = await fecharCiclo(org.id, { em: new Date() });
    ok(!r5.ok, "com o ciclo em andamento, recusa");
  } else {
    console.log("  — ainda há ciclos vencidos a recuperar, nada a afirmar aqui");
  }
} finally {
  console.log("\nRestaurando…");
  const agora = await prisma.invoice.findMany({
    where: { organizationId: org.id },
    select: { id: true, number: true },
  });
  const minhas = agora.filter((i) => !faturasAntes.has(i.id));
  if (minhas.length) {
    await prisma.invoiceLine.deleteMany({
      where: { invoiceId: { in: minhas.map((i) => i.id) } },
    });
    await prisma.invoice.deleteMany({
      where: { id: { in: minhas.map((i) => i.id) } },
    });
  }
  await prisma.subscription.update({
    where: { id: original.id },
    data: snapshot,
  });

  const volta = await prisma.subscription.findUnique({
    where: { id: original.id },
  });
  const restaurou =
    volta?.plan === snapshot.plan &&
    volta?.planVersionId === snapshot.planVersionId &&
    volta?.currentPeriodStart.getTime() ===
      snapshot.currentPeriodStart.getTime() &&
    volta?.fiscalDocsUsed === snapshot.fiscalDocsUsed &&
    volta?.creditoCents === snapshot.creditoCents;
  const sobrou = await prisma.invoice.count({
    where: { organizationId: org.id, id: { notIn: [...faturasAntes] } },
  });
  console.log(
    restaurou && sobrou === 0
      ? `✓ assinatura restaurada; faturas de teste removidas: ${
          minhas.map((i) => i.number).join(", ") || "nenhuma"
        }`
      : "✗ ATENÇÃO: estado NÃO restaurado por completo",
  );
  if (!restaurou || sobrou !== 0) falhas++;
}

console.log(falhas === 0 ? "\n✓ todos os critérios" : `\n✗ ${falhas} falha(s)`);
await prisma.$disconnect();
process.exit(falhas === 0 ? 0 : 1);
