/**
 * Regras PURAS da emissão fiscal no ato da venda (D63). Sem banco, sem rede:
 * quem decide o modelo do documento, o que é falha transitória, quando tentar
 * de novo e o que o operador lê na tela.
 *
 * Por que pura: são exatamente as decisões que dão errado em silêncio — uma
 * falha de comunicação tratada como rejeição deixa a venda sem nota para
 * sempre; uma rejeição tratada como transitória martela a SEFAZ com o mesmo
 * erro a cada minuto. Testar isso sem mock de banco é o que mantém a regra
 * honesta.
 */

import { isValidCnpj } from "./cnpj";

const digits = (s: string) => (s ?? "").replace(/\D/g, "");

export type ModeloFiscal = "65" | "55";

export type EmissionStatus =
  | "pendente"
  | "processando"
  | "autorizada"
  | "rejeitada"
  | "erro"
  | "cancelada";

export const EMISSION_STATUSES: EmissionStatus[] = [
  "pendente",
  "processando",
  "autorizada",
  "rejeitada",
  "erro",
  "cancelada",
];

export function isEmissionStatus(s: string): s is EmissionStatus {
  return (EMISSION_STATUSES as string[]).includes(s);
}

/** Rótulo para o operador — o mesmo no PDV e na central. */
export const EMISSION_LABEL: Record<EmissionStatus, string> = {
  pendente: "Pendente",
  processando: "Processando",
  autorizada: "Autorizada",
  rejeitada: "Rejeitada",
  erro: "Sem comunicação",
  cancelada: "Cancelada",
};

/**
 * Qual documento a venda pede.
 *
 * Consumidor sem documento ou com CPF → NFC-e (65). Destinatário com CNPJ →
 * NF-e (55): desde jan/2026 a SEFAZ recusa NFC-e para pessoa jurídica (ver
 * `nfce-destinatario.ts`). Documento que não é CPF nem CNPJ não vira nota
 * nenhuma — vira erro que o operador corrige.
 */
export function escolherModelo(
  doc: string | null | undefined,
): { ok: true; modelo: ModeloFiscal } | { ok: false; error: string } {
  const d = digits(doc ?? "");
  if (d.length === 0 || d.length === 11) return { ok: true, modelo: "65" };
  if (d.length === 14) return { ok: true, modelo: "55" };
  return {
    ok: false,
    error:
      "O documento informado não é um CPF (11 dígitos) nem um CNPJ (14). Corrija ou emita sem identificar o consumidor.",
  };
}

