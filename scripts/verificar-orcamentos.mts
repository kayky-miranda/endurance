/**
 * ORÇAMENTOS E PEDIDOS DE VENDA (D71) — verificação contra o STAGING.
 *
 *   npx tsx --conditions=react-server --env-file=.env.staging.local scripts/verificar-orcamentos.mts [pasta-dos-pdfs]
 *
 * Vale com DB_RLS ligado ou não. Aborta no banco do `.env` (produção). Apaga as
 * empresas ZZORC no fim.
 */
import { readFileSync, writeFileSync } from "node:fs";

const host = (u: string) => ((u.match(/@([^/:?]+)/) ?? [])[1] ?? "").replace("-pooler.", ".");
const prod = host(readFileSync(".env", "utf8").match(/^DATABASE_URL=.*$/m)?.[0] ?? "");
if (!process.env.DATABASE_URL || host(process.env.DATABASE_URL) === prod) {
  console.log("ABORTADO: banco alvo ausente ou é o do .env — produção.");
  process.exit(1);
}
const { prismaAdmin: db, orgTx } = await import("../lib/db.ts");
const { comEscopo } = await import("../lib/db-rls.ts");
const orc = await import("../lib/endurance/sales-quotes.ts");
const ped = await import("../lib/endurance/sales-orders.ts");
const { gerarPdfOrcamento } = await import("../lib/endurance/quote-pdf.ts");
const { diaBrasilia } = await import("../lib/endurance/quote-rules.ts");
const { applyStockMovement } = await import("../lib/endurance/stock-ledger.ts");
const { processarEmissao } = await import("../lib/endurance/fiscal-emission.ts");
const { cancelarVenda } = await import("../lib/endurance/sale-service.ts");
const caixa = await import("../lib/endurance/cash.ts");

let total = 0;
const falhas: string[] = [];
const check = (ok: boolean, d: string, x: unknown = "") => {
  total++;
  console.log(`  ${ok ? "OK   " : "FALHA"} ${d}${x !== "" ? " :: " + (typeof x === "string" ? x : JSON.stringify(x)) : ""}`);
  if (!ok) falhas.push(d);
};
const secao = (t: string) => console.log(`\n${t}`);
const marca = Date.now();
const orgs: string[] = [];
const emDias = (n: number) => diaBrasilia(new Date(Date.now() + n * 864e5));

async function empresa(nome: string) {
  const o = await db.organization.create({ data: { slug: `zzorc-${nome}-${marca}`, name: `ZZORC ${nome}`, niche: "mercado_varejo", nicheLabel: "x" } });
  orgs.push(o.id);
  const u = (p: string, role: string) =>
    db.user.create({ data: { organizationId: o.id, email: `zzorc-${nome}-${p}-${marca}@e2e.endurance.test`, passwordHash: "x", name: p, role } });
  const [dono, v1, v2] = await Promise.all([u("Dono", "OWNER"), u("Vera", "MEMBER"), u("Vitor", "MEMBER")]);
  const cliente = await db.customer.create({ data: { organizationId: o.id, name: "Construções Ávila & Irmãos Ltda", document: "11.222.333/0001-81", phone: "19 99999-0000", email: "compras@avila.test" } });
  return { org: o.id, dono, v1, v2, cliente };
}

