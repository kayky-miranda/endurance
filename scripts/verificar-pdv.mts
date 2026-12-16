/**
 * AUDITORIA DO PDV (D64) — verificação contra o banco de STAGING.
 *
 * Exercita a regra REAL da venda (`registrarVenda`, `cancelarVenda`, caixa,
 * PIX, fiscal) e confere o efeito em estoque, financeiro, caixa, relatórios,
 * medição da cobrança e nota — inclusive sob concorrência.
 *
 *   npx tsx --conditions=react-server --env-file=.env.staging.local scripts/verificar-pdv.mts
 *
 * Aborta se o banco for o do `.env` (produção). Apaga as empresas ZZPDV no fim.
 */
import { readFileSync } from "node:fs";

const host = (u: string) => (u.match(/@([^/:?]+)/) ?? [])[1] ?? "";
const alvo = host(process.env.DATABASE_URL ?? "");
let prod = "";
try {
  prod = host(readFileSync(".env", "utf8").match(/^DATABASE_URL=.*$/m)?.[0] ?? "");
} catch {
  /* sem .env */
}
if (!alvo || alvo === prod) {
  console.log(`ABORTADO: banco alvo (${alvo || "nenhum"}) é o do .env — produção.`);
  process.exit(1);
}

const { prismaAdmin: db, orgTx } = await import("../lib/db.ts");
const { comEscopo } = await import("../lib/db-rls.ts");
const venda = await import("../lib/endurance/sale-service.ts");
const caixa = await import("../lib/endurance/cash.ts");
const { applyStockMovement } = await import("../lib/endurance/stock-ledger.ts");
const { getSalesSummary } = await import("../lib/endurance/sales-analytics.ts");
const { getCashflow } = await import("../lib/endurance/cashflow.ts");
const { vendasElegiveis } = await import("../lib/endurance/usage-metering.ts");
const pix = await import("../lib/endurance/pix-service.ts");
const em = await import("../lib/endurance/fiscal-emission.ts");

let total = 0;
const falhas: string[] = [];
const check = (ok: boolean, d: string, x = "") => {
  total++;
  console.log(`  ${ok ? "OK   " : "FALHA"} ${d}${x ? " :: " + x : ""}`);
  if (!ok) falhas.push(d);
};
const secao = (t: string) => console.log(`\n${t}`);

const marca = Date.now();
const orgs: string[] = [];
let n = 0;
const tok = () => `zzpdv-${marca}-${++n}-${Math.random().toString(36).slice(2, 8)}`;

async function empresa(nome: string) {
  const org = await db.organization.create({
    data: { slug: `zzpdv-${nome}-${marca}`, name: `ZZPDV ${nome}`, niche: "mercado_varejo", nicheLabel: "x" },
  });
  orgs.push(org.id);
  const mk = (n2: string, role: string) =>
    db.user.create({
      data: {
        organizationId: org.id,
        email: `zzpdv-${nome}-${n2}-${marca}@e2e.endurance.test`,
        passwordHash: "x",
        name: `${n2} ${nome}`,
        role,
      },
    });
  const dono = await mk("Dono", "OWNER");
  const op1 = await mk("Caixa1", "MEMBER");
  const op2 = await mk("Caixa2", "MEMBER");
  return { org: org.id, dono, op1, op2 };
}

async function produto(org: string, nome: string, preco: string, estoque: number, actor: { id: string; name: string }) {
  const p = await db.product.create({
    data: { organizationId: org, name: nome, price: preco, cost: "1.00", stock: 0, ncm: "22021000" },
  });
  await orgTx(org, (tx) =>
    applyStockMovement(tx, {
      organizationId: org,
      productId: p.id,
      delta: estoque,
      reason: "saldo_inicial",
      actor,
    }),
  );
  return p.id;
}

const saldo = async (productId: string) =>
  (await db.productStock.aggregate({ where: { productId }, _sum: { qty: true } }))._sum.qty ?? 0;