/** CPF válido pelos dígitos verificadores. */
export function cpfValido(raw: string): boolean {
  const d = digits(raw);
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  const dv = (base: string, peso: number) => {
    let soma = 0;
    for (let i = 0; i < base.length; i++) soma += Number(base[i]) * (peso - i);
    const r = (soma * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return (
    dv(d.slice(0, 9), 10) === Number(d[9]) &&
    dv(d.slice(0, 10), 11) === Number(d[10])
  );
}

/**
 * Normaliza e valida o "CPF/CNPJ na nota" digitado no caixa. Vazio é válido
 * (consumidor não identificado). Devolve só dígitos para gravar.
 */
export function normalizarDocConsumidor(
  raw: string | null | undefined,
): { ok: true; doc: string } | { ok: false; error: string } {
  const d = digits(raw ?? "");
  if (!d) return { ok: true, doc: "" };
  if (d.length === 11)
    return cpfValido(d)
      ? { ok: true, doc: d }
      : { ok: false, error: "CPF inválido — confira os dígitos." };
  if (d.length === 14)
    return isValidCnpj(d)
      ? { ok: true, doc: d }
      : { ok: false, error: "CNPJ inválido — confira os dígitos." };
  return {
    ok: false,
    error: "Informe um CPF (11 dígitos) ou CNPJ (14 dígitos), ou deixe em branco.",
  };
}

/**
 * O documento que vai na nota: o digitado no caixa tem precedência sobre o
 * cadastro do cliente (o cliente pode ter pedido a nota em outro CPF).
 */
export function docDaNota(
  consumerDoc: string | null | undefined,
  customerDoc: string | null | undefined,
): string {
  return digits(consumerDoc ?? "") || digits(customerDoc ?? "");
}

/**
 * Natureza da falha, para decidir o próximo passo:
 *
 *  - `transitoria`: provedor/SEFAZ fora, tempo esgotado, ainda processando.
 *    A venda está correta; tentar de novo sozinho é o certo.
 *  - `acao`: rejeição da SEFAZ ou cadastro incompleto. Repetir dá o mesmo
 *    erro — alguém precisa corrigir algo antes.
 */
export type NaturezaFalha = "transitoria" | "acao";

export interface ResultadoEmissao {
  ok: boolean;
  /** Preenchido pelo emissor quando sabe que a falha é transitória. */
  retry?: boolean;
  error?: string;
}

export function classificarFalha(r: ResultadoEmissao): NaturezaFalha {
  return r.retry ? "transitoria" : "acao";
}

/** Status que a fila assume depois de uma tentativa que não autorizou. */
export function statusAposFalha(natureza: NaturezaFalha): EmissionStatus {
  return natureza === "acao" ? "rejeitada" : "erro";
}

/**
 * Espera entre tentativas automáticas, em minutos. Começa curto (a queda
 * típica da SEFAZ dura minutos) e abre para não martelar o provedor.
 */
const ESPERAS_MIN = [1, 2, 5, 15, 30, 60, 120, 240];
export const MAX_TENTATIVAS_AUTOMATICAS = ESPERAS_MIN.length;

/**
 * Quando tentar de novo. `null` = não tentar sozinho (rejeição, ou esgotou as
 * tentativas automáticas — aí só o botão "Reenviar").
 */
export function proximaTentativaEm(
  natureza: NaturezaFalha,
  tentativas: number,
  agora: Date = new Date(),
): Date | null {
  if (natureza === "acao") return null;
  if (tentativas >= MAX_TENTATIVAS_AUTOMATICAS) return null;
  const min = ESPERAS_MIN[Math.max(0, tentativas - 1)] ?? 240;
  return new Date(agora.getTime() + min * 60_000);
}

/** Trava de processamento vencida: a função que pegou a linha morreu. */
export const LOCK_TTL_MS = 2 * 60_000;

export function travaVencida(
  lockedAt: Date | null | undefined,
  agora: Date = new Date(),
): boolean {
  return !lockedAt || agora.getTime() - lockedAt.getTime() > LOCK_TTL_MS;
}

/**
 * Pode transmitir agora? `manual` libera a rejeitada (o operador corrigiu o
 * cadastro e mandou de novo); o automático nunca reenvia rejeição sozinho.
 */
export function podeProcessar(
  status: string,
  origem: "auto" | "manual",
): boolean {
  if (status === "pendente" || status === "erro") return true;
  if (status === "rejeitada" || status === "cancelada")
    return origem === "manual";
  return false;
}

/**
 * Referência idempotente enviada ao provedor. A 1ª emissão usa o id da venda
 * (compatível com tudo o que já foi emitido); reemissões depois de um
 * cancelamento ganham sufixo, porque a ref antiga continua existindo no
 * provedor como "cancelada".
 */
export function refDoProvedor(saleId: string, sequencia: number): string {
  return sequencia <= 1 ? saleId : `${saleId}-${sequencia}`;
}

/** Texto curto para o operador, no PDV, depois da tentativa. */
export function mensagemParaOperador(
  status: EmissionStatus,
  modelo: ModeloFiscal,
  numero?: number | null,
  erro?: string,
): string {
  const doc = modelo === "55" ? "NF-e" : "NFC-e";
  switch (status) {
    case "autorizada":
      return `${doc}${numero ? ` nº ${numero}` : ""} autorizada.`;
    case "processando":
      return `${doc} em processamento na SEFAZ.`;
    case "pendente":
      return `${doc} na fila de emissão.`;
    case "erro":
      return `Sem comunicação com a SEFAZ. A ${doc} será reenviada automaticamente — a venda está registrada.`;
    case "rejeitada":
      return `${doc} não emitida: ${erro || "rejeitada"}`;
    case "cancelada":
      return `${doc} cancelada.`;
  }
}
