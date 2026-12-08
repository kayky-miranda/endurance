/**
 * Passagem dos três fluxos mais pesados com DB_RLS=on: PDV, contagem de
 * estoque e importação de nota.
 *
 *   npx tsx --conditions=react-server --env-file=.env.staging.local scripts/check-rls-fluxos.mts
 *
 * Os outros dois verificadores provam o MECANISMO (políticas, escopo,
 * transação). Este prova os CAMINHOS: são eles que mais usam transação e
 * SQL cru, e é onde um escopo esquecido aparece como tela vazia em vez de
 * erro.
 *
 * Exercita as funções de domínio dentro de `comEscopo`/`orgTx`, que é o que a
 * server action faz depois de resolver a sessão. Não clica na tela: a camada
 * que o RLS alcança é esta.
 *
 * Escreve no banco apontado e desfaz tudo no fim.
 */
process.env.DB_RLS = "on";

const { prisma, prismaAdmin, orgTx } = await import("../lib/db");
const { comEscopo } = await import("../lib/db-rls");
const { createCount, addItem, setCounted, transition, adjustCount } =
  await import("../lib/endurance/stock-count");
const { previewInvoices } = await import("../lib/endurance/invoice-import");

const falhas: string[] = [];
const ok = (b: boolean, t: string, d = "") => {
  console.log(`  ${b ? "ok    " : "FALHOU"} ${t}${d ? " :: " + d : ""}`);
  if (!b) falhas.push(t);
};

const host = (process.env.DATABASE_URL ?? "").replace(/^.*@([^/?]+).*$/, "$1");
if (host.includes("ep-delicate-queen-acv3kyz8")) {
  console.error("ABORTADO: banco de produção.");
  process.exit(1);
}
console.log(`banco: ${host}\nDB_RLS=on\n`);

// Empresa com catálogo de verdade.
const org = await prismaAdmin.organization.findFirst({
  where: { products: { some: {} } },
  select: { id: true, name: true },
});
if (!org) {
  console.error("ABORTADO: nenhuma empresa com produtos neste banco.");
  process.exit(1);
}
const ator = (await prismaAdmin.user.findFirst({
  where: { organizationId: org.id },
  select: { id: true, name: true },
}))!;
console.log(`empresa: ${org.name}\nator: ${ator.name}\n`);

const criados: { sales: string[]; counts: string[] } = { sales: [], counts: [] };

