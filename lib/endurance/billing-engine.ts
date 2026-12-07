/**
 * Motor de precificação — aritmética da cobrança, sem banco e sem efeitos.
 *
 * TUDO EM CENTAVOS INTEIROS. Não existe `number` com vírgula aqui dentro.
 * Meio por cento de R$ 20.000 em ponto flutuante dá 100.00000000000001, e um
 * centavo de erro por ciclo vira divergência com a contabilidade do cliente.
 * O arredondamento acontece UMA vez, no ponto onde o percentual é aplicado, e
 * é meio-para-cima — a mesma regra que a nota fiscal usa.
 *
 * Percentuais vão em BASE POINTS (1 bp = 0,01%), também inteiros: 0,5% = 50.
 * Guardar "0.005" num campo decimal convidaria o mesmo erro de volta.
 *
 * O módulo é puro de propósito: é o único lugar do sistema onde um engano
 * cobra errado de todo mundo ao mesmo tempo, então precisa ser testável sem
 * banco, sem relógio e sem rede.
 */

/** Estratégias que a Entrega 1 precisa. As demais entram quando houver uso. */
export type EstrategiaPreco =
  /** Só mensalidade. */
  | "FIXED"
  /** Mensalidade + percentual sobre vendas, com teto. */
  | "HYBRID"
  /** Sem mensalidade; só consumo. */
  | "USAGE_BASED";

export interface CondicoesComerciais {
  estrategia: EstrategiaPreco;
  /** Mensalidade, em centavos. */
  mensalidadeCents: number;
  /** Percentual sobre vendas elegíveis, em base points. 50 = 0,5%. */
  percentualBps: number;
  /**
   * Teto da ASSINATURA PRINCIPAL, em centavos. 0 = sem teto.
   *
   * O teto limita mensalidade + percentual, e nada além disso. Excedentes e
   * adicionais ficam de fora por decisão comercial: se entrassem, um cliente
   * no teto passaria a consumir documento fiscal de graça, e cada documento
   * custa dinheiro no fornecedor.
   */
  tetoCents: number;
}

export interface Assinatura {
  fixoCents: number;
  variavelCents: number;
  /** Antes do teto. */
  subtotalCents: number;
  tetoAplicado: boolean;
  /** Depois do teto. É o que entra na fatura como assinatura. */
  totalCents: number;
}

/** Multiplicação percentual com arredondamento meio-para-cima, em inteiros. */
export function aplicarBps(baseCents: number, bps: number): number {
  if (baseCents <= 0 || bps <= 0) return 0;
  // +5000 antes da divisão por 10000 é o meio-para-cima sem passar por float.
  return Math.floor((baseCents * bps + 5000) / 10_000);
}

/**
 * Assinatura principal do ciclo.
 *
 * `vendasElegiveisCents` já deve vir líquido de cancelamentos e devoluções —
 * quem decide o que é elegível é o medidor de vendas, não este módulo. Aqui
 * só entra o número final, para a regra de preço ficar auditável sozinha.
 */
export function calcularAssinatura(
  c: CondicoesComerciais,
  vendasElegiveisCents: number,
): Assinatura {
  const fixoCents = c.estrategia === "USAGE_BASED" ? 0 : c.mensalidadeCents;
  const variavelCents =
    c.estrategia === "HYBRID"
      ? aplicarBps(Math.max(0, vendasElegiveisCents), c.percentualBps)
      : 0;

  const subtotalCents = fixoCents + variavelCents;
  const temTeto = c.tetoCents > 0;
  const tetoAplicado = temTeto && subtotalCents > c.tetoCents;

  return {
    fixoCents,
    variavelCents,
    subtotalCents,
    tetoAplicado,
    totalCents: tetoAplicado ? c.tetoCents : subtotalCents,
  };
}

/** Uma franquia e o que passou dela. */
export interface Franquia {
  /** Nome do recurso, para a linha da fatura. */
  recurso: string;
  incluido: number;
  consumido: number;
  /** Preço unitário do excedente, em centavos. */
  precoUnitarioCents: number;
}

export interface LinhaExcedente {
  recurso: string;
  quantidade: number;
  precoUnitarioCents: number;
  totalCents: number;
}

/** Excedente de uma franquia. Sem consumo acima do teto, não gera linha. */
export function calcularExcedente(f: Franquia): LinhaExcedente | null {
  // incluido negativo = sem teto (mesma convenção das cotas existentes).
  if (f.incluido < 0) return null;
  const quantidade = Math.max(0, f.consumido - f.incluido);
  if (quantidade === 0) return null;
  return {
    recurso: f.recurso,
    quantidade,
    precoUnitarioCents: f.precoUnitarioCents,
    totalCents: quantidade * f.precoUnitarioCents,
  };
}

