import "server-only";
import crypto from "crypto";
import { icmsCodigo } from "./tax-defaults";
import { nfceQrUrl } from "./nfce-qr-urls";
import { dhEmiBrasilia } from "./fiscal-datetime";

/**
 * Camada fiscal — NFC-e (Nota Fiscal de Consumidor Eletrônica, modelo 65).
 *
 * O que é REAL aqui (segue o layout oficial da SEFAZ / NT 2015.002):
 *  - Chave de acesso de 44 dígitos + dígito verificador (módulo 11).
 *  - QR Code versão 2.00 "online" com hash SHA-1 sobre o CSC.
 *  - XML estruturado conforme o leiaute 4.00 (infNFe: ide/emit/det/total/pag).
 *
 * O que é SIMULADO (exige certificado digital A1/A3 + webservice da SEFAZ, que
 * não temos no protótipo): a assinatura digital XML-DSig e a autorização real.
 * Geramos um protocolo e marcamos como autorizada. A arquitetura está pronta
 * para plugar um provedor (ex.: Focus NFe, NFe.io, PlugNotas) trocando só a
 * função de transmissão.
 */

// Códigos de UF do IBGE (cUF) — usados no início da chave de acesso.
const UF_CODE: Record<string, string> = {
  RO: "11",
  AC: "12",
  AM: "13",
  RR: "14",
  PA: "15",
  AP: "16",
  TO: "17",
  MA: "21",
  PI: "22",
  CE: "23",
  RN: "24",
  PB: "25",
  PE: "26",
  AL: "27",
  SE: "28",
  BA: "29",
  MG: "31",
  ES: "32",
  RJ: "33",
  SP: "35",
  PR: "41",
  SC: "42",
  RS: "43",
  MS: "50",
  MT: "51",
  GO: "52",
  DF: "53",
};

const onlyDigits = (s: string) => (s ?? "").replace(/\D/g, "");
const pad = (v: string | number, n: number) =>
  String(v).replace(/\D/g, "").padStart(n, "0").slice(-n);

/** Dígito verificador da chave de acesso (módulo 11, pesos 2..9 cíclicos). */
export function chaveDV(chave43: string): string {
  let peso = 2;
  let soma = 0;
  for (let i = chave43.length - 1; i >= 0; i--) {
    soma += Number(chave43[i]) * peso;
    peso = peso === 9 ? 2 : peso + 1;
  }
  const resto = soma % 11;
  const dv = 11 - resto;
  return String(dv >= 10 ? 0 : dv);
}

export interface AccessKeyParts {
  uf: string;
  cnpj: string;
  modelo: string; // "65"
  serie: number;
  numero: number;
  emissao: Date;
  tpEmis?: string; // 1 = normal
  cNF?: string; // código numérico (8 díg.)
}

/** Monta a chave de acesso de 44 dígitos (43 + DV). */
export function buildAccessKey(p: AccessKeyParts): string {
  const cUF = UF_CODE[p.uf] ?? "35";
  const aamm =
    String(p.emissao.getFullYear()).slice(-2) +
    pad(p.emissao.getMonth() + 1, 2);
  const cnpj = pad(p.cnpj || "0", 14);
  const mod = pad(p.modelo || "65", 2);
  const serie = pad(p.serie, 3);
  const nNF = pad(p.numero, 9);
  const tpEmis = pad(p.tpEmis ?? "1", 1);
  const cNF = pad(p.cNF ?? randomCNF(), 8);
  const base = `${cUF}${aamm}${cnpj}${mod}${serie}${nNF}${tpEmis}${cNF}`;
  return base + chaveDV(base);
}

export function randomCNF(): string {
  return pad(crypto.randomInt(0, 100_000_000), 8);
}

export function formatChave(chave: string): string {
  return (chave.match(/.{1,4}/g) ?? [chave]).join(" ");
}

