import "server-only";

/**
 * Adaptador da DISTRIBUIÇÃO DE DF-e no Focus NFe (D65): documentos que OUTRAS
 * empresas emitiram contra o CNPJ do cliente — o oposto da emissão.
 *
 * Endpoints (doc.focusnfe.com.br, consultados em 10/12/2026):
 *   GET  /v2/nfes_recebidas?cnpj=&versao=   lista (100 por vez) + X-Max-Version
 *   GET  /v2/nfes_recebidas/{chave}.xml     XML completo (após ciência)
 *   POST /v2/nfes_recebidas/{chave}/manifesto  { tipo, justificativa? }
 *   GET  /v2/ctes_recebidas?cnpj=&versao=   lista de CT-e
 *   GET  /v2/ctes_recebidas/{chave}.xml
 * Autenticação: Basic, token como usuário e senha vazia. Limite: 100
 * requisições/min por token (429 acima disso).
 *
 * `fetch` injetável: testes e verificadores rodam sem rede.
 */

export type TipoManifestacao =
  | "ciencia"
  | "confirmacao"
  | "desconhecimento"
  | "nao_realizada";

export interface NfeRecebidaResumo {
  chave: string;
  emitenteNome: string;
  emitenteDoc: string;
  valorTotal: number;
  dataEmissao: Date | null;
  situacao: "autorizada" | "cancelada" | "denegada";
  manifestacao: string;
  completa: boolean;
  versao: number;
  dataCancelamento: Date | null;
}

export interface CteRecebidoResumo {
  chave: string;
  emitenteNome: string;
  emitenteDoc: string;
  valorTotal: number;
  dataEmissao: Date | null;
  situacao: "autorizada" | "cancelada" | "denegada";
  versao: number;
}

export type DfeErro = {
  ok: false;
  /** Vale tentar de novo depois (rede, 429, 5xx)? */
  transitorio: boolean;
  status: number;
  mensagem: string;
};

export type DfeLista<T> =
  | { ok: true; itens: T[]; maxVersao: number; total: number }
  | DfeErro;

export interface FocusDfeDeps {
  token: string;
  baseUrl: string;
  fetchImpl?: typeof fetch;
}

const digits = (s: unknown) => String(s ?? "").replace(/\D/g, "");
const data = (s: unknown): Date | null => {
  if (!s) return null;
  const d = new Date(String(s));
  return Number.isNaN(d.getTime()) ? null : d;
};
const situacao = (s: unknown): "autorizada" | "cancelada" | "denegada" => {
  const v = String(s ?? "").toLowerCase();
  if (v.startsWith("cancel")) return "cancelada";
  if (v.startsWith("deneg")) return "denegada";
  return "autorizada";
};

/** 4xx (exceto 408/429) é recusa: repetir dá o mesmo erro. */
export function erroTransitorio(status: number): boolean {
  return status === 0 || status === 408 || status === 429 || status >= 500;
}

function mensagemDe(body: unknown, status: number): string {
  const b = (body ?? {}) as { mensagem?: string; erros?: { mensagem?: string }[] };
  return (
    b.mensagem ||
    b.erros?.map((e) => e.mensagem).filter(Boolean).join("; ") ||
    `Provedor fiscal respondeu HTTP ${status}.`
  );
}