const ator = (u: { id: string; name: string }, org: string) => ({ org, sub: u.id, name: u.name });
const esperadoDoCaixa = async (org: string, userId: string) =>
  (await caixa.getCaixaOverview(org, userId, "MEMBER")).open?.breakdown.expected ?? null;

try {
  console.log(`Banco: ${alvo}`);
  const A = await empresa("a");
  const B = await empresa("b");
  const agua = await produto(A.org, "Água 500ml", "3.50", 20, A.dono);
  const cafe = await produto(A.org, "Café 500g", "18.90", 3, A.dono);
  const pao = await produto(A.org, "Pão de queijo", "0.29", 100, A.dono);
  const dinheiro = (v: number) => [{ method: "dinheiro", amount: v }];

  await comEscopo(A.org, async () => {
    // --------------------------------------------------------------------
    secao("1. Caixa fechado");
    const r1 = await venda.registrarVenda(ator(A.op1, A.org), {
      token: tok(), items: [{ productId: agua, qty: 1 }], payments: dinheiro(3.5),
    });
    check(!r1.ok && r1.code === "CAIXA_FECHADO", "venda sem caixa aberto é recusada", r1.ok ? "aceitou" : r1.error);
    check((await db.sale.count({ where: { organizationId: A.org } })) === 0, "nenhuma venda gravada");

    secao("2. Abrir caixa — dois cliques ao mesmo tempo");
    const ab = await Promise.all([caixa.openCash(A.org, A.op1.id, 100), caixa.openCash(A.org, A.op1.id, 100)]);
    check(ab.filter((r) => r.ok).length === 1, "exatamente um caixa aberto", JSON.stringify(ab));
    check(
      (await db.cashSession.count({ where: { organizationId: A.org, userId: A.op1.id, status: "aberto" } })) === 1,
      "um registro de caixa aberto no banco",
    );

    // --------------------------------------------------------------------
    secao("3. Venda em dinheiro com troco");
    const r3 = await venda.registrarVenda(ator(A.op1, A.org), {
      token: tok(),
      items: [{ productId: agua, qty: 2 }, { productId: cafe, qty: 1 }, { productId: pao, qty: 3 }],
      payments: dinheiro(50),
    });
    // 2×3,50 + 18,90 + 3×0,29 = 7,00 + 18,90 + 0,87 = 26,77
    check(r3.ok && r3.total === 26.77, "total calculado com o preço do cadastro", r3.ok ? String(r3.total) : r3.error);
    check(r3.ok && r3.change === 23.23, "troco 23,23", r3.ok ? String(r3.change) : "");
    const v3 = r3.ok ? r3.saleId : "";
    check((await saldo(agua)) === 18 && (await saldo(cafe)) === 2 && (await saldo(pao)) === 97, "estoque baixado item a item");
    const mov3 = await db.stockMovement.count({ where: { refId: v3, reason: "venda" } });
    check(mov3 === 3, "três movimentações 'venda' no razão", String(mov3));
    const rec3 = await db.financialEntry.findMany({ where: { saleId: v3 } });
    check(rec3.length === 1 && Number(rec3[0].amount) === 26.77 && rec3[0].status === "pago", "recebível em dinheiro = total, já recebido");
    check((await esperadoDoCaixa(A.org, A.op1.id)) === 126.77, "caixa espera 100 + 26,77", String(await esperadoDoCaixa(A.org, A.op1.id)));

    secao("4. Arredondamento — 1 centavo a menos");
    const r4 = await venda.registrarVenda(ator(A.op1, A.org), {
      token: tok(), items: [{ productId: agua, qty: 1 }], payments: dinheiro(3.49),
    });
    check(!r4.ok, "R$ 3,49 não paga venda de R$ 3,50", r4.ok ? "ACEITOU" : r4.error);
    const r4b = await venda.registrarVenda(ator(A.op1, A.org), {
      token: tok(), items: [{ productId: agua, qty: 1 }], payments: [{ method: "credito", amount: 3.51 }],
    });
    check(!r4b.ok, "cartão 1 centavo acima é recusado", r4b.ok ? "ACEITOU" : r4b.error);

    secao("5. Desconto: limites no servidor");
    const r5 = await venda.registrarVenda(ator(A.op1, A.org), {
      token: tok(), items: [{ productId: agua, qty: 1 }], discount: 999, payments: [],
    });
    check(r5.ok && r5.total === 0, "desconto maior que o subtotal é limitado ao subtotal (total 0)", r5.ok ? String(r5.total) : r5.error);
    const r5b = await venda.registrarVenda(ator(A.op1, A.org), {
      token: tok(), items: [{ productId: agua, qty: 1 }], discount: -50, payments: dinheiro(3.5),
    });
    check(r5b.ok && r5b.total === 3.5, "desconto negativo vira zero (não vira acréscimo)", r5b.ok ? String(r5b.total) : r5b.error);

    secao("6. Pagamento dividido (débito + dinheiro com troco)");
    const r6 = await venda.registrarVenda(ator(A.op1, A.org), {
      token: tok(), items: [{ productId: cafe, qty: 1 }],
      payments: [{ method: "debito", amount: 10 }, { method: "dinheiro", amount: 10 }],
    });
    check(r6.ok && r6.change === 1.1, "troco 1,10 sai do dinheiro", r6.ok ? String(r6.change) : r6.error);
    const rec6 = r6.ok ? await db.financialEntry.findMany({ where: { saleId: r6.saleId }, orderBy: { method: "asc" } }) : [];
    const soma6 = rec6.reduce((a, e) => a + Math.round(Number(e.amount) * 100), 0);
    check(soma6 === 1890, "recebíveis somam exatamente o total (18,90)", String(soma6));
    check(rec6.find((e) => e.method === "debito")?.status === "pendente", "débito fica a receber (D+1)");

    // --------------------------------------------------------------------
    secao("7. Duplo clique — 5 envios do MESMO token ao mesmo tempo");
    const t7 = tok();
    const antes7 = await saldo(agua);
    const r7 = await Promise.all(
      Array.from({ length: 5 }, () =>
        venda.registrarVenda(ator(A.op1, A.org), { token: t7, items: [{ productId: agua, qty: 2 }], payments: dinheiro(7) }),
      ),
    );
    check(r7.every((r) => r.ok), "todas as respostas são sucesso (a mesma venda)", JSON.stringify(r7.map((r) => r.ok)));
    check(new Set(r7.map((r) => (r.ok ? r.saleId : ""))).size === 1, "um único id de venda");
    check((await db.sale.count({ where: { token: t7 } })) === 1, "uma venda gravada");
    check((await saldo(agua)) === antes7 - 2, "estoque baixado UMA vez", `${antes7} → ${await saldo(agua)}`);

    secao("8. Dois terminais vendendo o último estoque ao mesmo tempo");
    await caixa.openCash(A.org, A.op2.id, 50);
    const antes8 = await saldo(cafe); // 1
    const r8 = await Promise.all([
      venda.registrarVenda(ator(A.op1, A.org), { token: tok(), items: [{ productId: cafe, qty: 1 }], payments: dinheiro(18.9) }),
      venda.registrarVenda(ator(A.op2, A.org), { token: tok(), items: [{ productId: cafe, qty: 1 }], payments: dinheiro(18.9) }),
    ]);
    check(antes8 === 1, "pré-condição: 1 unidade", String(antes8));
    check(r8.filter((r) => r.ok).length === 1, "só um terminal vende", JSON.stringify(r8.map((r) => (r.ok ? "ok" : r.error))));
    check((await saldo(cafe)) === 0, "estoque zera, nunca negativo", String(await saldo(cafe)));

    secao("9. Venda sem estoque");
    const r9 = await venda.registrarVenda(ator(A.op1, A.org), { token: tok(), items: [{ productId: cafe, qty: 1 }], payments: dinheiro(18.9) });
    check(!r9.ok && /Estoque insuficiente/.test(r9.error), "recusada com mensagem clara", r9.ok ? "aceitou" : r9.error);
    const r9b = await venda.registrarVenda(ator(A.op1, A.org), {
      token: tok(), items: [{ productId: agua, qty: 9 }, { productId: agua, qty: 9 }], payments: dinheiro(63),
    });
    check(!r9b.ok, "mesmo produto em duas linhas soma antes de conferir o saldo", r9b.ok ? "aceitou" : r9b.error);

    // --------------------------------------------------------------------
    secao("10. PIX (simulado): pago confirma; cobrança não fecha duas vendas");
    const t10 = tok();
    const ch = await pix.createPixCharge(A.org, { token: t10, amount: 7, customerId: null });
    check(ch.ok, "cobrança criada", ch.ok ? ch.charge.status : ch.error);
    if (ch.ok) {
      const semPagar = await venda.registrarVenda(ator(A.op1, A.org), {
        token: t10, items: [{ productId: agua, qty: 2 }], payments: [{ method: "pix", amount: 7 }], pixChargeId: ch.charge.id,
      });
      check(!semPagar.ok, "PIX pendente não finaliza a venda", semPagar.ok ? "finalizou" : semPagar.error);
      await pix.confirmSimulatedPix(A.org, ch.charge.id);
      const pago = await venda.registrarVenda(ator(A.op1, A.org), {
        token: t10, items: [{ productId: agua, qty: 2 }], payments: [{ method: "pix", amount: 7 }], pixChargeId: ch.charge.id,
      });
      check(pago.ok, "PIX confirmado finaliza", pago.ok ? "" : pago.error);
      const reuso = await venda.registrarVenda(ator(A.op1, A.org), {
        token: tok(), items: [{ productId: agua, qty: 2 }], payments: [{ method: "pix", amount: 7 }], pixChargeId: ch.charge.id,
      });
      check(!reuso.ok, "a mesma cobrança não paga outra venda", reuso.ok ? "PAGOU DUAS" : reuso.error);
      const recPix = pago.ok ? await db.financialEntry.findFirst({ where: { saleId: pago.saleId, method: "pix" } }) : null;
      check(Boolean(recPix?.reconciledAt), "recebível PIX já conciliado");
    }

    // --------------------------------------------------------------------
    secao("11. Cancelamento de venda concluída (dinheiro, caixa aberto)");
    const antesCanc = { agua: await saldo(agua), cafe: await saldo(cafe), pao: await saldo(pao) };
    const caixaAntes = await esperadoDoCaixa(A.org, A.op1.id);
    const resumoAntes = await getSalesSummary(A.org, 1);
    const curto = await venda.cancelarVenda(ator(A.dono, A.org), v3, "erro");
    check(!curto.ok, "motivo curto é recusado");
    const canc = await Promise.all([
      venda.cancelarVenda(ator(A.dono, A.org), v3, "Cliente desistiu da compra no balcão"),
      venda.cancelarVenda(ator(A.dono, A.org), v3, "Cliente desistiu da compra no balcão"),
    ]);
    check(canc.every((c) => c.ok), "dois cliques: ambos respondem ok");
    check(canc.filter((c) => c.ok && !c.jaCancelada).length === 1, "só um cancelamento efetivo");
    check(
      (await saldo(agua)) === antesCanc.agua + 2 && (await saldo(cafe)) === antesCanc.cafe + 1 && (await saldo(pao)) === antesCanc.pao + 3,
      "estoque devolvido UMA vez",
    );
    check((await db.stockMovement.count({ where: { refId: v3, reason: "cancelamento_venda" } })) === 3, "razão registra 'cancelamento_venda'");
    check((await db.financialEntry.findFirst({ where: { saleId: v3 } }))?.status === "cancelado", "recebível cancelado");
    const caixaDepois = await esperadoDoCaixa(A.org, A.op1.id);
    check(
      caixaAntes !== null && caixaDepois !== null && Math.round((caixaAntes - caixaDepois) * 100) === 2677,
      "caixa deixa de esperar os 26,77 devolvidos",
      `${caixaAntes} → ${caixaDepois}`,
    );
    const resumoDepois = await getSalesSummary(A.org, 1);
    check(
      Math.round((resumoAntes.hojeFaturamento - resumoDepois.hojeFaturamento) * 100) === 2677 &&
        resumoAntes.hojeVendas - resumoDepois.hojeVendas === 1,
      "painel/relatório tira a venda cancelada",
      `${resumoAntes.hojeFaturamento} → ${resumoDepois.hojeFaturamento}`,
    );
    const top = resumoDepois.topProdutos.find((t) => t.name === "Pão de queijo");
    check(!top, "ranking de produtos ignora itens da venda cancelada", JSON.stringify(top));
    const cf = await getCashflow(A.org, 1);
    check(cf.dre.receita === resumoDepois.faturamento, "DRE bate com o painel", `${cf.dre.receita} × ${resumoDepois.faturamento}`);
    const ini = new Date(Date.now() - 864e5);
    const fim = new Date(Date.now() + 864e5);
    const med = await vendasElegiveis(A.org, ini, fim);
    const brutoTodas = (await db.sale.aggregate({ where: { organizationId: A.org, canceledAt: undefined }, _sum: { total: true } }))._sum.total;
    check(med.brutoCents === Math.round(Number(brutoTodas) * 100), "medição da cobrança: bruto inclui a venda (aconteceu)");
    check(med.liquidoCents === med.brutoCents - 2677, "medição: líquido desconta a cancelada", `${med.brutoCents} - ${med.canceladoCents}`);
    const lista = await venda.listarVendasDoDia(A.org, {});
    check(lista.rows.some((r) => r.id === v3 && r.cancelada), "histórico mostra a venda como cancelada");
    check(lista.resumo.canceladas === 1, "resumo do histórico conta 1 cancelada");

    secao("12. Cancelar venda de caixa JÁ FECHADO");
    const r12 = await venda.registrarVenda(ator(A.op2, A.org), { token: tok(), items: [{ productId: agua, qty: 1 }], payments: dinheiro(3.5) });
    const fechou = await caixa.closeCash(A.org, A.op2.id, 53.5, "");
    const fechou2 = await caixa.closeCash(A.org, A.op2.id, 53.5, "");
    check(fechou.ok && !fechou2.ok, "fechar duas vezes: a segunda é recusada");
    const fechado = await db.cashSession.findFirst({ where: { userId: A.op2.id, status: "fechado" } });
    const semCaixa = r12.ok ? await venda.cancelarVenda(ator(A.op2, A.org), r12.saleId, "Produto com defeito na embalagem") : null;
    check(Boolean(semCaixa && !semCaixa.ok), "sem caixa aberto para devolver o dinheiro: recusa", semCaixa && !semCaixa.ok ? semCaixa.error : "");
    const comCaixa = r12.ok ? await venda.cancelarVenda(ator(A.op1, A.org), r12.saleId, "Produto com defeito na embalagem") : null;
    check(Boolean(comCaixa?.ok), "com caixa aberto de quem cancela: cancela");
    const sangria = await db.cashMovement.findFirst({ where: { reason: { contains: "cancelada" }, type: "sangria" } });
    check(Number(sangria?.amount) === 3.5, "devolução registrada como sangria no caixa aberto", String(sangria?.amount));
    const fechadoDepois = await db.cashSession.findUnique({ where: { id: fechado!.id } });
    check(String(fechadoDepois?.expectedAmount) === String(fechado?.expectedAmount), "fechamento gravado não muda");

    secao("13. Cancelar venda com NFC-e autorizada (simulada)");
    await db.fiscalConfig.create({
      data: {
        organizationId: A.org, cnpj: "11222333000181", razaoSocial: "ZZPDV LTDA", ie: "123456789", crt: "1",
        uf: "SP", cMun: "3509502", municipio: "Campinas", cep: "13010000", logradouro: "Rua X", numeroEnd: "1",
        bairro: "Centro", cscId: "000001", csc: "CSC-ZZPDV", defaultNcm: "22021000", ambiente: "2",
      },
    });
    const r13 = await venda.registrarVenda(ator(A.op1, A.org), { token: tok(), items: [{ productId: agua, qty: 1 }], payments: dinheiro(3.5) });
    if (r13.ok) {
      const e13 = await em.processarEmissao(A.org, r13.saleId, { origem: "manual" });
      check(e13.ok && e13.view.status === "autorizada", "nota autorizada");
      const c13 = await venda.cancelarVenda(ator(A.dono, A.org), r13.saleId, "Venda registrada em duplicidade");
      check(c13.ok && c13.avisos.some((a) => /cancelada na SEFAZ/.test(a)), "nota cancelada junto", c13.ok ? c13.avisos.join(" | ") : c13.error);
      const d13 = await db.fiscalDocument.findUnique({ where: { saleId: r13.saleId } });
      check(d13?.status === "cancelada", "documento fiscal cancelado");
      const e13b = await em.processarEmissao(A.org, r13.saleId, { origem: "manual" });
      check(!e13b.ok, "venda cancelada não pode ser reemitida", e13b.ok ? "EMITIU" : e13b.error);
      const med2 = await vendasElegiveis(A.org, ini, fim);
      check(med2.canceladoCents === 2677 + 350 + 350, "medição: nota cancelada + vendas sem nota, sem desconto em dobro", String(med2.canceladoCents));
    }

    // --------------------------------------------------------------------
    secao("15. Desempenho (servidor → banco de staging)");
    const tempos: number[] = [];
    for (let i = 0; i < 10; i++) {
      const t0 = performance.now();
      await venda.registrarVenda(ator(A.op1, A.org), { token: tok(), items: [{ productId: pao, qty: 1 }], payments: dinheiro(0.29) });
      tempos.push(performance.now() - t0);
    }
    tempos.sort((a, b) => a - b);
    const med50 = tempos[5];
    console.log(`     finalizar venda: mediana ${med50.toFixed(0)} ms · min ${tempos[0].toFixed(0)} · max ${tempos[9].toFixed(0)} (máquina local → Neon sa-east-1)`);
    check(med50 < 3000, "finalizar venda abaixo de 3 s (mediana)", `${med50.toFixed(0)} ms`);
  });

  // ----------------------------------------------------------------------
  secao("14. Isolamento entre empresas");
  await comEscopo(B.org, async () => {
    await caixa.openCash(B.org, B.op1.id, 10);
    const vendaA = await db.sale.findFirst({ where: { organizationId: A.org } });
    const c = await venda.cancelarVenda(ator(B.dono, B.org), vendaA!.id, "Tentativa de cancelar venda alheia");
    check(!c.ok, "empresa B não cancela venda da A", c.ok ? "CANCELOU" : c.error);
    const r = await venda.registrarVenda(ator(B.op1, B.org), { token: vendaA!.token, items: [{ productId: agua, qty: 1 }], payments: dinheiro(3.5) });
    // Com DB_RLS=on o banco nem mostra a venda alheia: a recusa vem do produto.
    check(!r.ok && (process.env.DB_RLS === "on" || /Token/.test(r.error)), "token de venda da A não devolve a venda da A", r.ok ? `devolveu ${r.saleId}` : r.error);
    const r2 = await venda.registrarVenda(ator(B.op1, B.org), { token: tok(), items: [{ productId: agua, qty: 1 }], payments: dinheiro(3.5) });
    check(!r2.ok && /não encontrado/.test(r2.error), "produto da A não é vendável na B", r2.ok ? "VENDEU" : r2.error);
    const listaB = await venda.listarVendasDoDia(B.org, {});
    check(listaB.rows.every((x) => x.id !== vendaA!.id), "histórico da B não mostra vendas da A");
  });
} catch (e) {
  falhas.push("exceção: " + (e as Error).message);
  console.log((e as Error).stack);
} finally {
  for (const id of orgs) await db.organization.delete({ where: { id } }).catch((e) => console.log("limpeza:", String(e).slice(0, 120)));
  console.log(`\n${total} verificações · ${total - falhas.length} ok · ${falhas.length} falha(s)`);
  await db.$disconnect();
  process.exit(falhas.length ? 1 : 0);
}
