/**
 * VERIFICAÇÃO da emissão fiscal no ato da venda (D63), contra o banco de
 * STAGING. Monta empresas descartáveis, faz vendas como o PDV faz (venda +
 * pedido de nota na mesma transação) e exercita a fila de emissão:
 *
 *   1. automática simulada → autorizada, com histórico
 *   2. 5 processamentos simultâneos da mesma venda → UMA nota
 *   3. chamada repetida → mesmo documento (idempotência)
 *   4. provedor sem comunicação → "erro" com reenvio agendado, venda intacta
 *   5. provedor volta → autorizada com a MESMA referência
 *   6. rejeição da SEFAZ → "rejeitada", sem reenvio automático; manual reenvia
 *   7. cancelamento → fila "cancelada"; reemissão usa referência nova
 *   8. CPF/CNPJ na nota: CNPJ vira NF-e (modelo 55)
 *   9. isolamento: outra empresa não lê nem transmite a venda
 *  10. retomada: pendente esquecida é transmitida por retomarPendentes
 *
 *   npx tsx --conditions=react-server --env-file=.env.staging.local scripts/verificar-nfce-pdv.mts
 *
 * Opcional, com `FOCUS_NFE_TOKEN_HOMOLOGACAO` no ambiente: `--focus-homologacao`
 * transmite UMA NFC-e ao servidor de HOMOLOGAÇÃO do Focus (sem valor fiscal)
 * para provar o caminho real de rejeição/autorização.
 *
 * Aborta se o banco for o do `.env` (produção). Apaga as empresas ZZNFC no fim.
 */
import { readFileSync } from "node:fs";

const host = (u: string) => (u.match(/@([^/:?]+)/) ?? [])[1] ?? "";
const alvo = host(process.env.DATABASE_URL ?? "");
let prod = "";
try {
  prod = host(readFileSync(".env", "utf8").match(/^DATABASE_URL=.*$/m)?.[0] ?? "");
} catch {
  /* sem .env local */
}
if (!alvo || alvo === prod) {
  console.log(`ABORTADO: banco alvo (${alvo || "nenhum"}) é o do .env — produção.`);
  process.exit(1);
}

const { prismaAdmin: db, orgTx } = await import("../lib/db.ts");
const { comEscopo } = await import("../lib/db-rls.ts");
const em = await import("../lib/endurance/fiscal-emission.ts");
const { cancelNfce } = await import("../lib/endurance/fiscal-service.ts");

const falhas: string[] = [];
const check = (ok: boolean, d: string, x = "") => {
  console.log(`  ${ok ? "OK   " : "FALHA"} ${d}${x ? " :: " + x : ""}`);
  if (!ok) falhas.push(d);
};

const marca = Date.now();
const orgs: string[] = [];

async function novaEmpresa(nome: string, fiscal: Record<string, unknown>) {
  const org = await db.organization.create({
    data: {
      slug: `zznfc-${nome}-${marca}`,
      name: `ZZNFC ${nome}`,
      niche: "mercado_varejo",
      nicheLabel: "x",
    },
  });
  orgs.push(org.id);
  await db.fiscalConfig.create({
    data: {
      organizationId: org.id,
      cnpj: "11222333000181",
      razaoSocial: "ZZNFC Mercadinho LTDA",
      nomeFantasia: "ZZNFC",
      ie: "123456789",
      crt: "1",
      uf: "SP",
      cMun: "3509502",
      municipio: "Campinas",
      cep: "13010000",
      logradouro: "Rua Treze de Maio",
      numeroEnd: "100",
      bairro: "Centro",
      cscId: "000001",
      csc: "CSC-DE-TESTE-ZZNFC",
      defaultNcm: "22021000",
      ambiente: "2",
      provider: "",
      nfceAutomatica: true,
      ...fiscal,
    },
  });
  const produto = await db.product.create({
    data: {
      organizationId: org.id,
      name: "Água 500ml",
      price: "3.50",
      cost: "1.00",
      stock: 100,
      ncm: "22021000",
    },
  });
  return { org: org.id, produto: produto.id };
}

