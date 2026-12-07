/**
 * Busca, de forma best-effort, o conteúdo do XML autorizado a partir da URL
 * que o provedor (ex.: Focus NFe) devolve na emissão. Guardar o XML é
 * obrigação legal (5 anos), então capturamos uma cópia própria assim que a
 * nota é autorizada.
 *
 * Best-effort: se a URL exigir autenticação, expirar ou cair, retorna "" sem
 * derrubar a emissão — a nota já está autorizada na SEFAZ; o XML pode ser
 * recuperado depois pelo `xmlUrl` do provedor. (O download autenticado direto
 * pelo provedor é uma melhoria futura.)
 *
 * `fetchImpl` é injetável para testes sem rede.
 */
export async function fetchXmlContent(
  url: string | undefined | null,
  opts: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<string> {
  if (!url) return "";
  const fetchImpl = opts.fetchImpl ?? fetch;
  try {
    const res = await fetchImpl(url, {
      signal: AbortSignal.timeout(opts.timeoutMs ?? 8000),
    });
    if (!res.ok) return "";
    const text = await res.text();
    // Sanidade: precisa parecer XML (evita guardar uma página de erro HTML/JSON).
    return text.trimStart().startsWith("<?xml") ||
      text.trimStart().startsWith("<")
      ? text
      : "";
  } catch {
    return "";
  }
}

/**
 * Documentos autorizados cuja cópia legal do XML não existe do nosso lado.
 *
 * É a pergunta que ninguém conseguia fazer. A captura do XML na emissão é
 * best-effort — e tem de ser: a nota já está autorizada na SEFAZ quando o
 * download acontece, e recusar a venda porque o arquivo não baixou não desfaz
 * o documento, só prejudica o cliente duas vezes. O que estava errado era o
 * silêncio depois: nada contava quantos documentos ficaram sem cópia, e nada
 * tentava de novo.
 *
 * `xmlUrlProvider` vazio significa que não há nem endereço para tentar — esses
 * precisam ser buscados no painel do provedor, à mão. Por isso vêm separados.
 */
export interface DocumentoSemCopia {
  id: string;
  organizationId: string;
  chave: string;
  numero: number;
  dataEmissao: Date;
  provider: string;
  xmlUrlProvider: string;
}

export function separarPorRecuperabilidade(docs: DocumentoSemCopia[]): {
  recuperaveis: DocumentoSemCopia[];
  semEndereco: DocumentoSemCopia[];
} {
  return {
    recuperaveis: docs.filter((d) => d.xmlUrlProvider !== ""),
    semEndereco: docs.filter((d) => d.xmlUrlProvider === ""),
  };
}

/**
 * Confere se o texto baixado é plausivelmente o XML DAQUELE documento.
 *
 * Sem isto, uma página de erro do provedor que comece com `<` passaria o teste
 * de `fetchXmlContent` e seria gravada como cópia legal — um arquivo que parece
 * guardado e não serve para nada numa fiscalização. A chave de acesso é o
 * identificador único do documento e tem de estar no XML autorizado.
 */
export function xmlConfereComDocumento(xml: string, chave: string): boolean {
  if (!xml || !chave) return false;
  return xml.includes(chave);
}