/**
 * QR Code NFC-e versão 2.00 (modo online). O hash é SHA-1 sobre a string de
 * parâmetros concatenada ao CSC, conforme NT 2015.002.
 *   p = chNFe|2|tpAmb|cIdToken|cHashQRCode
 */
export function buildQrCode(opts: {
  chave: string;
  uf: string;
  ambiente: string; // 1 | 2
  cscId: string;
  csc: string;
}): string {
  const dados = `${opts.chave}|2|${opts.ambiente}|${pad(opts.cscId, 6)}`;
  const hash = crypto
    .createHash("sha1")
    .update(dados + (opts.csc ?? ""))
    .digest("hex")
    .toUpperCase();

  // O endereço varia por UF **e por ambiente**: antes a tabela tinha 5 estados
  // e ignorava o ambiente, então uma nota de produção em SP levava o consumidor
  // à consulta de HOMOLOGAÇÃO — onde a nota dele não existe. E os outros 22
  // estados caíam num domínio de exemplo que não existe.
  const url = nfceQrUrl(opts.uf, opts.ambiente);
  // Sem endereço conhecido não inventamos um: um QR que aponta para o lugar
  // errado é pior do que um QR ausente — o consumidor confere, não acha a nota
  // e conclui que ela é falsa. O DANFE trata a string vazia omitindo o código.
  if (!url) return "";
  return `${url}?p=${dados}|${hash}`;
}

/** Protocolo de autorização simulado (UF + ano + 13 dígitos). */
export function buildProtocolo(uf: string, emissao: Date): string {
  const cUF = UF_CODE[uf] ?? "35";
  const ano = emissao.getFullYear();
  const seq = pad(crypto.randomInt(0, 1_000_000_000_000), 12);
  return `${cUF}${ano}${seq}`;
}