export interface ItemAvulso {
  descricao: string;
  totalCents: number;
}

export interface Fatura {
  assinatura: Assinatura;
  excedentes: LinhaExcedente[];
  adicionais: ItemAvulso[];
  /** Ajustes auditáveis: crédito de devolução, correção de ciclo anterior. */
  ajustes: ItemAvulso[];
  descontos: ItemAvulso[];
  totalCents: number;
}

/**
 * Fatura do ciclo.
 *
 *   total = assinatura + excedentes + adicionais + ajustes − descontos
 *
 * Ajuste entra com sinal: crédito ao cliente é negativo. Desconto entra
 * positivo e é subtraído — são campos distintos porque significam coisas
 * distintas na conversa com o cliente, mesmo somando igual.
 *
 * O total nunca fica negativo: crédito maior que a fatura vira zero aqui e
 * sobra para o ciclo seguinte, que é tratado por quem chama. Fatura negativa
 * não existe no Asaas.
 */
export function montarFatura(params: {
  condicoes: CondicoesComerciais;
  vendasElegiveisCents: number;
  franquias?: Franquia[];
  adicionais?: ItemAvulso[];
  ajustes?: ItemAvulso[];
  descontos?: ItemAvulso[];
}): Fatura {
  const assinatura = calcularAssinatura(
    params.condicoes,
    params.vendasElegiveisCents,
  );

  const excedentes = (params.franquias ?? [])
    .map(calcularExcedente)
    .filter((l): l is LinhaExcedente => l !== null);

  const adicionais = params.adicionais ?? [];
  const ajustes = params.ajustes ?? [];
  const descontos = params.descontos ?? [];

  const soma = (itens: { totalCents: number }[]) =>
    itens.reduce((t, i) => t + i.totalCents, 0);

  const bruto =
    assinatura.totalCents +
    soma(excedentes) +
    soma(adicionais) +
    soma(ajustes) -
    soma(descontos);

  return {
    assinatura,
    excedentes,
    adicionais,
    ajustes,
    descontos,
    totalCents: Math.max(0, bruto),
  };
}

/**
 * Custo do ENDURANCE no fornecedor fiscal — outra conta, outro bolso.
 *
 * A franquia do fornecedor é COMPARTILHADA entre todos os clientes, enquanto
 * a franquia do plano é individual. Um cliente ainda ter documentos inclusos
 * não significa que sobra saldo no contrato com o fornecedor; é por isso que
 * esta função existe separada de `calcularExcedente`.
 */
export function custoFornecedorFiscal(params: {
  mensalidadeCents: number;
  franquiaDocumentos: number;
  documentosConsumidos: number;
  /** Custo do excedente por documento, em centavos. Aceita fração de centavo. */
  custoExcedenteCents: number;
}): { excedentes: number; excedenteCents: number; totalCents: number } {
  const excedentes = Math.max(
    0,
    params.documentosConsumidos - params.franquiaDocumentos,
  );
  const excedenteCents = Math.round(excedentes * params.custoExcedenteCents);
  return {
    excedentes,
    excedenteCents,
    totalCents: params.mensalidadeCents + excedenteCents,
  };
}

/** Converte reais para centavos sem passar por ponto flutuante na borda. */
export function reaisParaCents(valor: string | number): number {
  const s = typeof valor === "number" ? valor.toFixed(2) : valor.trim();
  const neg = s.startsWith("-");
  const [inteira, decimal = ""] = s.replace(/^-/, "").replace(",", ".").split(".");
  const centavos = Number(`${inteira || "0"}${(decimal + "00").slice(0, 2)}`);
  return neg ? -centavos : centavos;
}

/**
 * Centavos para exibição em reais.
 *
 * Só para TELA. O `Intl` devolve espaço indivisível (U+00A0) entre "R$" e o
 * número — tipograficamente correto, porque impede o símbolo de quebrar para
 * a linha de cima, mas não é o que uma comparação de string ou uma planilha
 * espera. Para arquivo, CSV ou payload, use os centavos inteiros.
 */
export function centsParaBRL(cents: number): string {
  return (cents / 100).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
}

/** O mesmo texto com espaço comum — para CSV, assunto de e-mail e teste. */
export function centsParaBRLSimples(cents: number): string {
  return centsParaBRL(cents).replace(/ /g, " ");
}