/** Venda como o PDV grava: venda + pedido de nota NA MESMA transação. */
async function vender(
  org: string,
  produto: string,
  opts: { consumerDoc?: string; pedirNota?: boolean; modelo?: "65" | "55" } = {},
) {
  return orgTx(org, async (tx) => {
    const sale = await tx.sale.create({
      data: {
        organizationId: org,
        token: `zznfc-${marca}-${Math.random()}`,
        subtotal: "7.00",
        total: "7.00",
        itemsCount: 2,
        consumerDoc: opts.consumerDoc ?? "",
        items: {
          create: [{ productId: produto, name: "Água 500ml", quantity: 2, unitPrice: "3.50" }],
        },
        payments: { create: [{ method: "dinheiro", amount: "7.00" }] },
      },
    });
    if (opts.pedirNota !== false)
      await em.solicitarEmissaoNaVenda(tx, {
        org,
        saleId: sale.id,
        modelo: opts.modelo ?? "65",
        actorName: "Verificador",
      });
    return sale.id;
  });
}

const fila = (saleId: string) =>
  db.fiscalEmission.findUnique({ where: { saleId } });
const docs = (saleId: string) =>
  db.fiscalDocument.count({ where: { saleId } });

/** fetch falso do Focus: responde conforme o cenário e anota as URLs. */
function focusFalso(modo: { atual: "fora" | "autoriza" | "rejeita" }, urls: string[]) {
  return (async (url: string | URL | Request) => {
    const u = String(url);
    urls.push(u);
    if (modo.atual === "fora") throw new Error("ECONNRESET (simulado)");
    const ref = decodeURIComponent(u.split("ref=")[1] ?? u.split("/v2/nfce/")[1]?.split("?")[0] ?? "");
    const body =
      modo.atual === "autoriza"
        ? {
            status: "autorizado",
            chave_nfe: `3526121122233300018165001${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}${String(Math.floor(Math.random() * 1e9)).padStart(9, "0")}`.slice(0, 44),
            numero: "77",
            serie: "1",
            protocolo: "135260000000001",
            qrcode_url: `https://www.homologacao.nfce.fazenda.sp.gov.br/qrcode?p=${ref}`,
          }
        : {
            status: "erro_autorizacao",
            mensagem_sefaz: "Rejeição 778: Informado NCM inexistente (simulado)",
          };
    return new Response(JSON.stringify(body), {
      status: modo.atual === "autoriza" ? 201 : 422,
      headers: { "Content-Type": "application/json" },
    });
  }) as unknown as typeof fetch;
}

