/**
 * Busca de novo o XML de nota autorizada cuja cópia legal não existe aqui.
 *
 * ──────────────────────────────────────────────────────────────────────────
 * O DEFEITO QUE ISTO FECHA
 * ──────────────────────────────────────────────────────────────────────────
 *
 * Guardar o XML da NFC-e é obrigação de 5 anos. A captura na emissão é
 * best-effort, e tem de ser: quando o download roda, a nota JÁ está autorizada
 * na SEFAZ. Recusar a venda porque o arquivo não baixou não desfaz o documento
 * — só prejudica o cliente duas vezes.
 *
 * O errado era o que vinha depois do best-effort: nada. O endereço do XML no
 * provedor (`r.xmlUrl`) era usado uma vez e **descartado junto com a resposta**.
 * Então um documento que falhasse o download ficava sem cópia E sem como
 * buscá-la: a única pista era uma linha de aviso no log. Em cinco anos, nada.
 *
 * Agora o endereço é gravado em `FiscalDocument.xmlUrlProvider` e este script
 * volta para buscar.
 *
 * ──────────────────────────────────────────────────────────────────────────
 * O QUE ELE NÃO FAZ
 * ──────────────────────────────────────────────────────────────────────────
 *
 * Não sobrescreve XML existente — só preenche o que está vazio. Não apaga, não
 * cancela, não reemite, não toca em nenhum documento cuja cópia já exista.
 *
 * E não aceita qualquer coisa que o provedor devolva: o texto baixado tem de
 * conter a CHAVE DE ACESSO daquele documento. Sem essa conferência, uma página
 * de erro que comece com `<` seria gravada como cópia legal — um arquivo que
 * parece guardado e não serve numa fiscalização.
 *
 * Uso:
 *   npx tsx --conditions=react-server --env-file=.env scripts/recapturar-xml-fiscal.mts
 *   npx tsx --conditions=react-server --env-file=.env scripts/recapturar-xml-fiscal.mts --aplicar
 */
import { PrismaClient } from "@prisma/client";
import {
  fetchXmlContent,
  separarPorRecuperabilidade,
  xmlConfereComDocumento,
  type DocumentoSemCopia,
} from "../lib/endurance/fiscal-xml.ts";

const prisma = new PrismaClient();
const aplicar = process.argv.includes("--aplicar");
const say = (s = "") => console.log(s);

async function main() {
  say(aplicar ? "═══ APLICANDO ═══" : "═══ SIMULAÇÃO (nada será escrito) ═══");
  say("");

  const [total, comCopia] = await Promise.all([
    prisma.fiscalDocument.count({ where: { status: "autorizada" } }),
    prisma.fiscalDocument.count({
      where: { status: "autorizada", NOT: { xml: "" } },
    }),
  ]);

  const docs = (await prisma.fiscalDocument.findMany({
    where: { status: "autorizada", xml: "" },
    select: {
      id: true,
      organizationId: true,
      chave: true,
      numero: true,
      dataEmissao: true,
      provider: true,
      xmlUrlProvider: true,
    },
    orderBy: { dataEmissao: "asc" },
  })) as DocumentoSemCopia[];

  say(`documentos autorizados : ${total}`);
  say(`com cópia legal do XML : ${comCopia}`);
  say(`SEM cópia              : ${docs.length}`);
  say("");

  if (docs.length === 0) {
    say("OK: todo documento autorizado tem sua cópia do XML.");
    return;
  }

  const { recuperaveis, semEndereco } = separarPorRecuperabilidade(docs);

  if (semEndereco.length > 0) {
    say(`${semEndereco.length} documento(s) SEM ENDEREÇO para tentar:`);
    for (const d of semEndereco) {
      say(
        `  !  nº ${d.numero} · chave ${d.chave} · ${d.dataEmissao.toISOString().slice(0, 10)}` +
          `${d.provider ? ` · ${d.provider}` : " · emissão simulada"}`,
      );
    }
    say("");
    say("  Esses foram emitidos antes de o endereço ser gravado, ou em modo");
    say("  simulado. Se forem reais, só o painel do provedor resolve — baixe o");
    say("  XML por lá e suba pelo painel administrativo.");
    say("");
  }

  if (recuperaveis.length === 0) {
    say(`FALHOU: ${semEndereco.length} sem cópia e nenhum recuperável por aqui.`);
    process.exitCode = 1;
    return;
  }

  let ok = 0;
  let naoBaixou = 0;
  let naoConfere = 0;

  for (const d of recuperaveis) {
    const rotulo = `nº ${d.numero} · chave ${d.chave.slice(0, 12)}…`;
    const xml = await fetchXmlContent(d.xmlUrlProvider);

    if (!xml) {
      naoBaixou++;
      say(`  ✗  ${rotulo} :: provedor não devolveu o arquivo`);
      continue;
    }
    if (!xmlConfereComDocumento(xml, d.chave)) {
      naoConfere++;
      say(
        `  ✗  ${rotulo} :: baixou ${xml.length} bytes, mas a chave de acesso ` +
          `não está no conteúdo — NÃO gravei`,
      );
      continue;
    }

    if (aplicar) {
      // `xml: ""` na condição é a trava: se outra execução (ou a emissão) tiver
      // preenchido a cópia nesse meio-tempo, este update não encontra a linha e
      // não sobrescreve nada.
      const r = await prisma.fiscalDocument.updateMany({
        where: { id: d.id, xml: "" },
        data: { xml },
      });
      if (r.count === 0) {
        say(`  ·  ${rotulo} :: outra execução já gravou — pulei`);
        continue;
      }
    }
    ok++;
    say(`  ✓  ${rotulo} :: ${xml.length} bytes, chave confere`);
  }

  say("");
  say(
    `${ok} recuperado(s) · ${naoBaixou} sem resposta do provedor · ` +
      `${naoConfere} conteúdo não confere · ${semEndereco.length} sem endereço`,
  );
  if (!aplicar && ok > 0) {
    say("");
    say("Simulação: nada foi gravado. Para aplicar, repita com --aplicar.");
  }
  if (naoBaixou + naoConfere + semEndereco.length > 0) process.exitCode = 1;
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
