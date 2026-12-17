/**
 * COMPRAS (D65) — verificação contra o banco de STAGING, ponta a ponta:
 * DF-e (provedor simulado por fetch falso), XML, aprovação de pedido,
 * recebimento, conferência a três vias, estoque, contas a pagar, fornecedor,
 * isolamento e volume.
 *
 *   npx tsx --conditions=react-server --env-file=.env.staging.local scripts/verificar-compras.mts
 *
 * Aborta se o banco for o do `.env` (produção). Apaga as empresas ZZCMP no fim.
 * Nenhuma chamada real ao Focus/SEFAZ: o provedor é um fetch falso.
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

const { prismaAdmin: db } = await import("../lib/db.ts");
const { comEscopo } = await import("../lib/db-rls.ts");
const docs = await import("../lib/endurance/purchase-docs.ts");
const dfe = await import("../lib/endurance/dfe-service.ts");
const apr = await import("../lib/endurance/order-approval.ts");
const po = await import("../lib/endurance/purchase-orders.ts");
const { receiveOrder } = await import("../lib/endurance/receiving.ts");
const { markEntryPaid } = await import("../lib/endurance/finance.ts");
const { getQuadroCompras } = await import("../lib/endurance/purchasing-board.ts");
const { getDesempenhoFornecedor } = await import("../lib/endurance/supplier-performance.ts");
const { commitInvoices } = await import("../lib/endurance/invoice-import.ts");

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

// ---- XML de NF-e de teste (layout 4.00, só o que o sistema lê) ----
let seqNota = 0;
function chaveNova(cnpj: string, modelo = "55") {
  const n = String(++seqNota + (marca % 100000)).padStart(9, "0");
  return `3526${"12"}${cnpj}${modelo}001${n}1${String(marca % 100000000).padStart(8, "0")}`.slice(0, 43) + "7";
}
function xmlNota(o: {
  chave: string;
  cnpj: string;
  nome: string;
  itens: { cProd: string; nome: string; qtd: number; unit: number; ean?: string }[];
  frete?: number;
  dups?: { n: string; venc: string; valor: number }[];
}) {
  const vProd = o.itens.reduce((a, i) => a + i.qtd * i.unit, 0);
  const vNF = Math.round((vProd + (o.frete ?? 0)) * 100) / 100;
  return `<nfeProc><NFe><infNFe Id="NFe${o.chave}"><ide><mod>55</mod><serie>1</serie><nNF>${Number(o.chave.slice(25, 34))}</nNF><dhEmi>2026-12-09T10:00:00-03:00</dhEmi></ide>
<emit><CNPJ>${o.cnpj}</CNPJ><xNome>${o.nome}</xNome></emit>
${o.itens.map((i, k) => `<det nItem="${k + 1}"><prod><cProd>${i.cProd}</cProd><cEAN>${i.ean ?? "SEM GTIN"}</cEAN><xProd>${i.nome}</xProd><NCM>85444900</NCM><uCom>UN</uCom><qCom>${i.qtd}</qCom><vUnCom>${i.unit}</vUnCom><vProd>${(i.qtd * i.unit).toFixed(2)}</vProd></prod></det>`).join("\n")}
<total><ICMSTot><vProd>${vProd.toFixed(2)}</vProd><vFrete>${(o.frete ?? 0).toFixed(2)}</vFrete><vDesc>0.00</vDesc><vIPI>0.00</vIPI><vST>0.00</vST><vNF>${vNF.toFixed(2)}</vNF></ICMSTot></total>
${o.dups?.length ? `<cobr>${o.dups.map((d) => `<dup><nDup>${d.n}</nDup><dVenc>${d.venc}</dVenc><vDup>${d.valor.toFixed(2)}</vDup></dup>`).join("")}</cobr>` : ""}
</infNFe></NFe></nfeProc>`;
}

async function empresa(nome: string) {
  const org = await db.organization.create({
    data: { slug: `zzcmp-${nome}-${marca}`, name: `ZZCMP ${nome}`, niche: "mercado_varejo", nicheLabel: "x" },
  });
  orgs.push(org.id);
  const mk = (n: string, role: string) =>
    db.user.create({
      data: { organizationId: org.id, email: `zzcmp-${nome}-${n}-${marca}@e2e.endurance.test`, passwordHash: "x", name: `${n} ${nome}`, role },
    });
  return { org: org.id, dono: await mk("Dono", "OWNER"), comprador: await mk("Comprador", "MEMBER"), gerente: await mk("Gerente", "MEMBER"), diretor: await mk("Diretor", "MEMBER") };
}
const saldoLocal = async (productId: string) =>
  (await db.productStock.aggregate({ where: { productId }, _sum: { qty: true } }))._sum.qty ?? 0;

try {
  console.log(`Banco: ${alvo}`);
  const A = await empresa("a");
  const B = await empresa("b");
  const FORN = "11222333000181";
  const ator = { id: A.comprador.id, name: A.comprador.name };

  await comEscopo(A.org, async () => {
    const forn = await db.supplier.create({ data: { organizationId: A.org, name: "Elétrica Fornecedora", cnpj: FORN, paymentTermDays: 30 } });
    const cabo = await db.product.create({ data: { organizationId: A.org, name: "Cabo 2,5mm", price: "150", cost: "80", stock: 0, sku: "INT-CABO", barcode: "7891234567895" } });
    const disj = await db.product.create({ data: { organizationId: A.org, name: "Disjuntor 20A", price: "35", cost: "15", stock: 0 } });

    // ------------------------------------------------------------------
    secao("1. Aprovação de pedido configurável");
    await apr.salvarPolitica(A.org, {
      exigeAprovacao: true, autoAprovarAte: 500, aprovacoesNecessarias: 2,
      toleranciaQtdPct: 0, toleranciaValorPct: 0, bloquearDivergenciaQtd: true, bloquearDivergenciaValor: true, cienciaAutomatica: false,
    });
    await apr.salvarAprovador(A.org, A.gerente.id, true, 5000);
    await apr.salvarAprovador(A.org, A.diretor.id, true, 0);
    const pedido = await db.purchaseOrder.create({
      data: {
        organizationId: A.org, supplierId: forn.id, status: "aberto", total: 1084.5, frete: 0,
        expectedDate: new Date(Date.now() + 5 * 864e5),
        items: { create: [{ productId: cabo.id, name: "Cabo 2,5mm", quantity: 10, unitCost: 89.9 }, { productId: disj.id, name: "Disjuntor 20A", quantity: 10, unitCost: 18.55 }] },
      },
    });
    const est = await apr.aplicarPolitica(A.org, pedido.id);
    check(est === "pendente", "pedido de R$ 1.084,50 fica pendente", String(est));
    check((await db.purchaseOrder.findUnique({ where: { id: pedido.id } }))?.status === "aguardando_aprovacao", "status 'aguardando_aprovacao'");
    const env = await po.sendOrder(A.org, pedido.id, "email");
    check(!env.ok, "não pode ir ao fornecedor antes de aprovar", env.ok ? "ENVIOU" : env.error);
    const naoAprovador = await apr.decidirPedido(A.org, pedido.id, "aprovado", "", { id: A.comprador.id, name: "x", fullAccess: false });
    check(!naoAprovador.ok, "quem não é aprovador não aprova");
    const a1 = await apr.decidirPedido(A.org, pedido.id, "aprovado", "", { id: A.gerente.id, name: "Gerente", fullAccess: false });
    check(a1.ok && a1.estado === "pendente", "1ª aprovação: ainda falta a 2ª");
    const a1b = await apr.decidirPedido(A.org, pedido.id, "aprovado", "", { id: A.gerente.id, name: "Gerente", fullAccess: false });
    check(a1b.ok && a1b.estado === "pendente", "o mesmo aprovador não conta duas vezes");
    const a2 = await apr.decidirPedido(A.org, pedido.id, "aprovado", "", { id: A.diretor.id, name: "Diretor", fullAccess: false });
    check(a2.ok && a2.estado === "aprovada", "2ª aprovação libera");
    check((await po.sendOrder(A.org, pedido.id, "email")).ok, "aprovado, vai ao fornecedor");
    const auto = await db.purchaseOrder.create({ data: { organizationId: A.org, supplierId: forn.id, status: "aberto", total: 120, items: { create: [{ productId: disj.id, name: "Disjuntor", quantity: 4, unitCost: 30 }] } } });
    check((await apr.aplicarPolitica(A.org, auto.id)) === "automatica", "R$ 120 é aprovado automaticamente");
    check((await db.purchaseOrderApproval.count({ where: { orderId: auto.id, decisao: "automatico" } })) === 1, "aprovação automática fica no histórico");
    const caro = await db.purchaseOrder.create({ data: { organizationId: A.org, supplierId: forn.id, status: "aberto", total: 9000, items: { create: [{ productId: cabo.id, name: "Cabo", quantity: 100, unitCost: 90 }] } } });
    await apr.aplicarPolitica(A.org, caro.id);
    const limite = await apr.decidirPedido(A.org, caro.id, "aprovado", "", { id: A.gerente.id, name: "Gerente", fullAccess: false });
    check(!limite.ok, "limite do aprovador (R$ 5.000) é respeitado", limite.ok ? "APROVOU" : limite.error);
    const rep = await apr.decidirPedido(A.org, caro.id, "reprovado", "Fora do orçamento do mês", { id: A.diretor.id, name: "Diretor", fullAccess: false });
    check(rep.ok && rep.estado === "reprovada", "reprovação registrada");
    check((await db.purchaseOrder.findUnique({ where: { id: caro.id } }))?.status === "reprovado", "pedido reprovado");

    // ------------------------------------------------------------------
    secao("2. DF-e: captura incremental (provedor simulado)");
    await db.fiscalConfig.create({
      data: { organizationId: A.org, cnpj: "99888777000166", razaoSocial: "ZZCMP", provider: "focusnfe", ambiente: "2", focusTokenHomologacao: "token-falso", certValidoAte: new Date(Date.now() + 100 * 864e5) },
    });
    const chave1 = chaveNova(FORN);
    const chave2 = chaveNova(FORN);
    const chaveCte = chaveNova("44555666000177", "57");
    const xml1 = xmlNota({
      chave: chave1, cnpj: FORN, nome: "Elétrica Fornecedora",
      itens: [{ cProd: "CB25", nome: "CABO FLEX 2,5", qtd: 10, unit: 89.9, ean: "7891234567895" }, { cProd: "DJ20", nome: "DISJUNTOR 20A", qtd: 10, unit: 18.55 }],
      dups: [{ n: "001", venc: "2027-01-08", valor: 542.25 }, { n: "002", venc: "2027-02-08", valor: 542.25 }],
    });
    let versaoPedida = -1;
    let estadoProvedor: "normal" | "fora" = "normal";
    let cancelada = false;
    const fetchFalso = (async (url: string, init: RequestInit) => {
      const u = String(url);
      if (estadoProvedor === "fora") throw new Error("ECONNRESET (simulado)");
      if (u.includes("/nfes_recebidas?")) {
        versaoPedida = Number(new URL(u).searchParams.get("versao") ?? 0);
        const todos = [
          { chave_nfe: chave1, nome_emitente: "Elétrica Fornecedora", documento_emitente: FORN, valor_total: "1084.50", data_emissao: "2026-12-09T10:00:00-03:00", situacao: cancelada ? "cancelada" : "autorizada", nfe_completa: true, versao: cancelada ? 12 : 10 },
          { chave_nfe: chave2, nome_emitente: "Fornecedor Desconhecido", documento_emitente: "55666777000188", valor_total: "300.00", data_emissao: "2026-12-09T11:00:00-03:00", situacao: "autorizada", nfe_completa: false, versao: 11 },
        ].filter((x) => x.versao > versaoPedida);
        return new Response(JSON.stringify(todos), { headers: { "X-Max-Version": String(Math.max(versaoPedida, ...todos.map((t) => t.versao))) } });
      }
      if (u.includes(`/nfes_recebidas/${chave1}.xml`)) return new Response(xml1);
      if (u.includes("/ctes_recebidas?")) {
        const v = Number(new URL(u).searchParams.get("versao") ?? 0);
        const l = v >= 5 ? [] : [{ chave_cte: chaveCte, nome_emitente: "Transportadora", documento_emitente: "44555666000177", valor_total: "13.14", situacao: "autorizado", versao: 5 }];
        return new Response(JSON.stringify(l), { headers: { "X-Max-Version": "5" } });
      }
      if (u.includes("/manifesto")) {
        const b = JSON.parse(String(init.body));
        return new Response(JSON.stringify({ status: "evento_registrado", status_sefaz: "135", protocolo: `P-${b.tipo}` }));
      }
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch;

    const s1 = await dfe.sincronizarDfe(A.org, { manual: true, fetchImpl: fetchFalso });
    check(s1.ok && s1.novos === 2 && s1.ctes === 1, "1ª sincronização: 2 NF-e + 1 CT-e", JSON.stringify(s1));
    const d1 = await db.importedInvoice.findUnique({ where: { organizationId_chave: { organizationId: A.org, chave: chave1 } }, include: { items: true } });
    check(d1?.completa === true && d1.items.length === 2 && d1.origem === "dfe", "nota completa com itens (XML baixado)");
    check(d1?.supplierId === forn.id, "fornecedor identificado pelo CNPJ");
    check(d1?.items.find((i) => i.cProd === "CB25")?.productId === cabo.id, "item casado pelo GTIN");
    check(!d1?.items.find((i) => i.cProd === "DJ20")?.productId, "item sem GTIN/código fica sem vínculo (pede ação)");
    // Com um item ainda sem produto, a compatibilidade fica abaixo do limiar de
    // vínculo automático (85%): o sistema SUGERE e o usuário confirma.
    const sug = await docs.pedidoSugerido(A.org, d1!.id);
    check(sug?.id === pedido.id, "pedido compatível sugerido", JSON.stringify(sug));
    check((await docs.vincularPedido(A.org, d1!.id, sug!.id)).ok, "usuário confirma o vínculo sugerido");
    const d2 = await db.importedInvoice.findUnique({ where: { organizationId_chave: { organizationId: A.org, chave: chave2 } } });
    check(d2?.completa === false && d2.supplierId === null, "resumo de emitente não cadastrado fica como sugestão");
    const cte = await db.importedInvoice.findUnique({ where: { organizationId_chave: { organizationId: A.org, chave: chaveCte } } });
    check(cte?.modelo === "57" && cte.etapa === "faturado", "CT-e entra em 'Faturado'");
    check(Number((await db.dfeSync.findUnique({ where: { organizationId: A.org } }))?.versaoNfe) === 11, "versão salva para a próxima consulta");
    const s2 = await dfe.sincronizarDfe(A.org, { manual: true, fetchImpl: fetchFalso });
    check(Boolean(s2.pulou), "consulta manual de novo em < 10 min é segurada", s2.pulou);
    await db.dfeSync.update({ where: { organizationId: A.org }, data: { ultimaConsulta: new Date(Date.now() - 2 * 3600_000) } });
    const s3 = await dfe.sincronizarDfe(A.org, { manual: true, fetchImpl: fetchFalso });
    check(s3.ok && s3.novos === 0 && versaoPedida === 11, "consulta seguinte parte da versão 11 e não duplica", JSON.stringify(s3));
    check((await db.importedInvoice.count({ where: { organizationId: A.org } })) === 3, "3 documentos, sem duplicata");

    // Fornecedor sugerido
    const cad = await docs.cadastrarFornecedorDaNota(A.org, d2!.id);
    check(cad.ok && Boolean((await db.importedInvoice.findUnique({ where: { id: d2!.id } }))?.supplierId), "cadastrar fornecedor a partir da nota");

    // Manifestação
    const m1 = await dfe.manifestarDocumento(A.org, d2!.id, "nao_realizada", "curta", { fetchImpl: fetchFalso });
    check(!m1.ok, "'não realizada' exige justificativa");
    const m2 = await dfe.manifestarDocumento(A.org, d2!.id, "desconhecimento", "", { fetchImpl: fetchFalso });
    const d2b = await db.importedInvoice.findUnique({ where: { id: d2!.id } });
    check(m2.ok && d2b?.manifestacao === "desconhecimento" && d2b.etapa === "descartado", "desconhecimento registra e descarta a nota");

    // ------------------------------------------------------------------
    secao("3. Recebimento e conferência a três vias");
    const semVinc = d1!.items.find((i) => i.cProd === "DJ20")!;
    const r0 = await docs.registrarRecebimento(A.org, d1!.id, d1!.items.map((i) => ({ itemId: i.id, qtyRecebida: i.cProd === "CB25" ? 8 : 10 })), ator);
    check(r0.ok, "recebimento parcial registrado (8 de 10 cabos)");
    check(saldoLocal(cabo.id).then((x) => x) && (await saldoLocal(cabo.id)) === 0, "recebimento NÃO mexe no estoque");
    const c0 = await docs.conferirDocumento(A.org, d1!.id);
    const tipos = c0.ok ? c0.divergencias.map((d) => d.tipo) : [];
    check(tipos.includes("sem_vinculo") && tipos.includes("faltante"), "divergências: item sem vínculo + faltante", tipos.join(","));
    const bloq = await docs.concluirConferencia(A.org, d1!.id, ator);
    check(!bloq.ok, "conclusão bloqueada pelas divergências");
    check((await docs.mapearItem(A.org, semVinc.id, disj.id)).ok, "vincula o item ao produto");
    const ps = await db.productSupplier.findUnique({ where: { productId_supplierId: { productId: disj.id, supplierId: forn.id } } });
    check(ps?.supplierSku === "DJ20", "código do fornecedor guardado para as próximas notas");
    await docs.registrarRecebimento(A.org, d1!.id, d1!.items.map((i) => ({ itemId: i.id, qtyRecebida: 10, avaria: i.cProd === "CB25" ? 1 : 0 })), ator);
    const c1 = await docs.conferirDocumento(A.org, d1!.id);
    check(c1.ok && !c1.bloqueia && c1.divergencias.every((d) => d.tipo === "avaria"), "só sobra a avaria (aviso)", c1.ok ? c1.divergencias.map((d) => d.tipo).join(",") : "");
    const conc = await Promise.all([1, 2, 3].map(() => docs.concluirConferencia(A.org, d1!.id, ator)));
    check(conc.filter((r) => r.ok && !r.jaConcluido).length === 1, "3 conclusões simultâneas: UMA efetiva");
    check((await saldoLocal(cabo.id)) === 9 && (await saldoLocal(disj.id)) === 10, "estoque no local: 9 cabos (1 avariado) e 10 disjuntores", `${await saldoLocal(cabo.id)}/${await saldoLocal(disj.id)}`);
    check((await db.stockMovement.count({ where: { refId: d1!.id, reason: "recebimento" } })) === 2, "razão: 2 movimentações de recebimento");
    const caboDepois = await db.product.findUnique({ where: { id: cabo.id } });
    check(Number(caboDepois?.cost) === 89.9, "custo do cabo atualizado (sem saldo anterior → custo da nota)", String(caboDepois?.cost));
    const tit = await db.financialEntry.findMany({ where: { importedInvoiceId: d1!.id }, orderBy: { parcela: "asc" } });
    check(tit.length === 2 && tit.every((t) => Number(t.amount) === 542.25 && t.supplierId === forn.id && t.purchaseOrderId === pedido.id), "2 parcelas das duplicatas, ligadas a fornecedor, nota e pedido");
    check(tit[0]?.dueDate.toISOString().startsWith("2027-01-08"), "vencimento da duplicata");
    const pedDepois = await db.purchaseOrder.findUnique({ where: { id: pedido.id }, include: { items: true } });
    check(pedDepois?.status === "parcial", "pedido parcial (cabo: 9 de 10 entraram)", pedDepois?.status);
    const refazer = await docs.concluirConferencia(A.org, d1!.id, ator);
    check(refazer.ok && refazer.jaConcluido, "concluir de novo não duplica nada");
    check((await db.financialEntry.count({ where: { importedInvoiceId: d1!.id } })) === 2, "títulos continuam 2");

    secao("4. Cancelamento da nota DEPOIS da entrada");
    cancelada = true;
    await db.dfeSync.update({ where: { organizationId: A.org }, data: { ultimaConsulta: new Date(Date.now() - 2 * 3600_000) } });
    await dfe.sincronizarDfe(A.org, { manual: true, fetchImpl: fetchFalso });
    const d1c = await db.importedInvoice.findUnique({ where: { id: d1!.id } });
    check(d1c?.situacao === "cancelada" && d1c.bloqueada, "nota marcada cancelada e bloqueada para revisão");
    check((await saldoLocal(cabo.id)) === 9, "estoque NÃO é estornado sozinho (decisão humana)");

    secao("5. Falha de comunicação com o provedor");
    estadoProvedor = "fora";
    await db.dfeSync.update({ where: { organizationId: A.org }, data: { ultimaConsulta: new Date(Date.now() - 2 * 3600_000) } });
    const sf = await dfe.sincronizarDfe(A.org, { manual: true, fetchImpl: fetchFalso });
    const est5 = await db.dfeSync.findUnique({ where: { organizationId: A.org } });
    check(!sf.ok && est5!.ultimoErro.includes("comunicação"), "erro registrado", sf.error);
    check(est5!.proximaConsulta!.getTime() - Date.now() < 20 * 60_000, "nova tentativa em ~15 min (transitório)");
    check(Number(est5!.versaoNfe) === 12, "versão não regride com a falha", String(est5!.versaoNfe));
    estadoProvedor = "normal";

    secao("6. Certificado vencido");
    await db.fiscalConfig.update({ where: { organizationId: A.org }, data: { certValidoAte: new Date(Date.now() - 864e5) } });
    const venc = await dfe.resolverDfe(A.org);
    check(!venc.ok && /venceu/.test(venc.motivo), "captura recusada com motivo claro", venc.ok ? "" : venc.motivo);
    await db.fiscalConfig.update({ where: { organizationId: A.org }, data: { certValidoAte: new Date(Date.now() + 100 * 864e5) } });

    // ------------------------------------------------------------------
    secao("7. Nota SEM pedido + divergência de valor que só avisa");
    await apr.salvarPolitica(A.org, {
      exigeAprovacao: true, autoAprovarAte: 500, aprovacoesNecessarias: 2,
      toleranciaQtdPct: 2, toleranciaValorPct: 0, bloquearDivergenciaQtd: true, bloquearDivergenciaValor: false, cienciaAutomatica: false,
    });
    const xml3 = xmlNota({ chave: chaveNova(FORN), cnpj: FORN, nome: "Elétrica Fornecedora", itens: [{ cProd: "DJ20", nome: "DISJUNTOR 20A", qtd: 5, unit: 19 }] });
    const r3 = await docs.registrarDocumento(A.org, { origem: "xml", xml: xml3 });
    const d3 = await db.importedInvoice.findUnique({ where: { id: r3.ok ? r3.id : "" }, include: { items: true } });
    check(d3?.items[0].productId === disj.id, "código do fornecedor reaproveitado: item casou sozinho");
    await docs.vincularPedido(A.org, d3!.id, null);
    await docs.registrarRecebimento(A.org, d3!.id, [{ itemId: d3!.items[0].id, qtyRecebida: 4.95 }], ator);
    const c3 = await docs.conferirDocumento(A.org, d3!.id);
    check(c3.ok && !c3.bloqueia, "4,95 de 5 dentro da tolerância de 2%", c3.ok ? c3.divergencias.map((d) => d.tipo).join(",") : "");
    const k3 = await docs.concluirConferencia(A.org, d3!.id, ator);
    check(k3.ok && !k3.jaConcluido && k3.titulos === 1, "sem pedido: conclui e gera 1 título (sem duplicatas na nota)");
    const t3 = await db.financialEntry.findFirst({ where: { importedInvoiceId: d3!.id } });
    check(t3?.bloqueado === false, "sem divergência de valor: título livre");

    const pedido2 = await db.purchaseOrder.create({ data: { organizationId: A.org, supplierId: forn.id, status: "enviado", total: 90, items: { create: [{ productId: disj.id, name: "Disjuntor", quantity: 5, unitCost: 18 }] } } });
    const r4 = await docs.registrarDocumento(A.org, { origem: "xml", xml: xmlNota({ chave: chaveNova(FORN), cnpj: FORN, nome: "Elétrica Fornecedora", itens: [{ cProd: "DJ20", nome: "DISJUNTOR 20A", qtd: 5, unit: 19 }] }) });
    const id4 = r4.ok ? r4.id : "";
    await docs.vincularPedido(A.org, id4, pedido2.id);
    const it4 = await db.importedInvoiceItem.findMany({ where: { invoiceId: id4 } });
    await docs.registrarRecebimento(A.org, id4, it4.map((i) => ({ itemId: i.id, qtyRecebida: 5 })), ator);
    const c4 = await docs.conferirDocumento(A.org, id4);
    check(c4.ok && c4.divergencias.some((d) => d.tipo === "preco_nota_pedido" && !d.bloqueia), "preço R$ 19 × R$ 18 do pedido: divergência que só avisa");
    const k4 = await docs.concluirConferencia(A.org, id4, ator);
    const t4 = await db.financialEntry.findFirst({ where: { importedInvoiceId: id4 } });
    check(k4.ok && t4?.bloqueado === true, "título nasce com pagamento BLOQUEADO");
    const pagar = await markEntryPaid(A.org, t4!.id);
    check(!pagar.ok, "pagar título bloqueado é recusado", pagar.error);

    secao("8. Pedido em várias entregas: estoque E títulos conferem");
    const cenario = async (nome: string) => {
      const p = await db.product.create({ data: { organizationId: A.org, name: nome, price: "20", cost: "10", stock: 0, sku: nome } });
      const o = await db.purchaseOrder.create({ data: { organizationId: A.org, supplierId: forn.id, status: "enviado", total: 100, items: { create: [{ productId: p.id, name: nome, quantity: 10, unitCost: 10 }] } }, include: { items: true } });
      const nota = async (q: number) => {
        const r = await docs.registrarDocumento(A.org, { origem: "xml", xml: xmlNota({ chave: chaveNova(FORN), cnpj: FORN, nome: "Elétrica Fornecedora", itens: [{ cProd: nome, nome, qtd: q, unit: 10 }] }) });
        const id = r.ok ? r.id : "";
        await docs.vincularPedido(A.org, id, o.id);
        const its = await db.importedInvoiceItem.findMany({ where: { invoiceId: id } });
        await docs.registrarRecebimento(A.org, id, its.map((x) => ({ itemId: x.id, qtyRecebida: q })), ator);
        return id;
      };
      const financeira = async (q: number) => {
        const r = await docs.registrarDocumento(A.org, { origem: "xml", xml: xmlNota({ chave: chaveNova(FORN), cnpj: FORN, nome: "Elétrica Fornecedora", itens: [{ cProd: nome, nome, qtd: q, unit: 10 }] }) });
        const id = r.ok ? r.id : "";
        await docs.vincularPedido(A.org, id, o.id);
        // Como faz importarXmls: recebido = faturado.
        await db.importedInvoiceItem.updateMany({ where: { invoiceId: id }, data: { qtyReceived: q } });
        return docs.concluirConferencia(A.org, id, ator, { permitirSemRecebimento: true, aplicarEstoque: false });
      };
      const antigo = (q: number) => receiveOrder(A.org, o.id, [{ orderItemId: o.items[0].id, qtyReceived: q, qualityOk: true }], ator, "");
      const estado = async () => {
        const e = (await db.product.findUnique({ where: { id: p.id } }))!.stock;
        const v = Number((await db.financialEntry.aggregate({ where: { purchaseOrderId: o.id }, _sum: { amount: true } }))._sum.amount ?? 0);
        return `${e}/${v}`;
      };
      return { nota, financeira, antigo, estado };
    };
    const s1a = await cenario("ENT-A");
    await docs.concluirConferencia(A.org, await s1a.nota(5), ator);
    await docs.concluirConferencia(A.org, await s1a.nota(5), ator);
    check((await s1a.estado()) === "10/100", "duas notas de 5: estoque 10, a pagar 100", await s1a.estado());
    const s2a = await cenario("ENT-B");
    await s2a.antigo(10);
    const nb = await s2a.nota(10);
    const perg = await docs.concluirConferencia(A.org, nb, ator);
    check(!perg.ok && perg.code === "ESCOLHER_CARGA" && (await s2a.estado()) === "10/100", "recebido sem nota + nota: pergunta, não adivinha", await s2a.estado());
    const mesma = await docs.concluirConferencia(A.org, nb, ator, { cargaJaRecebida: true });
    check(mesma.ok && (await s2a.estado()) === "10/100", "mesma carga: nem estoque nem título em dobro", await s2a.estado());
    const s3a = await cenario("ENT-C");
    await s3a.antigo(5);
    await docs.concluirConferencia(A.org, await s3a.nota(5), ator, { cargaJaRecebida: false });
    check((await s3a.estado()) === "10/100", "outra entrega: lança os dois", await s3a.estado());
    const s4a = await cenario("ENT-D");
    await docs.concluirConferencia(A.org, await s4a.nota(5), ator);
    await s4a.antigo(5);
    check((await s4a.estado()) === "10/100", "nota e depois recebimento do resto: 10/100", await s4a.estado());

    const s5a = await cenario("ENT-E");
    await s5a.antigo(5);
    await s5a.antigo(5);
    const ent1 = await docs.concluirConferencia(A.org, await s5a.nota(5), ator, { cargaJaRecebida: true });
    const ne2 = await s5a.nota(5);
    const ent2p = await docs.concluirConferencia(A.org, ne2, ator);
    const ent2 = await docs.concluirConferencia(A.org, ne2, ator, { cargaJaRecebida: true });
    check(ent1.ok && !ent2p.ok && ent2.ok && (await s5a.estado()) === "10/100", "duas cargas sem nota + duas notas: cada nota consome só a sua", await s5a.estado());
    const s6a = await cenario("ENT-F");
    await s6a.antigo(5);
    const demais = await docs.concluirConferencia(A.org, await s6a.nota(8), ator, { cargaJaRecebida: true });
    check(!demais.ok && (await s6a.estado()) === "5/50", "nota maior que a carga recebida é recusada e nada muda", await s6a.estado());
    const s7a = await cenario("ENT-G");
    const fin = await s7a.financeira(10);
    check((await s7a.estado()) === "0/100", "nota só no financeiro: título sim, estoque não", await s7a.estado());
    await s7a.antigo(10);
    check(fin.ok && (await s7a.estado()) === "10/100", "nota só no financeiro + recebimento: título não dobra", await s7a.estado());
    // Repetida: corrida que passa uma vez não prova nada.
    const disputa: string[] = [];
    for (let k = 0; k < 8; k++) {
      const sc = await cenario(`ENT-H${k}`);
      await sc.antigo(10);
      const notas = [await sc.nota(10), await sc.nota(10)];
      const rs = await Promise.all(notas.map((n) => docs.concluirConferencia(A.org, n, ator, { cargaJaRecebida: true })));
      const est = await sc.estado();
      if (rs.filter((x) => x.ok).length !== 1 || est !== "10/100") disputa.push(`${est} ${JSON.stringify(rs)}`);
    }
    check(disputa.length === 0, "duas notas disputando a mesma carga (8x): só uma leva", disputa.join(" | "));

    secao("8b. Saídas dos becos: pagamento, aprovação, CT-e, XML que falhou");
    check((await docs.liberarPagamento(A.org, t4!.id)).ok && (await markEntryPaid(A.org, t4!.id)).ok, "pagamento travado é liberado e pode ser pago");
    const itCaro = await db.purchaseOrderItem.findFirst({ where: { orderId: caro.id } });
    const aj = await apr.ajustarPedido(A.org, caro.id, { itens: [{ id: itCaro!.id, quantity: 10, unitCost: 90 }], frete: 0, desconto: 0 }, "Comprador");
    const caro2 = await db.purchaseOrder.findUnique({ where: { id: caro.id } });
    check(aj.ok && aj.estado === "pendente" && Number(caro2?.total) === 900 && caro2?.status === "aguardando_aprovacao", "pedido reprovado é ajustado (9.000 → 900) e volta para aprovação");
    const ajEnv = await apr.ajustarPedido(A.org, pedido.id, { itens: [], frete: 0, desconto: 0 }, "x");
    check(!ajEnv.ok, "pedido já enviado não é ajustável");
    const cf = await docs.concluirConferencia(A.org, cte!.id, ator, { permitirSemRecebimento: true, aplicarEstoque: false });
    const tf = await db.financialEntry.findFirst({ where: { importedInvoiceId: cte!.id } });
    check(cf.ok && Number(tf?.amount) === 13.14 && tf?.category === "Fretes", "CT-e vira frete a pagar");
    const chF = chaveNova(FORN);
    let xmlNoAr = false;
    const fFalha = (async (url: string) => {
      const u = String(url);
      if (u.includes("/nfes_recebidas?")) {
        const v = Number(new URL(u).searchParams.get("versao") ?? 0);
        return new Response(JSON.stringify(v >= 50 ? [] : [{ chave_nfe: chF, documento_emitente: FORN, nome_emitente: "Elétrica", valor_total: "10", situacao: "autorizada", nfe_completa: true, versao: 50 }]), { headers: { "X-Max-Version": "50" } });
      }
      if (u.includes(chF)) return xmlNoAr ? new Response(xmlNota({ chave: chF, cnpj: FORN, nome: "Elétrica", itens: [{ cProd: "DJ20", nome: "DISJ", qtd: 1, unit: 10 }] })) : new Response("{}", { status: 503 });
      return new Response("[]");
    }) as unknown as typeof fetch;
    const volta = () => db.dfeSync.update({ where: { organizationId: A.org }, data: { ultimaConsulta: new Date(Date.now() - 2 * 3600_000) } });
    await volta();
    await dfe.sincronizarDfe(A.org, { manual: true, fetchImpl: fFalha });
    const semXml = await db.importedInvoice.findUnique({ where: { organizationId_chave: { organizationId: A.org, chave: chF } } });
    xmlNoAr = true;
    await volta();
    await dfe.sincronizarDfe(A.org, { manual: true, fetchImpl: fFalha });
    const comXml = await db.importedInvoice.findUnique({ where: { organizationId_chave: { organizationId: A.org, chave: chF } }, include: { items: true } });
    check(semXml?.completa === false && comXml?.completa === true && comXml.items.length === 1, "XML que falhou é baixado na consulta seguinte");

    secao("9. Importação antiga de XML: entrada pelo razão e no LOCAL (defeito corrigido)");
    const r9 = await commitInvoices(A.org, [{ name: "n.xml", text: xmlNota({ chave: chaveNova("77888999000155"), cnpj: "77888999000155", nome: "Outro Fornecedor", itens: [{ cProd: "NOVO-1", nome: "Lâmpada LED 9W", qtd: 12, unit: 7.5 }] }) }], { applyStock: true, applyPayable: true, createProducts: true }, { id: A.dono.id, name: "Dono" });
    const lamp = await db.product.findFirst({ where: { organizationId: A.org, name: "Lâmpada LED 9W" } });
    check(r9.imported === 1 && r9.productsCreated === 1, "produto criado a partir da nota");
    check(lamp ? (await saldoLocal(lamp.id)) === 12 : false, "12 unidades no saldo do LOCAL (o PDV consegue vender)");
    check(lamp?.stock === 12, "total do produto bate com o local");
    check((await db.stockMovement.count({ where: { productId: lamp?.id ?? "", reason: "recebimento" } })) === 1, "movimentação no razão");
    check((await db.financialEntry.count({ where: { organizationId: A.org, description: { contains: "Outro Fornecedor" } } })) === 1, "1 conta a pagar");
    const r9b = await commitInvoices(A.org, [{ name: "n.xml", text: xmlNota({ chave: chaveNova("77888999000155"), cnpj: "77888999000155", nome: "Outro Fornecedor", itens: [{ cProd: "NOVO-1", nome: "Lâmpada LED 9W", qtd: 1, unit: 7.5 }] }) }], {}, { id: A.dono.id, name: "Dono" });
    check(r9b.productsCreated === 0, "2ª nota do mesmo produto não duplica o cadastro");

    secao("10. Quadro e página do fornecedor");
    const q = await getQuadroCompras(A.org, {}, "x");
    const col = (id: string) => q.find((c) => c.id === id)!;
    check(col("aprovacao").total === 1 && col("conferido").total >= 4 && col("faturado").total >= 1, "colunas com contagens", q.map((c) => `${c.id}=${c.total}`).join(" "));
    const fat = col("faturado").cartoes.find((c) => c.numero.startsWith("CT-e"));
    check(!fat && col("conferido").cartoes.some((c) => c.numero.startsWith("CT-e")), "CT-e lançado sai de Faturado e vai para Conferido");
    const qq = await getQuadroCompras(A.org, { q: "Elétrica" }, "x");
    check(qq.find((c) => c.id === "conferido")!.cartoes.every((c) => /Elétrica/.test(c.titulo)), "pesquisa filtra por fornecedor");
    const perf = await getDesempenhoFornecedor(A.org, forn.id);
    check(Boolean(perf) && perf!.indicadores.volumeComprado > 0 && perf!.precos.some((p) => p.name.includes("DISJUNTOR")), "fornecedor: volume, histórico de preços", JSON.stringify(perf?.indicadores));

    secao("10a. Pedido direto com frete/desconto e solicitação com data e fornecedor");
    const { createPurchaseOrder } = await import("../lib/endurance/purchasing.ts");
    const { createRequisition, getRequisitionDetail } = await import("../lib/endurance/requisitions.ts");
    const pd = await createPurchaseOrder(A.org, forn.id, [{ productId: cabo.id, name: "Cabo", quantity: 2, unitCost: 100 }], "direto", { frete: 30, desconto: 10, expectedDate: "2026-12-20", paymentTerm: "30 dias" });
    const pdRow = await db.purchaseOrder.findFirst({ where: { organizationId: A.org, note: "direto" } });
    check(pd.ok && Number(pdRow?.total) === 220 && Number(pdRow?.frete) === 30 && Number(pdRow?.desconto) === 10, "total = itens 200 + frete 30 − desconto 10 = 220", String(pdRow?.total));
    check(pdRow?.status === "aberto" && Boolean(pdRow?.approvedAt), "R$ 220 abaixo do automático: aprovado sozinho, em rascunho pronto para enviar", pdRow?.status);
    check(pdRow?.paymentTerm === "30 dias" && pdRow?.expectedDate?.toISOString().startsWith("2026-12-20"), "condição e previsão gravadas");
    const outraLoc = await db.location.create({ data: { organizationId: B.org, name: "Depósito B" } });
    const pdX = await createPurchaseOrder(A.org, forn.id, [{ productId: cabo.id, name: "Cabo", quantity: 1, unitCost: 1 }], "x", { deliveryLocationId: outraLoc.id });
    check(!pdX.ok, "local de entrega de outra empresa é recusado", pdX.error);
    const rq = await createRequisition(A.org, { id: A.comprador.id, name: "Comprador" }, { neededBy: "2026-12-18", suggestedSupplierId: forn.id, items: [{ productId: cabo.id, name: "Cabo", quantity: 3 }] });
    const rqd = rq.id ? await getRequisitionDetail(A.org, rq.id) : null;
    check(rqd?.neededBy === "2026-12-18" && rqd.suggestedSupplierId === forn.id, "solicitação com data de necessidade e fornecedor sugerido");
    const fornB = await db.supplier.create({ data: { organizationId: B.org, name: "Fornecedor da B" } });
    const rqX = await createRequisition(A.org, { id: A.comprador.id, name: "Comprador" }, { suggestedSupplierId: fornB.id, items: [{ name: "x", quantity: 1 }] });
    check(!rqX.ok, "fornecedor sugerido de outra empresa é recusado", rqX.error);

    secao("10c. Anexos privados");
    const anx = await import("../lib/endurance/attachments.ts");
    const pdf = Buffer.from("%PDF-1.4 cotacao de teste");
    const anexo1 = await anx.anexar(A.org, { entidade: "documento_entrada", entidadeId: d1!.id, nome: "foto avaria.pdf", mime: "application/pdf", dados: pdf }, "Comprador");
    check(anexo1.ok, "anexo gravado no storage privado", anexo1.ok ? "" : anexo1.error);
    const lido = anexo1.ok ? await anx.lerAnexo(A.org, anexo1.id) : null;
    check(lido?.dados.equals(pdf) === true, "conteúdo lido de volta é o mesmo");
    check((await anx.listarAnexos(A.org, "documento_entrada", d1!.id)).length === 1, "listado no documento");
    const exe = await anx.anexar(A.org, { entidade: "documento_entrada", entidadeId: d1!.id, nome: "x.exe", mime: "application/x-msdownload", dados: Buffer.from("MZ") }, "x");
    check(!exe.ok, "tipo de arquivo perigoso recusado", exe.ok ? "ACEITOU" : exe.error);
    const grande = await anx.anexar(A.org, { entidade: "requisicao", entidadeId: d1!.id, nome: "g.pdf", mime: "application/pdf", dados: Buffer.alloc(11 * 1024 * 1024) }, "x");
    check(!grande.ok, "acima de 10 MB recusado");

    secao("10d. Lotes, validade e estoque bloqueado (entrada antecipada)");
    const ledger = await import("../lib/endurance/stock-ledger.ts");
    const { resolveUserLocation } = await import("../lib/endurance/locations.ts");
    const { orgTx: tx } = await import("../lib/db.ts");
    await db.purchaseSettings.update({ where: { organizationId: A.org }, data: { entradaAntecipada: true, bloquearDivergenciaValor: false } });
    const rem = await db.product.create({ data: { organizationId: A.org, name: "Remédio X", price: "20", cost: "8", stock: 0 } });
    await db.productSupplier.create({ data: { organizationId: A.org, productId: rem.id, supplierId: forn.id, supplierSku: "REMX", unitCost: 8 } });
    const xmlLote = xmlNota({ chave: chaveNova(FORN), cnpj: FORN, nome: "Elétrica Fornecedora", itens: [{ cProd: "REMX", nome: "REMEDIO X", qtd: 6, unit: 8 }] })
      .replace("<NCM>85444900</NCM>", "<NCM>30049099</NCM><rastro><nLote>L-777</nLote><qLote>6</qLote><dFab>2026-11-01</dFab><dVal>2026-12-25</dVal></rastro>");
    const rl = await docs.registrarDocumento(A.org, { origem: "xml", xml: xmlLote });
    const itL = await db.importedInvoiceItem.findFirst({ where: { invoiceId: rl.ok ? rl.id : "" } });
    check(itL?.lote === "L-777" && itL.validade?.toISOString().startsWith("2026-12-25"), "lote e validade lidos do <rastro> da nota");
    await docs.registrarRecebimento(A.org, rl.ok ? rl.id : "", [{ itemId: itL!.id, qtyRecebida: 6 }], ator);
    const locBloq = await db.location.findFirst({ where: { organizationId: A.org, bloqueado: true } });
    const localVenda = await resolveUserLocation(A.org, A.comprador.id);
    const noBloq = await db.productStock.findUnique({ where: { productId_locationId: { productId: rem.id, locationId: locBloq!.id } } });
    const naVenda = await db.productStock.findUnique({ where: { productId_locationId: { productId: rem.id, locationId: localVenda } } });
    check(noBloq?.qty === 6 && (naVenda?.qty ?? 0) === 0, "recebido entra no estoque BLOQUEADO, não no de venda", `${noBloq?.qty}/${naVenda?.qty ?? 0}`);
    check(localVenda !== locBloq!.id, "operador nunca opera no local bloqueado");
    const tr = await ledger.transferStock(A.org, { productId: rem.id, fromLocationId: locBloq!.id, toLocationId: localVenda, quantity: 6, actor: { id: A.dono.id, name: "Dono" } });
    check(!tr.ok, "transferir manualmente do bloqueado é recusado", tr.error);
    const kl = await docs.concluirConferencia(A.org, rl.ok ? rl.id : "", ator);
    const depoisBloq = await db.productStock.findUnique({ where: { productId_locationId: { productId: rem.id, locationId: locBloq!.id } } });
    const depoisVenda = await db.productStock.findUnique({ where: { productId_locationId: { productId: rem.id, locationId: localVenda } } });
    check(kl.ok && depoisBloq?.qty === 0 && depoisVenda?.qty === 6, "conclusão libera: 0 bloqueado, 6 vendáveis", `${depoisBloq?.qty}/${depoisVenda?.qty}`);
    check((await db.product.findUnique({ where: { id: rem.id } }))?.stock === 6, "total do produto não dobrou (6)");
    const loteV = await db.productLot.findUnique({ where: { productId_locationId_lote: { productId: rem.id, locationId: localVenda, lote: "L-777" } } });
    check(loteV?.qty === 6, "lote L-777 com 6 no local de venda");
    // FEFO: outro lote, que vence ANTES, entra; a saída consome ele primeiro.
    await tx(A.org, (t) => ledger.applyStockMovement(t, { organizationId: A.org, productId: rem.id, delta: 4, reason: "ajuste_entrada", locationId: localVenda, lote: { codigo: "L-001", validade: new Date("2026-12-15T12:00:00-03:00") } }));
    await tx(A.org, (t) => ledger.applyStockMovement(t, { organizationId: A.org, productId: rem.id, delta: -5, reason: "venda", locationId: localVenda }));
    const l001 = await db.productLot.findUnique({ where: { productId_locationId_lote: { productId: rem.id, locationId: localVenda, lote: "L-001" } } });
    const l777 = await db.productLot.findUnique({ where: { productId_locationId_lote: { productId: rem.id, locationId: localVenda, lote: "L-777" } } });
    check(l001?.qty === 0 && l777?.qty === 5, "venda de 5 consome primeiro o lote que vence antes (FEFO)", `L-001=${l001?.qty} L-777=${l777?.qty}`);
    const vencendo = await ledger.lotesVencendo(A.org, 30);
    check(vencendo.some((v) => v.lote === "L-777" && v.qty === 5) && !vencendo.some((v) => v.lote === "L-001"), "painel de validade próxima mostra só lote com saldo");
    // Descartar documento com mercadoria no bloqueado devolve a quarentena.
    const rd = await docs.registrarDocumento(A.org, { origem: "xml", xml: xmlNota({ chave: chaveNova(FORN), cnpj: FORN, nome: "Elétrica Fornecedora", itens: [{ cProd: "REMX", nome: "REMEDIO X", qtd: 3, unit: 8 }] }) });
    const itD = await db.importedInvoiceItem.findFirst({ where: { invoiceId: rd.ok ? rd.id : "" } });
    await docs.registrarRecebimento(A.org, rd.ok ? rd.id : "", [{ itemId: itD!.id, qtyRecebida: 3 }], ator);
    const antesDesc = (await db.productStock.findUnique({ where: { productId_locationId: { productId: rem.id, locationId: locBloq!.id } } }))?.qty;
    await docs.descartarDocumento(A.org, rd.ok ? rd.id : "", { id: A.dono.id, name: "Dono" });
    const depoisDesc = (await db.productStock.findUnique({ where: { productId_locationId: { productId: rem.id, locationId: locBloq!.id } } }))?.qty;
    check(antesDesc === 3 && depoisDesc === 0, "descartar devolve o que estava em conferência", `${antesDesc} → ${depoisDesc}`);
    await db.purchaseSettings.update({ where: { organizationId: A.org }, data: { entradaAntecipada: false } });

    secao("10e. Centro de custo, aprovação em lote, nota manual e painel por nota (D70)");
    {
      const { createPurchaseOrder } = await import("../lib/endurance/purchasing.ts");
      const { getComprasPorNota } = await import("../lib/endurance/purchases-by-invoice.ts");
      const obra = await db.costCenter.create({ data: { organizationId: A.org, name: "Obra" } });
      const alheio = await db.costCenter.create({ data: { organizationId: B.org, name: "Da B" } });
      const pr = await db.product.create({ data: { organizationId: A.org, name: "CC-PROD", sku: "CC-PROD", price: "20", cost: "8", stock: 0, category: "Elétrica" } });
      const regra = (x: object) =>
        apr.salvarPolitica(A.org, {
          exigeAprovacao: true, autoAprovarAte: 500, aprovacoesNecessarias: 1, toleranciaQtdPct: 0, toleranciaValorPct: 0,
          bloquearDivergenciaQtd: true, bloquearDivergenciaValor: true, cienciaAutomatica: false, ...x,
        });
      const pedir = async (qtd: number, centro: string | null, condicao = "") => {
        const r = await createPurchaseOrder(A.org, forn.id, [{ productId: pr.id, name: "CC-PROD", quantity: qtd, unitCost: 10 }], "", { costCenterId: centro, criadoPor: "Ana Compradora", paymentTerm: condicao });
        const o = await db.purchaseOrder.findFirst({ where: { organizationId: A.org }, orderBy: { createdAt: "desc" } });
        return { r, o: o! };
      };
      await regra({});
      const x1 = await pedir(5, obra.id);
      check(x1.r.ok && x1.o.status === "aberto" && x1.o.costCenterId === obra.id && x1.o.createdByName === "Ana Compradora", "R$ 50 passa sozinho; centro e responsável gravados", x1.o.status);
      check(!(await pedir(5, alheio.id)).r.ok, "centro de custo de outra empresa é recusado");
      await regra({ centrosObrigatorios: [obra.id, alheio.id] });
      const cfg1 = await docs.getPurchaseSettings(A.org);
      check(cfg1.centrosObrigatorios.length === 1, "regra só guarda centro da própria empresa");
      const x2 = await pedir(5, obra.id);
      const x3 = await pedir(5, null);
      check(x2.o.status === "aguardando_aprovacao" && x3.o.status === "aberto", "centro obrigatório exige aprovação mesmo abaixo do limite", `${x2.o.status}/${x3.o.status}`);
      await regra({ categoriasObrigatorias: ["Elétrica"] });
      const x4 = await pedir(5, null);
      check(x4.o.status === "aguardando_aprovacao", "categoria obrigatória exige aprovação", x4.o.status);
      const x5 = await pedir(900, null);
      const lote = await apr.aprovarEmLote(A.org, [x4.o.id, x5.o.id, x4.o.id], { id: A.gerente.id, name: A.gerente.name, fullAccess: false });
      const [s4, s5] = await Promise.all([x4.o.id, x5.o.id].map((id) => db.purchaseOrder.findUnique({ where: { id } })));
      check(lote.aprovados.length === 1 && lote.recusados.length === 1 && s4?.status === "aberto" && s5?.status === "aguardando_aprovacao", "lote: aprova o que cabe na alçada (5.000) e recusa o de 9.000", JSON.stringify(lote));

      const hoje = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
      const base = { supplierId: forn.id, numero: 777001, emissao: hoje, vencimento: hoje, itens: [{ productId: pr.id, qty: 4, unitCost: 10 }] };
      const m1 = await docs.registrarNotaManual(A.org, { ...base, costCenterId: obra.id });
      const idM = m1.ok ? m1.id : "";
      const antes = (await db.product.findUnique({ where: { id: pr.id } }))!.stock;
      const tit0 = await db.financialEntry.count({ where: { importedInvoiceId: idM } });
      check(m1.ok && antes === 0 && tit0 === 0, "nota manual entra no quadro sem mexer em estoque nem financeiro", m1.ok ? "" : m1.error);
      check(!(await docs.registrarNotaManual(A.org, base)).ok, "mesmo número e fornecedor: recusa a repetida");
      const dupla = await Promise.all([1, 2].map(() => docs.registrarNotaManual(A.org, { ...base, numero: 777002 })));
      check(dupla.filter((d) => d.ok).length === 1, "dois cliques criam uma nota só");
      check(!(await docs.registrarNotaManual(A.org, { ...base, numero: 777003, itens: [{ productId: pr.id, qty: 0, unitCost: 1 }] })).ok, "quantidade zero é recusada");
      check(!(await docs.registrarNotaManual(B.org, { ...base, numero: 777004 })).ok, "fornecedor de outra empresa é recusado");

      // Condição de pagamento: combinado 30 dias, a nota vence hoje.
      await regra({});
      const x6 = await pedir(4, obra.id, "30 dias");
      check((await docs.vincularPedido(A.org, idM, x6.o.id)).ok, "nota manual vincula ao pedido");
      const itM = await db.importedInvoiceItem.findMany({ where: { invoiceId: idM } });
      await docs.registrarRecebimento(A.org, idM, itM.map((i) => ({ itemId: i.id, qtyRecebida: 4 })), ator);
      const cM = await docs.conferirDocumento(A.org, idM);
      check(cM.ok && cM.divergencias.some((d) => d.tipo === "condicao_pagamento") && !cM.bloqueia, "vencimento antes do combinado avisa e não trava", cM.ok ? cM.divergencias.map((d) => d.detalhe).join("; ") : "");
      const fim = await docs.concluirConferencia(A.org, idM, ator);
      const tit = await db.financialEntry.findMany({ where: { importedInvoiceId: idM } });
      check(fim.ok && tit.length === 1 && Number(tit[0].amount) === 40 && tit[0].costCenterId === obra.id && !tit[0].bloqueado, "conclusão: título de R$ 40 com o centro de custo", fim.ok ? "" : fim.error);
      check((await db.product.findUnique({ where: { id: pr.id } }))!.stock === 4, "conclusão: 4 no estoque");

      // A mesma nota chega depois em XML (número 777001).
      const chX = chaveNova(FORN);
      const chMesmo = chX.slice(0, 25) + "000777001" + chX.slice(34);
      const rx = await docs.registrarDocumento(A.org, { origem: "xml", xml: xmlNota({ chave: chMesmo, cnpj: FORN, nome: "Elétrica Fornecedora", itens: [{ cProd: "CC-PROD", nome: "CC-PROD", qtd: 4, unit: 10 }] }) });
      const idX = rx.ok ? rx.id : "";
      const itX = await db.importedInvoiceItem.findMany({ where: { invoiceId: idX } });
      await docs.registrarRecebimento(A.org, idX, itX.map((i) => ({ itemId: i.id, qtyRecebida: 4 })), ator);
      const fx = await docs.concluirConferencia(A.org, idX, ator);
      check(!fx.ok && (await db.product.findUnique({ where: { id: pr.id } }))!.stock === 4, "XML da nota já lançada à mão não entra de novo", fx.ok ? "ENTROU" : fx.error);
      await docs.descartarDocumento(A.org, idX);

      const pn = await getComprasPorNota(A.org, { centro: obra.id });
      check(pn.total === 40 && pn.notas === 1 && pn.centros[0]?.name === "Obra", "painel por nota filtra por centro de custo", JSON.stringify(pn.centros));
      const qc = await getQuadroCompras(A.org, { centro: obra.id }, "x");
      check(qc.find((c) => c.id === "conferido")!.total === 1, "quadro filtra por centro de custo");
      const qp = await getQuadroCompras(A.org, { produto: pr.id }, "x");
      check(qp.find((c) => c.id === "conferido")!.total === 1 && qp.find((c) => c.id === "faturado")!.cartoes[0]?.vencimento !== null, "quadro filtra por produto e mostra o vencimento");
      await regra({ autoAprovarAte: 500, aprovacoesNecessarias: 2 });
    }

    secao("10b. Reposição: estoque mínimo e compra em um clique");
    const { getReplenishment, gerarComprasDaReposicao } = await import("../lib/endurance/replenishment.ts");
    const fita = await db.product.create({ data: { organizationId: A.org, name: "Fita isolante", price: "8", cost: "3", stock: 0, minStock: 20 } });
    await db.productSupplier.create({ data: { organizationId: A.org, productId: fita.id, supplierId: forn.id, supplierSku: "FITA", unitCost: 2.5 } });
    const tomada = await db.product.create({ data: { organizationId: A.org, name: "Tomada 10A", price: "12", cost: "5", stock: 0, minStock: 30 } });
    await db.product.update({ where: { id: fita.id }, data: { stock: 5 } });
    const rp = await getReplenishment(A.org);
    const rf = rp.items.find((x) => x.id === fita.id);
    check(rf?.suggestedQty === 15 && rf.level === "critico", "abaixo do mínimo (5 de 20) sem venda recente: sugere 15, crítico", JSON.stringify(rf && { q: rf.suggestedQty, l: rf.level }));
    check(rf?.supplierId === forn.id && rf.unitCost === 2.5, "fornecedor preferido e custo do vínculo");
    const ger = await gerarComprasDaReposicao(A.org, [{ productId: fita.id, qty: 300 }, { productId: tomada.id, qty: 30 }], { id: A.comprador.id, name: "Comprador" });
    check(ger.ok && ger.pedidos.length === 1 && ger.pedidos[0].total === 750, "1 pedido para o fornecedor (300 × 2,50)", JSON.stringify(ger.pedidos));
    check(ger.pedidos[0]?.estado === "pendente", "pedido gerado passa pela aprovação (R$ 750 > automático)");
    check(Boolean(ger.solicitacao) && ger.solicitacao!.itens === 1, "produto sem fornecedor vira solicitação");
    const pg = await db.purchaseOrder.findUnique({ where: { id: ger.pedidos[0].id } });
    check(pg?.status === "aguardando_aprovacao" && pg.sentAt === null, "nada é enviado ao fornecedor sozinho");
  });

  // ------------------------------------------------------------------------
  secao("11. Isolamento entre empresas");
  await comEscopo(B.org, async () => {
    const docA = await db.importedInvoice.findFirst({ where: { organizationId: A.org, supplierId: { not: null } } });
    const it = await db.importedInvoiceItem.findFirst({ where: { organizationId: A.org } });
    const pedA = await db.purchaseOrder.findFirst({ where: { organizationId: A.org } });
    const prodB = await db.product.create({ data: { organizationId: B.org, name: "Produto B", price: "1", cost: "1", stock: 0 } });
    check(!(await docs.registrarRecebimento(B.org, docA!.id, [{ itemId: it!.id, qtyRecebida: 1 }], { id: B.comprador.id, name: "x" })).ok, "B não recebe nota da A");
    check(!(await docs.mapearItem(B.org, it!.id, prodB.id)).ok, "B não vincula item da A");
    check(!(await docs.concluirConferencia(B.org, docA!.id, { id: B.comprador.id, name: "x" })).ok, "B não conclui conferência da A");
    check(!(await docs.vincularPedido(B.org, docA!.id, null)).ok, "B não mexe no vínculo da A");
    check(!(await apr.decidirPedido(B.org, pedA!.id, "aprovado", "", { id: B.dono.id, name: "x", fullAccess: true })).ok, "B não aprova pedido da A");
    check((await docs.getDocumentoDetalhe(B.org, docA!.id)) === null, "B não lê o documento da A");
    check((await getDesempenhoFornecedor(B.org, docA!.supplierId!)) === null, "B não vê o fornecedor da A");
    const anxB = await import("../lib/endurance/attachments.ts");
    const anexoA = await db.attachment.findFirst({ where: { organizationId: A.org } });
    check((await anxB.lerAnexo(B.org, anexoA!.id)) === null, "B não lê anexo da A");
    check(!(await anxB.removerAnexo(B.org, anexoA!.id)).ok, "B não remove anexo da A");
    const anexarNaA = await anxB.anexar(B.org, { entidade: "documento_entrada", entidadeId: docA!.id, nome: "x.pdf", mime: "application/pdf", dados: Buffer.from("%PDF") }, "x");
    check(!anexarNaA.ok, "B não anexa em documento da A");
    const qb = await getQuadroCompras(B.org, {}, "x");
    check(qb.every((c) => c.total === 0), "quadro da B vazio");
  });

  // ------------------------------------------------------------------------
  secao("12. Volume: 2.000 notas no quadro");
  await comEscopo(A.org, async () => {
    const lote = Array.from({ length: 2000 }, (_, i) => ({
      organizationId: A.org,
      chave: `9${String(marca).slice(-8)}${String(i).padStart(35, "0")}`.slice(0, 44),
      modelo: "55", numero: 100000 + i, emitCnpj: "11222333000181", emitNome: `Volume ${i}`,
      total: 10 + i, etapa: i % 3 === 0 ? "faturado" : i % 3 === 1 ? "recebido" : "conferido",
      origem: "dfe", completa: false,
    }));
    await db.importedInvoice.createMany({ data: lote });
    const t0 = performance.now();
    const q = await getQuadroCompras(A.org, {}, "x");
    const ms = performance.now() - t0;
    check(q.find((c) => c.id === "faturado")!.total >= 667 && q.every((c) => c.cartoes.length <= 30), "contagens completas, no máximo 30 cartões por coluna");
    check(ms < 3000, "quadro com 2.000+ notas em menos de 3 s", `${ms.toFixed(0)} ms (máquina local → Neon)`);
    const t1 = performance.now();
    await getQuadroCompras(A.org, { q: "Volume 1999" }, "x");
    const etapaCheia = q.reduce((m, c) => (c.total > m.total ? c : m)).id;
    const pg = async (n: number) => (await getQuadroCompras(A.org, { etapa: etapaCheia, pagina: n }, "x")).find((c) => c.id === etapaCheia)!.cartoes.map((c) => c.id);
    const [p1, p2] = [await pg(1), await pg(2)];
    check(p1.length === 30 && p2.length === 30 && !p2.some((i) => p1.includes(i)), "tabela pagina sem repetir documento");
    check(performance.now() - t1 < 3000, "pesquisa no volume", `${(performance.now() - t1).toFixed(0)} ms`);
  });
} catch (e) {
  falhas.push("exceção: " + (e as Error).message);
  console.log((e as Error).stack);
} finally {
  for (const id of orgs) await db.organization.delete({ where: { id } }).catch((e) => console.log("limpeza:", String(e).slice(0, 150)));
  console.log(`\n${total} verificações · ${total - falhas.length} ok · ${falhas.length} falha(s)`);
  await db.$disconnect();
  process.exit(falhas.length ? 1 : 0);
}