const esc = (s: string) =>
  (s ?? "").replace(/[<>&"']/g, (c) =>
    c === "<"
      ? "&lt;"
      : c === ">"
        ? "&gt;"
        : c === "&"
          ? "&amp;"
          : c === '"'
            ? "&quot;"
            : "&apos;",
  );
const num = (n: number, d = 2) => n.toFixed(d);

const PAG_TPAG: Record<string, string> = {
  dinheiro: "01",
  credito: "03",
  prazo: "05",
  debito: "04",
  pix: "17",
};

export interface XmlInput {
  chave: string;
  ambiente: string;
  serie: number;
  numero: number;
  emissao: Date;
  emit: {
    cnpj: string;
    razaoSocial: string;
    nomeFantasia: string;
    ie: string;
    crt: string;
    uf: string;
    municipio: string;
    cMun: string;
  };
  /**
   * Códigos tributários da empresa. Opcional para não quebrar chamadas
   * antigas — ausente, cai no padrão de Simples Nacional.
   */
  tributacao?: {
    cfopPadrao: string;
    icmsOrigem: string;
    csosn: string;
    cstIcms: string;
  };
  dest?: { nome: string; doc: string } | null;
  itens: {
    nome: string;
    quantidade: number;
    valorUnit: number;
    codigo: string;
  }[];
  subtotal: number;
  desconto: number;
  total: number;
  pagamentos: { metodo: string; valor: number }[];
}

/** XML da NFC-e (leiaute 4.00, simplificado e não assinado — demonstração). */
export function buildNfceXml(i: XmlInput): string {
  const cUF = UF_CODE[i.emit.uf] ?? "35";
  // Tributação da EMPRESA. O bloco de ICMS muda de ESTRUTURA conforme o regime:
  // Simples usa <ICMSSN102> com <CSOSN>; Regime Normal usa <ICMS00> com <CST>.
  // O XML fixava o do Simples, então a simulação de uma empresa de Lucro
  // Presumido saía num leiaute que a SEFAZ recusaria em produção — e a
  // homologação passava a ensinar o formato errado.
  const cfop = i.tributacao?.cfopPadrao || "5102";
  const origem = i.tributacao?.icmsOrigem || "0";
  const { tipo, codigo } = icmsCodigo(i.emit.crt || "1", {
    csosn: i.tributacao?.csosn || "102",
    cstIcms: i.tributacao?.cstIcms || "00",
  });
  const grupo = tipo === "csosn" ? `ICMSSN${codigo}` : `ICMS${codigo}`;
  const tag = tipo === "csosn" ? "CSOSN" : "CST";
  const icmsBloco =
    `<ICMS><${grupo}><orig>${esc(origem)}</orig>` +
    `<${tag}>${esc(codigo)}</${tag}></${grupo}></ICMS>`;
  const id = i.chave;
  const dh = dhEmiBrasilia(i.emissao);
  const det = i.itens
    .map((it, idx) => {
      const vProd = it.quantidade * it.valorUnit;
      return `    <det nItem="${idx + 1}">
      <prod>
        <cProd>${esc(it.codigo || String(idx + 1))}</cProd>
        <xProd>${esc(it.nome)}</xProd>
        <CFOP>${esc(cfop)}</CFOP>
        <uCom>UN</uCom>
        <qCom>${num(it.quantidade, 4)}</qCom>
        <vUnCom>${num(it.valorUnit, 2)}</vUnCom>
        <vProd>${num(vProd, 2)}</vProd>
        <indTot>1</indTot>
      </prod>
      <imposto>
        ${icmsBloco}
      </imposto>
    </det>`;
    })
    .join("\n");
  const pag = i.pagamentos
    .map(
      (p) =>
        `      <detPag><tPag>${PAG_TPAG[p.metodo] ?? "99"}</tPag><vPag>${num(p.valor, 2)}</vPag></detPag>`,
    )
    .join("\n");
  const dest = i.dest?.doc
    ? `    <dest><CPF>${onlyDigits(i.dest.doc)}</CPF><xNome>${esc(i.dest.nome)}</xNome></dest>\n`
    : "";

  return `<?xml version="1.0" encoding="UTF-8"?>
<NFe xmlns="http://www.portalfiscal.inf.br/nfe">
  <infNFe versao="4.00" Id="NFe${id}">
    <ide>
      <cUF>${cUF}</cUF>
      <natOp>Venda ao consumidor</natOp>
      <mod>65</mod>
      <serie>${i.serie}</serie>
      <nNF>${i.numero}</nNF>
      <dhEmi>${dh}</dhEmi>
      <tpNF>1</tpNF>
      <idDest>1</idDest>
      <cMunFG>${esc(i.emit.cMun || "3509502")}</cMunFG>
      <tpImp>4</tpImp>
      <tpEmis>1</tpEmis>
      <tpAmb>${i.ambiente}</tpAmb>
      <finNFe>1</finNFe>
      <indFinal>1</indFinal>
      <indPres>1</indPres>
    </ide>
    <emit>
      <CNPJ>${onlyDigits(i.emit.cnpj)}</CNPJ>
      <xNome>${esc(i.emit.razaoSocial)}</xNome>
      <xFant>${esc(i.emit.nomeFantasia)}</xFant>
      <enderEmit>
        <xMun>${esc(i.emit.municipio)}</xMun>
        <UF>${esc(i.emit.uf)}</UF>
      </enderEmit>
      <IE>${onlyDigits(i.emit.ie)}</IE>
      <CRT>${esc(i.emit.crt)}</CRT>
    </emit>
${dest}    <detalhes>
${det}
    </detalhes>
    <total>
      <ICMSTot>
        <vProd>${num(i.subtotal, 2)}</vProd>
        <vDesc>${num(i.desconto, 2)}</vDesc>
        <vNF>${num(i.total, 2)}</vNF>
      </ICMSTot>
    </total>
    <pag>
${pag}
    </pag>
  </infNFe>
</NFe>`;
}