try {
  const A = await empresa("A");
  const B = await empresa("B");
  const ator = (u: { id: string; name: string }, org: string, veTudo: boolean) => ({ org, sub: u.id, name: u.name, veTudo });
  const dono = ator(A.dono, A.org, true);
  const vera = ator(A.v1, A.org, false);
  const vitor = ator(A.v2, A.org, false);
  const donoB = ator(B.dono, B.org, true);
  const pb = await db.product.create({ data: { organizationId: B.org, name: "Da B", price: "1" } });

  await comEscopo(A.org, async () => {
    const cabo = await db.product.create({ data: { organizationId: A.org, name: "Cabo flexível 2,5 mm² – rolo 100 m", sku: "CB-25", price: "200", cost: "120", stock: 0 } });
    const disj = await db.product.create({ data: { organizationId: A.org, name: "Disjuntor 20A", sku: "DJ-20", price: "18.5", cost: "9", stock: 0 } });
    for (const [id, q] of [[cabo.id, 10], [disj.id, 50]] as const)
      await orgTx(A.org, (tx) => applyStockMovement(tx, { organizationId: A.org, productId: id, delta: q, reason: "ajuste_entrada", actor: { id: A.dono.id, name: "Dono" } }));
    const base = {
      customerId: A.cliente.id,
      validUntil: emDias(10),
      discountType: "percentual",
      discountInput: 10,
      paymentTerm: "30/60 dias",
      deliveryTerm: "5 dias úteis",
      note: "Preços válidos para retirada no balcão.\nFrete por conta do cliente.",
      itens: [
        { productId: cabo.id, name: "NOME FALSO", quantity: 3, unitPrice: 189.9, discount: 9.7 },
        { productId: disj.id, name: "", quantity: 7, unitPrice: 17.33 },
      ],
    };

    secao("1. Criação e contas");
    const c1 = await orc.criarOrcamento(vera, base);
    const id1 = c1.ok ? c1.id : "";
    const d1 = (await orc.detalheOrcamento(vera, id1))!;
    // 3×189,90=569,70 −9,70=560,00; 7×17,33=121,31 → 681,31; −10% = 68,13 → 613,18
    check(c1.ok && c1.number === "ORC-00001", "numeração automática", c1);
    check(d1.subtotal === 691.01 && d1.descontoItens === 9.7 && d1.desconto === 68.13 && d1.total === 613.18, "subtotal, descontos e total", [d1.subtotal, d1.descontoItens, d1.desconto, d1.total]);
    check(d1.itens[0].name.startsWith("Cabo flexível") && d1.itens[0].code === "CB-25", "nome e código saem do cadastro, não da tela");
    check(d1.cliente.doc === A.cliente.document && d1.vendedor === "Vera", "cliente e responsável gravados");
    const nums = await Promise.all([1, 2, 3, 4].map(() => orc.criarOrcamento(dono, base)));
    check(new Set(nums.map((x) => (x.ok ? x.number : ""))).size === 4 && nums.every((x) => x.ok), "4 ao mesmo tempo: 4 números diferentes", nums.map((x) => (x.ok ? x.number : x.error)));

    secao("2. Entradas inválidas recusadas no servidor");
    const ruim = async (d: string, x: object) => {
      const r = await orc.criarOrcamento(vera, { ...base, ...x } as never);
      check(!r.ok, d, r.ok ? "ACEITOU" : r.error);
    };
    await ruim("sem cliente", { customerId: "" });
    await ruim("cliente de outra empresa", { customerId: B.cliente.id });
    await ruim("produto de outra empresa", { itens: [{ productId: pb.id, name: "x", quantity: 1, unitPrice: 1 }] });
    await ruim("sem itens", { itens: [] });
    await ruim("quantidade fracionada", { itens: [{ productId: cabo.id, name: "", quantity: 1.5, unitPrice: 1 }] });
    await ruim("valor negativo", { itens: [{ productId: cabo.id, name: "", quantity: 1, unitPrice: -1 }] });
    await ruim("desconto do item maior que o item", { itens: [{ productId: cabo.id, name: "", quantity: 1, unitPrice: 5, discount: 6 }] });
    await ruim("desconto de 101%", { discountInput: 101 });
    await ruim("desconto geral maior que o total", { discountType: "valor", discountInput: 9999 });
    await ruim("desconto de 100% (total zero)", { discountInput: 100 });
    await ruim("validade no passado", { validUntil: emDias(-1) });
    await ruim("serviço sem descrição", { itens: [{ productId: null, name: " ", quantity: 1, unitPrice: 5 }] });

    secao("3. Editar, visibilidade e duplicar");
    const e1 = await orc.editarOrcamento(vera, id1, { ...base, discountInput: 0, itens: [base.itens[0]] });
    check(e1.ok && (await orc.detalheOrcamento(vera, id1))!.total === 560, "editar remove item e recalcula");
    check((await orc.detalheOrcamento(vitor, id1)) === null, "vendedor não abre orçamento do colega");
    check(!(await orc.editarOrcamento(vitor, id1, base)).ok, "vendedor não edita o do colega");
    check((await orc.listarOrcamentos(vera)).meta.total === 1 && (await orc.listarOrcamentos(dono)).meta.total === 5, "lista: vendedor vê o seu, dono vê todos");
    await orc.editarOrcamento(vera, id1, base);
    const dup = await orc.duplicarOrcamento(vera, id1);
    const dd = dup.ok ? (await orc.detalheOrcamento(vera, dup.id))! : null;
    check(dd?.status === "rascunho" && dd.total === 613.18 && dd.number !== d1.number, "duplicar: rascunho novo, mesmos valores", dd?.number);

    secao("4. Situações");
    const st = async (id: string) => (await orc.detalheOrcamento(dono, id))!.status;
    check(!(await orc.mudarSituacao(vera, id1, "aprovar")).ok, "rascunho não pode ser aprovado direto");
    check(!(await orc.converterEmPedido(vera, id1)).ok, "rascunho não vira pedido");
    const env = await Promise.all([1, 2].map(() => orc.mudarSituacao(vera, id1, "enviar")));
    check(env.filter((x) => x.ok).length === 1, "dois cliques em enviar: uma mudança só");
    const tok = (await orc.detalheOrcamento(vera, id1))!.shareToken ?? "";
    check(/^[\w-]{32}$/.test(tok), "enviar cria o link com token longo");
    check(!(await orc.editarOrcamento(vera, id1, base)).ok, "enviado não é editável");
    check((await orc.mudarSituacao(vera, id1, "aguardar")).ok && (await st(id1)) === "aguardando", "aguardando aprovação");
    await db.salesQuote.update({ where: { id: id1 }, data: { validUntil: new Date(Date.now() - 2 * 864e5) } });
    check((await st(id1)) === "expirado" && !(await orc.mudarSituacao(vera, id1, "aprovar")).ok, "vencido aparece expirado e não pode ser aprovado");
    const l = await orc.listarOrcamentos(dono, { status: "expirado" });
    check(l.meta.total === 1 && l.porStatus.expirado === 1 && l.porStatus.aguardando === 0, "filtro e contador de expirado");
    check((await orc.mudarSituacao(vera, id1, "reabrir")).ok && (await orc.detalheOrcamento(vera, id1))!.shareToken === null, "reabrir volta a rascunho e derruba o link");
    check(!(await orc.mudarSituacao(vera, id1, "enviar")).ok, "não envia com validade vencida");
    await orc.editarOrcamento(vera, id1, base);
    await orc.mudarSituacao(vera, id1, "enviar");
    check((await orc.mudarSituacao(vera, id1, "aprovar")).ok, "aprovar");
    check(!(await orc.mudarSituacao(vera, id1, "constructor" as never)).ok, "ação inventada é recusada");
    const rec = dup.ok ? dup.id : "";
    await orc.mudarSituacao(vera, rec, "enviar");
    check((await orc.mudarSituacao(vera, rec, "recusar", "Achou caro")).ok && (await orc.detalheOrcamento(vera, rec))!.motivoRecusa === "Achou caro", "recusar guarda o motivo");
    const canc = nums[0].ok ? nums[0].id : "";
    check(!(await orc.mudarSituacao(dono, canc, "cancelar", "")).ok && (await orc.mudarSituacao(dono, canc, "cancelar", "Cliente desistiu")).ok, "cancelar exige motivo");
    check((await orc.detalheOrcamento(vera, id1))!.historico.length >= 8, "histórico registra cada passo");

    secao("5. Converter em pedido de venda");
    const conv = await Promise.all([1, 2, 3].map(() => orc.converterEmPedido(vera, id1)));
    const oid = conv[0].ok ? conv[0].orderId : "";
    check(conv.every((x) => x.ok) && new Set(conv.map((x) => (x.ok ? x.orderId : ""))).size === 1, "três cliques: um pedido só", conv.map((x) => (x.ok ? x.number : x.error)));
    const p1 = (await ped.detalhePedidoVenda(vera, oid))!;
    check(p1.total === 613.18 && p1.itens.length === 2 && p1.orcamento?.number === d1.number && p1.desconto === 77.83, "valores, itens e vínculo com o orçamento", [p1.total, p1.desconto]);
    check((await st(id1)) === "convertido", "orçamento fica convertido");
    check(p1.parcelas.length === 2 && p1.parcelas[0].valor + p1.parcelas[1].valor === 613.18, "parcelas sugeridas por 30/60 dias", p1.parcelas);
    check((await ped.detalhePedidoVenda(vitor, oid)) === null, "vendedor não abre pedido do colega");

    secao("6. Faturar");
    const saldo = async (id: string) => (await db.product.findUnique({ where: { id } }))!.stock;
    const fat = (x: object) => ped.faturarPedido(vera, oid, { agora: null, parcelas: p1.parcelas, ...x } as never);
    const semCaixa = await fat({});
    check(!semCaixa.ok && semCaixa.code === "CAIXA_FECHADO" && (await saldo(cabo.id)) === 10, "sem caixa aberto: recusa e não mexe no estoque", semCaixa.ok ? "" : semCaixa.error);
    await caixa.openCash(A.org, A.v1.id, 50);
    const soma = await fat({ parcelas: [p1.parcelas[0]] });
    check(!soma.ok, "pagamento que não fecha o total é recusado", soma.ok ? "" : soma.error);
    check(!(await fat({ agora: { method: "pix", amount: 613.18 }, parcelas: [] })).ok, "forma de pagamento fora da lista é recusada");
    check(!(await fat({ parcelas: [{ venc: emDias(-1), valor: 613.18 }] })).ok, "vencimento no passado é recusado");
    const meio = { agora: { method: "dinheiro", amount: 113.18 }, parcelas: [{ venc: emDias(30), valor: 250 }, { venc: emDias(60), valor: 250 }] };
    const fs2 = await Promise.all([fat(meio), fat(meio)]);
    const saleId = fs2[0].ok ? fs2[0].saleId : "";
    check(fs2.every((x) => x.ok) && fs2[1].ok && fs2[1].saleId === saleId, "dois cliques: uma venda só", fs2);
    check((await saldo(cabo.id)) === 7 && (await saldo(disj.id)) === 43, "estoque baixa uma vez", [await saldo(cabo.id), await saldo(disj.id)]);
    const v = (await db.sale.findUnique({ where: { id: saleId }, include: { items: true, payments: true } }))!;
    check(Number(v.total) === 613.18 && v.items.some((i) => Number(i.unitPrice) === 189.9), "venda sai pelo preço NEGOCIADO (cadastro: 200,00)", String(v.total));
    const tits = await db.financialEntry.findMany({ where: { saleId }, orderBy: { dueDate: "asc" } });
    check(tits.length === 3 && tits.filter((t) => t.status === "pendente").reduce((s, t) => s + Number(t.amount), 0) === 500 && tits.reduce((s, t) => s + Math.round(Number(t.amount) * 100), 0) === 61318, "financeiro: 113,18 recebido e 2 × 250,00 a receber", tits.map((t) => `${t.status} ${t.amount}`));
    const cx = await caixa.getCaixaOverview(A.org, A.v1.id, "OWNER");
    check(JSON.stringify(cx).includes("163.18"), "caixa espera 50 + 113,18 (o prazo não entra na gaveta)");
    check(!(await ped.cancelarPedidoVenda(vera, oid, "Teste de motivo")).ok, "pedido faturado não é cancelado direto");

    secao("7. Cancelar a venda reabre o pedido");
    const cv = await cancelarVenda({ org: A.org, sub: A.v1.id, name: "Vera" }, saleId, "Cliente devolveu tudo");
    const p2 = (await ped.detalhePedidoVenda(vera, oid))!;
    check(cv.ok && p2.status === "aberto" && p2.saleId === null && (await saldo(cabo.id)) === 10, "pedido volta a aberto e o estoque volta", cv.ok ? cv.avisos : cv.error);
    const f3 = await fat({});
    check(f3.ok && f3.saleId !== saleId && (await saldo(cabo.id)) === 7, "pode faturar de novo, com venda nova");

    secao("8. Estoque insuficiente e serviço");
    const muito = await orc.criarOrcamento(vera, { ...base, discountInput: 0, itens: [{ productId: cabo.id, name: "", quantity: 500, unitPrice: 1 }] });
    const ateP = async (r: { ok: boolean; id?: string }) => {
      await orc.mudarSituacao(vera, r.id!, "enviar");
      await orc.mudarSituacao(vera, r.id!, "aprovar");
      const c = await orc.converterEmPedido(vera, r.id!);
      return c.ok ? c.orderId : "";
    };
    const pM = await ateP(muito as never);
    const fM = await ped.faturarPedido(vera, pM, { agora: { method: "debito", amount: 500 }, parcelas: [] });
    check(!fM.ok && (await ped.detalhePedidoVenda(vera, pM))!.status === "aberto", "sem estoque: recusa e o pedido continua aberto", fM.ok ? "" : fM.error);
    check((await ped.cancelarPedidoVenda(vera, pM, "Sem estoque")).ok, "pedido aberto pode ser cancelado");
    const serv = await orc.criarOrcamento(vera, { ...base, discountInput: 0, paymentTerm: "à vista", itens: [{ productId: null, name: "Instalação elétrica – mão de obra", unit: "SV", quantity: 1, unitPrice: 350 }, { productId: disj.id, name: "", quantity: 1, unitPrice: 18.5 }] });
    const pS = await ateP(serv as never);
    const fS = await ped.faturarPedido(vera, pS, { agora: { method: "credito", amount: 368.5 }, parcelas: [] });
    check(fS.ok && fS.avisos.length === 1 && (await saldo(disj.id)) === 42, "serviço + produto: fatura, baixa só o produto e avisa da nota", fS);
    const em = fS.ok ? await processarEmissao(A.org, fS.saleId, { origem: "manual" }) : null;
    check(Boolean(em && !em.ok && /NFS-e/.test(em.error)), "nota de produto é recusada para venda com serviço", em && !em.ok ? em.error : "EMITIU");

    secao("9. Indicadores");
    const k = await orc.indicadoresOrcamento(vera);
    // Vera: id1 (convertido), dup (recusado), muito (convertido, pedido cancelado), serv (convertido)
    check(k.emitidos === 4 && k.convertidos === 2 && k.recusados === 1 && k.taxaConversao === 50, "emitidos 4, convertidos 2 (pedido cancelado não conta), 50%", k);
    check(k.valorConvertido === 981.68, "valor convertido = 613,18 + 368,50", k.valorConvertido);
    check(k.serie.length === 6 && k.serie[5].convertido === 981.68, "evolução mensal fecha com o total");
    check((await orc.indicadoresOrcamento(dono, { vendedor: A.v2.id })).emitidos === 0, "filtro por responsável");

    secao("10. PDF");
    const logo = `data:image/png;base64,${readFileSync("tests/fixtures/logo-teste.png").toString("base64")}`;
    await db.themeSettings.create({ data: { organizationId: A.org, logoDataUrl: logo, primaryColor: "#0f766e" } });
    const r1 = (await gerarPdfOrcamento(A.org, id1))!;
    check(r1.pdf.subarray(0, 8).toString() === "%PDF-1.4" && r1.nome === `${d1.number}.pdf`, "PDF gerado", `${r1.pdf.length} bytes`);
    const longo = await orc.criarOrcamento(vera, { ...base, itens: Array.from({ length: 90 }, (_, i) => ({ productId: null, name: `Serviço número ${i + 1} com descrição comprida o bastante para quebrar em duas linhas no documento`, quantity: i + 1, unitPrice: 12.34 })) });
    const r2 = longo.ok ? (await gerarPdfOrcamento(A.org, longo.id))! : null;
    check(Boolean(r2 && /\/Count [3-9]/.test(r2.pdf.toString("latin1"))), "90 itens quebram em várias páginas");
    if (process.argv[2]) {
      writeFileSync(`${process.argv[2]}/orc-curto.pdf`, r1.pdf);
      if (r2) writeFileSync(`${process.argv[2]}/orc-longo.pdf`, r2.pdf);
    }
  });

  secao("11. Isolamento entre empresas");
  await comEscopo(B.org, async () => {
    const q = (await db.salesQuote.findFirst({ where: { organizationId: A.org } }))!;
    const o = (await db.salesOrder.findFirst({ where: { organizationId: A.org } }))!;
    check((await orc.detalheOrcamento(donoB, q.id)) === null && (await gerarPdfOrcamento(B.org, q.id)) === null, "B não abre nem gera PDF do orçamento da A");
    check(!(await orc.duplicarOrcamento(donoB, q.id)).ok && !(await orc.converterEmPedido(donoB, q.id)).ok && !(await orc.mudarSituacao(donoB, q.id, "cancelar", "Invasão aqui")).ok, "B não duplica, converte nem cancela");
    check((await ped.detalhePedidoVenda(donoB, o.id)) === null && !(await ped.cancelarPedidoVenda(donoB, o.id, "Invasão aqui")).ok && !(await ped.faturarPedido(donoB, o.id, { agora: null, parcelas: [] })).ok, "B não vê, cancela nem fatura pedido da A");
    check((await orc.listarOrcamentos(donoB)).meta.total === 0 && (await orc.indicadoresOrcamento(donoB)).emitidos === 0, "lista e indicadores da B vazios");
    const n = await orc.criarOrcamento(donoB, { customerId: B.cliente.id, validUntil: emDias(5), itens: [{ productId: pb.id, name: "", quantity: 1, unitPrice: 1 }] });
    check(n.ok && n.number === "ORC-00001", "numeração da B é própria");
  });
} catch (e) {
  falhas.push("exceção");
  console.log((e as Error).stack);
} finally {
  for (const id of orgs) await db.organization.delete({ where: { id } }).catch((e) => console.log("limpeza:", String(e).slice(0, 160)));
  console.log(`\n${total} verificações · ${total - falhas.length} ok · ${falhas.length} falha(s)`);
  await db.$disconnect();
  process.exit(falhas.length ? 1 : 0);
}
