/**
 * O que a tela de assinatura diz sobre o meio de pagamento.
 *
 * O cadastro exige cartão antes do teste e promete quatro coisas: cartão
 * exigido, 7 dias grátis, data da primeira cobrança e "cancelar no teste não
 * custa nada". Depois do cadastro, porém, a tela de assinatura não mostrava
 * nada disso — o cliente não via qual cartão ficou guardado nem quando seria
 * cobrado. Este módulo é puro para que o texto seja testado sem renderizar.
 */

export interface CartaoNaAssinatura {
  temCartao: boolean;
  cardBrand: string;
  cardLast4: string;
  primeiraCobrancaEm: string | null;
  status: string;
}

export interface TextoDoCartao {
  /** "Visa final 4242", "Cartão final 4242", "Cartão cadastrado" ou "Nenhum cartão cadastrado". */
  titulo: string;
  /** Primeira cobrança ainda por vir, ou null. */
  primeiraCobranca: string | null;
  /** Lembrete do teste: cancelar antes da data não cobra nada. */
  avisoDoTeste: string | null;
}

const BANDEIRAS: Record<string, string> = {
  VISA: "Visa",
  MASTERCARD: "Mastercard",
  ELO: "Elo",
  AMEX: "American Express",
  HIPERCARD: "Hipercard",
  DINERS: "Diners",
  DISCOVER: "Discover",
  JCB: "JCB",
};

export function nomeDaBandeira(brand: string): string {
  const b = brand.trim();
  if (!b) return "Cartão";
  return BANDEIRAS[b.toUpperCase()] ?? b;
}

export function dataCurta(iso: string): string {
  return new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "America/Sao_Paulo",
  }).format(new Date(iso));
}

export function textoDoCartao(
  c: CartaoNaAssinatura,
  agora: Date = new Date(),
): TextoDoCartao {
  if (!c.temCartao)
    return { titulo: "Nenhum cartão cadastrado", primeiraCobranca: null, avisoDoTeste: null };

  const fim = c.cardLast4.replace(/\D/g, "").slice(-4);
  const titulo = fim
    ? `${nomeDaBandeira(c.cardBrand)} final ${fim}`
    : "Cartão cadastrado";

  // Só fala da primeira cobrança enquanto ela está no futuro: depois dela, o
  // que vale é a data de renovação que a tela já mostra.
  const futura =
    c.primeiraCobrancaEm && new Date(c.primeiraCobrancaEm).getTime() > agora.getTime()
      ? c.primeiraCobrancaEm
      : null;
  const primeiraCobranca = futura ? `Primeira cobrança em ${dataCurta(futura)}` : null;
  const avisoDoTeste =
    futura && c.status === "trialing"
      ? `Cancelando antes de ${dataCurta(futura)}, nada é cobrado.`
      : null;

  return { titulo, primeiraCobranca, avisoDoTeste };
}