try {
  console.log(`Banco: ${alvo}`);

  // ---------------------------------------------------------------- simulada
  const A = await novaEmpresa("a", {});
  const B = await novaEmpresa("b", {});

  console.log("\n1. Emissão automática (simulada)");
  const v1 = await vender(A.org, A.produto);
  check((await fila(v1))?.status === "pendente", "venda nasce com a nota pedida (pendente)");
  const r1 = await comEscopo(A.org, () =>
    em.processarEmissao(A.org, v1, { origem: "auto", actorName: "Caixa" }),
  );
  check(r1.ok && r1.view.status === "autorizada", "autorizada", r1.ok ? r1.view.mensagem : r1.error);
  check(r1.ok && r1.view.simulado === true, "marcada como simulada");
  const ev1 = await db.fiscalEvent.findMany({ where: { saleId: v1 }, orderBy: { createdAt: "asc" } });
  check(
    ev1.map((e) => e.tipo).join(",") === "solicitada,transmitida,autorizada",
    "histórico: solicitada → transmitida → autorizada",
    ev1.map((e) => e.tipo).join(","),
  );

  console.log("\n2. Cinco transmissões simultâneas da mesma venda");
  const v2 = await vender(A.org, A.produto);
  const paralelas = await Promise.all(
    Array.from({ length: 5 }, () =>
      comEscopo(A.org, () => em.processarEmissao(A.org, v2, { origem: "auto" })),
    ),
  );
  check(await docs(v2) === 1, "exatamente UM documento fiscal", String(await docs(v2)));
  check((await fila(v2))?.tentativas === 1, "uma única tentativa registrada", String((await fila(v2))?.tentativas));
  check(paralelas.every((p) => p.ok), "nenhuma chamada concorrente estourou erro");

  console.log("\n3. Idempotência");
  const docAntes = (await db.fiscalDocument.findUnique({ where: { saleId: v1 } }))!.id;
  const r3 = await comEscopo(A.org, () => em.processarEmissao(A.org, v1, { origem: "manual" }));
  check(r3.ok && r3.view.docId === docAntes, "chamar de novo devolve o mesmo documento");
  check(await docs(v1) === 1, "continua um documento só");

  console.log("\n8. CNPJ na nota → NF-e (55)");
  const v8 = await vender(A.org, A.produto, { consumerDoc: "11222333000181", modelo: "55" });
  const r8 = await comEscopo(A.org, () => em.processarEmissao(A.org, v8, { origem: "auto" }));
  const d8 = await db.fiscalDocument.findUnique({ where: { saleId: v8 } });
  check(r8.ok && r8.view.status === "autorizada" && d8?.modelo === "55", "emitida como NF-e modelo 55", d8?.modelo);

  console.log("\n7a. Cancelamento e reemissão (simulada)");
  const d1 = (await db.fiscalDocument.findUnique({ where: { saleId: v1 } }))!;
  const c = await comEscopo(A.org, () => cancelNfce(A.org, d1.id, "Teste de cancelamento do verificador"));
  check(c.ok, "nota cancelada", c.error);
  await comEscopo(A.org, () =>
    em.registrarCancelamentoNaFila(A.org, d1.id, "Teste de cancelamento do verificador", "Verificador"),
  );
  check((await fila(v1))?.status === "cancelada", "fila marcada como cancelada");
  const auto7 = await comEscopo(A.org, () => em.processarEmissao(A.org, v1, { origem: "auto" }));
  check(auto7.ok && auto7.view.status === "cancelada", "o automático NÃO reemite nota cancelada");
  const r7 = await comEscopo(A.org, () => em.processarEmissao(A.org, v1, { origem: "manual" }));
  const f7 = await fila(v1);
  check(r7.ok && r7.view.status === "autorizada", "reemissão manual autorizada");
  check(f7?.sequencia === 2, "sequência subiu para 2 (referência nova)", String(f7?.sequencia));
  check(
    (await db.fiscalDocumentArchive.count({ where: { saleId: v1 } })) === 1,
    "nota cancelada preservada no arquivo (5 anos)",
  );

  console.log("\n9. Isolamento entre empresas");
  const r9 = await comEscopo(B.org, () => em.processarEmissao(B.org, v2, { origem: "manual" }));
  check(!r9.ok, "empresa B não transmite venda da A", r9.ok ? "transmitiu!" : r9.error);
  const v9 = await comEscopo(B.org, () => em.getEmissionView(B.org, v2));
  check(v9 === null, "empresa B não lê o estado fiscal da A");
  const h9 = await comEscopo(B.org, () => em.getFiscalHistory(B.org, v2));
  check(h9.length === 0, "empresa B não lê o histórico da A");

  console.log("\n10. Retomada de pendente esquecida");
  const v10 = await vender(A.org, A.produto);
  await db.fiscalEmission.update({
    where: { saleId: v10 },
    data: { createdAt: new Date(Date.now() - 5 * 60_000) },
  });
  const n10 = await comEscopo(A.org, () => em.retomarPendentesDaEmpresa(A.org, 10));
  check(n10 >= 1 && (await fila(v10))?.status === "autorizada", "retomada transmitiu a pendente", String(n10));
  const global = await em.retomarPendentesGlobal(50);
  check(typeof global.processadas === "number", "retomada global roda (cron)", JSON.stringify(global));

  // ------------------------------------------------------- provedor (falso)
  const C = await novaEmpresa("c", {
    provider: "focusnfe",
    focusTokenHomologacao: "token-falso-do-verificador",
    certValidoAte: new Date(Date.now() + 200 * 864e5),
  });
  const modo = { atual: "fora" as "fora" | "autoriza" | "rejeita" };
  const urls: string[] = [];
  const fetchImpl = focusFalso(modo, urls);

  console.log("\n4. Provedor sem comunicação");
  const v4 = await vender(C.org, C.produto);
  const r4 = await comEscopo(C.org, () => em.processarEmissao(C.org, v4, { origem: "auto", fetchImpl }));
  const f4 = await fila(v4);
  check(r4.ok && r4.view.status === "erro", "status 'erro' (sem comunicação)", r4.ok ? r4.view.status : r4.error);
  check(Boolean(f4?.proximaTentativa), "reenvio automático agendado");
  check(await docs(v4) === 0, "nenhum documento criado");
  check(
    (await db.sale.count({ where: { id: v4 } })) === 1 &&
      (await db.salePayment.count({ where: { saleId: v4 } })) === 1,
    "venda e pagamento intactos (nada duplicado nem desfeito)",
  );

  console.log("\n5. Provedor volta");
  modo.atual = "autoriza";
  urls.length = 0;
  const r5 = await comEscopo(C.org, () => em.processarEmissao(C.org, v4, { origem: "auto", fetchImpl }));
  const d5 = await db.fiscalDocument.findUnique({ where: { saleId: v4 } });
  check(r5.ok && r5.view.status === "autorizada", "autorizada no reenvio", r5.ok ? r5.view.mensagem : r5.error);
  check(d5?.providerRef === v4, "mesma referência da 1ª tentativa (o provedor deduplica)", d5?.providerRef);
  check(urls.some((u) => u.includes(`ref=${encodeURIComponent(v4)}`)), "POST usou ref = id da venda");
  check(r5.ok && Boolean(r5.view.consultaUrl), "link de consulta disponível para compartilhar");

  console.log("\n6. Rejeição da SEFAZ");
  modo.atual = "rejeita";
  const v6 = await vender(C.org, C.produto);
  const r6 = await comEscopo(C.org, () => em.processarEmissao(C.org, v6, { origem: "auto", fetchImpl }));
  const f6 = await fila(v6);
  check(r6.ok && r6.view.status === "rejeitada", "status 'rejeitada'");
  check(f6?.proximaTentativa === null, "sem reenvio automático");
  check((f6?.ultimoErro ?? "").includes("778"), "motivo da SEFAZ guardado", f6?.ultimoErro);
  const auto6 = await comEscopo(C.org, () => em.processarEmissao(C.org, v6, { origem: "auto", fetchImpl }));
  check(auto6.ok && (await fila(v6))?.tentativas === 1, "o automático não insiste na rejeição");
  modo.atual = "autoriza";
  const man6 = await comEscopo(C.org, () => em.processarEmissao(C.org, v6, { origem: "manual", fetchImpl }));
  check(man6.ok && man6.view.status === "autorizada", "reenvio manual (depois de corrigir) autoriza");

  console.log("\n7b. Reemissão no provedor usa referência nova");
  const d6 = (await db.fiscalDocument.findUnique({ where: { saleId: v6 } }))!;
  await db.fiscalDocument.update({ where: { id: d6.id }, data: { status: "cancelada", dataCancel: new Date() } });
  await comEscopo(C.org, () => em.registrarCancelamentoNaFila(C.org, d6.id, "Teste de reemissão no provedor", "Verificador"));
  urls.length = 0;
  const r7b = await comEscopo(C.org, () => em.processarEmissao(C.org, v6, { origem: "manual", fetchImpl }));
  check(r7b.ok && r7b.view.status === "autorizada", "reemitida");
  check(urls.some((u) => u.includes(`ref=${encodeURIComponent(`${v6}-2`)}`)), "POST usou ref '<venda>-2'", urls[0]);

  // ---------------------------------------------- Focus real (homologação)
  if (process.argv.includes("--focus-homologacao")) {
    const token = process.env.FOCUS_NFE_TOKEN_HOMOLOGACAO;
    if (!token) {
      check(false, "FOCUS_NFE_TOKEN_HOMOLOGACAO ausente — pulei o teste real");
    } else {
      console.log("\n11. Focus NFe HOMOLOGAÇÃO (rede real, sem valor fiscal)");
      const D = await novaEmpresa("d", {
        provider: "focusnfe",
        focusTokenHomologacao: token,
        certValidoAte: new Date(Date.now() + 200 * 864e5),
      });
      const v11 = await vender(D.org, D.produto);
      const t0 = Date.now();
      const r11 = await comEscopo(D.org, () => em.processarEmissao(D.org, v11, { origem: "auto" }));
      const f11 = await fila(v11);
      console.log(`     resposta em ${Date.now() - t0} ms: ${r11.ok ? r11.view.status : r11.error} — ${f11?.ultimoErro || "(sem erro)"}`);
      check(
        r11.ok && ["autorizada", "rejeitada", "erro"].includes(r11.view.status),
        "o provedor real respondeu e a fila registrou o desfecho",
        r11.ok ? r11.view.status : r11.error,
      );
      check((await db.fiscalEvent.count({ where: { saleId: v11 } })) >= 3, "histórico registrado");
    }
  }
} catch (e) {
  falhas.push("exceção: " + (e as Error).message);
  console.log((e as Error).stack);
} finally {
  for (const id of orgs) await db.organization.delete({ where: { id } }).catch(() => {});
  // FiscalEvent não tem FK para a venda; a empresa leva tudo no cascade.
  console.log(falhas.length ? `\n${falhas.length} FALHA(S)` : "\n0 falhas");
  await db.$disconnect();
  process.exit(falhas.length ? 1 : 0);
}