export function createFocusDfe(deps: FocusDfeDeps) {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const base = deps.baseUrl.replace(/\/$/, "");
  const auth = "Basic " + Buffer.from(`${deps.token}:`).toString("base64");

  async function req(
    method: string,
    path: string,
    body?: unknown,
    accept = "application/json",
  ): Promise<{ ok: true; res: Response } | DfeErro> {
    try {
      const res = await fetchImpl(`${base}${path}`, {
        method,
        headers: {
          Authorization: auth,
          Accept: accept,
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!res.ok) {
        let parsed: unknown = {};
        try {
          parsed = await res.json();
        } catch {
          /* corpo vazio/não JSON */
        }
        return {
          ok: false,
          transitorio: erroTransitorio(res.status),
          status: res.status,
          mensagem: mensagemDe(parsed, res.status),
        };
      }
      return { ok: true, res };
    } catch (e) {
      return {
        ok: false,
        transitorio: true,
        status: 0,
        mensagem: `Sem comunicação com o provedor fiscal: ${(e as Error)?.message ?? e}`,
      };
    }
  }

  async function lista<T>(
    path: string,
    cnpj: string,
    versao: number,
    map: (r: Record<string, unknown>) => T,
  ): Promise<DfeLista<T>> {
    const q = `?cnpj=${digits(cnpj)}${versao > 0 ? `&versao=${versao}` : ""}`;
    const r = await req("GET", `${path}${q}`);
    if (!r.ok) return r;
    let arr: Record<string, unknown>[] = [];
    try {
      const j = await r.res.json();
      arr = Array.isArray(j) ? j : [];
    } catch {
      arr = [];
    }
    const itens = arr.map(map);
    const header = Number(r.res.headers.get("X-Max-Version") ?? NaN);
    const maxVersao = Number.isFinite(header)
      ? header
      : itens.reduce((m, i) => Math.max(m, (i as { versao?: number }).versao ?? 0), versao);
    return {
      ok: true,
      itens,
      maxVersao: Math.max(maxVersao, versao),
      total: Number(r.res.headers.get("X-Total-Count") ?? itens.length) || itens.length,
    };
  }

  return {
    listarNfes(cnpj: string, versao: number): Promise<DfeLista<NfeRecebidaResumo>> {
      return lista("/v2/nfes_recebidas", cnpj, versao, (r) => ({
        chave: digits(r.chave_nfe).slice(0, 44),
        emitenteNome: String(r.nome_emitente ?? "").slice(0, 160),
        emitenteDoc: digits(r.documento_emitente),
        valorTotal: Number(r.valor_total) || 0,
        dataEmissao: data(r.data_emissao),
        situacao: situacao(r.situacao),
        manifestacao: String(r.manifestacao_destinatario ?? "").replace(/^nulo$/, ""),
        completa: r.nfe_completa === true || r.nfe_completa === "true",
        versao: Number(r.versao) || 0,
        dataCancelamento: data(r.data_cancelamento),
      }));
    },

    listarCtes(cnpj: string, versao: number): Promise<DfeLista<CteRecebidoResumo>> {
      return lista("/v2/ctes_recebidas", cnpj, versao, (r) => ({
        chave: digits(r.chave_cte).slice(0, 44),
        emitenteNome: String(r.nome_emitente ?? "").slice(0, 160),
        emitenteDoc: digits(r.documento_emitente),
        valorTotal: Number(r.valor_total) || 0,
        dataEmissao: data(r.data_emissao),
        situacao: situacao(r.situacao),
        versao: Number(r.versao) || 0,
      }));
    },

    async baixarXml(
      tipo: "nfe" | "cte",
      chave: string,
    ): Promise<{ ok: true; xml: string } | DfeErro> {
      const path = tipo === "nfe" ? "/v2/nfes_recebidas" : "/v2/ctes_recebidas";
      const r = await req("GET", `${path}/${digits(chave)}.xml`, undefined, "application/xml");
      if (!r.ok) return r;
      const xml = await r.res.text();
      if (!/<(nfeProc|NFe|cteProc|CTe)\b/i.test(xml))
        return { ok: false, transitorio: false, status: 200, mensagem: "O provedor não devolveu um XML fiscal." };
      return { ok: true, xml };
    },

    async manifestar(
      chave: string,
      tipo: TipoManifestacao,
      justificativa?: string,
    ): Promise<{ ok: true; protocolo: string; mensagem: string } | DfeErro> {
      const body: Record<string, string> = { tipo };
      if (tipo === "nao_realizada") body.justificativa = (justificativa ?? "").slice(0, 255);
      const r = await req("POST", `/v2/nfes_recebidas/${digits(chave)}/manifesto`, body);
      if (!r.ok) return r;
      const j = (await r.res.json().catch(() => ({}))) as {
        status?: string;
        status_sefaz?: string;
        mensagem_sefaz?: string;
        protocolo?: string;
      };
      // 573 = evento duplicado (a mesma manifestação já registrada): é sucesso
      // do ponto de vista do cliente — o estado desejado já vale.
      if (j.status === "erro" && j.status_sefaz !== "573")
        return {
          ok: false,
          transitorio: false,
          status: 200,
          mensagem: j.mensagem_sefaz || "A SEFAZ recusou a manifestação.",
        };
      return { ok: true, protocolo: j.protocolo ?? "", mensagem: j.mensagem_sefaz ?? "" };
    },
  };
}

export type FocusDfe = ReturnType<typeof createFocusDfe>;