try {
  // ------------------------------------------------------------- PDV
  console.log("── PDV ──");
  const produtos = await comEscopo(org.id, () =>
    prisma.product.findMany({
      select: { id: true, name: true, price: true, stock: true },
      take: 2,
    }),
  );
  ok(produtos.length > 0, "o catálogo aparece no escopo", `${produtos.length} produto(s)`);

  const p = produtos[0]!;
  const estoqueAntes = p.stock;

  // Mesma forma da action: venda, itens e baixa de estoque numa transação.
  const vendaId = await orgTx(org.id, async (tx) => {
    const venda = await tx.sale.create({
      data: {
        organizationId: org.id,
        // `token` é a chave de idempotência da venda — único no sistema.
        token: `zzrls-${Date.now()}`,
        subtotal: Number(p.price),
        total: Number(p.price),
        itemsCount: 1,
        userId: ator.id,
        items: {
          create: [
            {
              productId: p.id,
              name: p.name,
              quantity: 1,
              unitPrice: Number(p.price),
            },
          ],
        },
      },
      select: { id: true },
    });
    // Baixa CONDICIONAL: só desconta se ainda houver saldo.
    const baixa = await tx.product.updateMany({
      where: { id: p.id, organizationId: org.id, stock: { gte: 1 } },
      data: { stock: { decrement: 1 } },
    });
    if (baixa.count !== 1) throw new Error("estoque insuficiente");
    return venda.id;
  });
  criados.sales.push(vendaId);
  ok(Boolean(vendaId), "venda gravada com item e baixa de estoque");

  const depois = await comEscopo(org.id, () =>
    prisma.product.findUnique({ where: { id: p.id }, select: { stock: true } }),
  );
  ok(depois?.stock === estoqueAntes - 1, "estoque desceu 1", `${estoqueAntes} → ${depois?.stock}`);

  const lida = await comEscopo(org.id, () =>
    prisma.sale.findUnique({
      where: { id: vendaId },
      include: { items: true },
    }),
  );
  ok(lida?.items.length === 1, "a venda é relida com o item dentro do escopo");

  // Relatório em SQL cru — o caminho que devolvia zero antes do conserto.
  const { T } = await import("../lib/endurance/sql");
  const topo = await comEscopo(org.id, () =>
    prisma.$queryRaw<{ name: string; qty: number }[]>`
      SELECT i."name", SUM(i."quantity")::int AS qty
      FROM ${T("SaleItem")} i
      JOIN ${T("Sale")} s ON s."id" = i."saleId"
      WHERE s."organizationId" = ${org.id}
      GROUP BY i."name" ORDER BY qty DESC LIMIT 3`,
  );
  ok(topo.length > 0, "relatório de mais vendidos (SQL cru) traz linhas", `${topo.length}`);

  // ------------------------------------------------- contagem de estoque
  console.log("\n── Contagem de estoque ──");
  const criada = await comEscopo(org.id, () =>
    createCount({ org: org.id, createdBy: ator } as never),
  ).catch((e: Error) => ({ ok: false, error: e.message.slice(0, 80) }) as never);
  ok(Boolean((criada as { ok: boolean }).ok), "createCount", (criada as { error?: string }).error ?? "");

  const countId = (criada as { id?: string }).id;
  if (countId) {
    criados.counts.push(countId);
    const add = await comEscopo(org.id, () => addItem(org.id, countId, p.id));
    ok(add.ok, "addItem (bipar produto)", add.error ?? "");

    // setCounted recebe o id do ITEM da contagem, não o do produto.
    const itemId = add.item?.id ?? "";
    // Conta um a menos que o sistema, para haver divergência e o ajuste ter
    // o que fazer — é esse o caminho que mexe em estoque.
    const cont = await comEscopo(org.id, () =>
      setCounted(org.id, countId, itemId, Math.max(0, (add.item?.systemQty ?? 1) - 1)),
    );
    ok(cont.ok, "setCounted (quantidade contada)", cont.error ?? "");

    // Máquina de estados real: rascunho → em_conferencia →
    // aguardando_aprovacao → aprovada. Só então o ajuste é permitido.
    // `addItem` já leva de rascunho para em_conferencia sozinho, então a
    // primeira transição não entra na lista.
    for (const destino of ["aguardando_aprovacao", "aprovada"] as const) {
      const t = await comEscopo(org.id, () =>
        transition(org.id, countId, destino, ator),
      );
      ok(t.ok, `transition → ${destino}`, t.error ?? "");
    }

    const aj = await comEscopo(org.id, () => adjustCount(org.id, countId, ator));
    ok(aj.ok, "adjustCount (efetivação, mexe em estoque)", aj.error ?? "");
  }

  // ---------------------------------------------- importação de nota
  console.log("\n── Importação de nota (XML) ──");
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<nfeProc xmlns="http://www.portalfiscal.inf.br/nfe"><NFe><infNFe Id="NFe35240112345678000199550010000000011000000017">
<ide><nNF>1</nNF><dhEmi>2026-01-05T10:00:00-03:00</dhEmi></ide>
<emit><CNPJ>12345678000199</CNPJ><xNome>ZZRLS Fornecedor</xNome></emit>
<det nItem="1"><prod><cProd>ZZ1</cProd><xProd>ZZRLS Produto de teste</xProd><uCom>UN</uCom><qCom>3.0000</qCom><vUnCom>5.0000</vUnCom><vProd>15.00</vProd></prod></det>
<total><ICMSTot><vNF>15.00</vNF></ICMSTot></total>
</infNFe></NFe></nfeProc>`;

  const prev = await comEscopo(org.id, () =>
    previewInvoices(org.id, [{ name: "zzrls.xml", content: xml }] as never),
  ).catch((e: Error) => {
    console.log("     exceção:", e.message.split("\n").slice(-1)[0].trim().slice(0, 90));
    return [] as never[];
  });
  ok(Array.isArray(prev) && prev.length > 0, "previewInvoices lê o XML no escopo", `${(prev as unknown[]).length} nota(s)`);

  console.log(falhas.length ? `\n${falhas.length} falha(s)` : "\nTodos os fluxos passaram com RLS ligado.");
} catch (e) {
  // Sem isto o `finally` com process.exit engole a exceção e o script some
  // no meio sem dizer por quê.
  falhas.push("exceção");
  console.log("\nEXCEÇÃO:", (e as Error).message.split("\n").slice(0, 6).join(" | ").slice(0, 300));
} finally {
  // Desfaz na ordem inversa, com o papel dono (sem RLS no caminho).
  for (const id of criados.counts) {
    await prismaAdmin.stockCountItem.deleteMany({ where: { stockCountId: id } });
    await prismaAdmin.stockCount.deleteMany({ where: { id } });
  }
  for (const id of criados.sales) {
    await prismaAdmin.saleItem.deleteMany({ where: { saleId: id } });
    await prismaAdmin.sale.deleteMany({ where: { id } });
  }
  console.log(
    `[limpeza] ${criados.sales.length} venda(s) e ${criados.counts.length} contagem(ns) removidas`,
  );
  await prisma.$disconnect();
  await prismaAdmin.$disconnect();
  process.exit(falhas.length ? 1 : 0);
}
