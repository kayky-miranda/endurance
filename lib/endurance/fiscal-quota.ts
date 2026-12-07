import "server-only";
import { prisma } from "@/lib/db";
import { logger } from "@/lib/logger";
import { FISCAL_DOC_OVERAGE, planFiscalDocs } from "./billing";
import { entitlementsDaOrganizacao } from "./plan-store";
import { resolvePlanContext } from "./plan-limits";

/**
 * Cota de documentos fiscais do plano.
 *
 * POR QUE NÃO BLOQUEIA, ao contrário dos créditos de IA.
 *
 * Crédito de IA esgotado tira um recurso acessório: o cliente segue vendendo.
 * Documento fiscal barrado tira a venda — sem NFC-e o comerciante não entrega
 * a mercadoria, e numa loja de bairro isso é a fila parada no caixa. O
 * prejuízo dele seria muito maior que o nosso, e o nosso é de centavos por
 * documento.
 *
 * Então a cota aqui MEDE e COBRA, não impede. O excedente vira linha de
 * cobrança no fim do ciclo, ao preço de `FISCAL_DOC_OVERAGE`, que fica acima
 * do custo no provedor.
 *
 * O QUE CONTA. Apenas o que gera custo: emissão por provedor real, em
 * ambiente de produção. Simulação não transmite nada, e homologação é
 * ambiente de teste — cobrar o cliente por ensaiar seria cobrar por aprender
 * a usar o sistema.
 *
 * CANCELAMENTO NÃO DEVOLVE. O provedor já transmitiu a nota; cancelar é um
 * segundo documento, não um estorno. Devolver a unidade aqui faria a nossa
 * conta divergir da fatura que vamos receber.
 */

export interface FiscalDocBalance {
  /** Teto do ciclo. -1 = sem teto. */
  included: number;
  used: number;
  /** Quanto ainda cabe na cota. Zero quando já estourou. */
  remaining: number;
  /** Documentos além da cota, já contados. */
  overage: number;
  /** Valor do excedente em BRL, para a fatura e para a tela. */
  overageAmount: number;
  /**
   * Preço unitário do excedente em BRL, lido da versão de plano contratada.
   *
   * A tela precisa dizer o preço ao cliente, e dizer o preço da constante
   * enquanto a fatura cobra o da versão seria mentir por desatenção.
   */
  overageUnitAmount: number;
  unlimited: boolean;
  /** Quando o contador zera. */
  resetsAt: Date;
  /** A janela venceu e o contador ainda não foi zerado no banco. */
  windowExpired: boolean;
}

const WINDOW_MS = 30 * 86_400_000;
const janelaAtual = () => new Date(Date.now() - WINDOW_MS);

/** Arredonda para centavos — o excedente vai para uma fatura. */
const centavos = (n: number) => Math.round(n * 100) / 100;

/**
 * Saldo do ciclo. Serve à tela e à fatura, então não esconde o excedente:
 * cobrança que aparece só no boleto vira contestação.
 */
export async function getFiscalDocBalance(
  orgId: string,
): Promise<FiscalDocBalance> {
  // Teto e preço do excedente vêm da VERSÃO contratada; o catálogo TypeScript
  // é o degrau de trás. É o mesmo lugar de onde a fatura lê — antes a cota lia
  // o catálogo pelo nome do plano e a fatura lia a versão, e as duas podiam
  // discordar sobre quantos documentos o cliente tinha direito.
  const ent = await entitlementsDaOrganizacao(orgId);
  const ctx = await resolvePlanContext(orgId);
  const included = ent?.fiscalDocs ?? planFiscalDocs(ctx.plan);
  const precoExcedente = ent
    ? ent.fiscalOverageCents / 100
    : FISCAL_DOC_OVERAGE;
  const unlimited = included === -1;

  const sub = await prisma.subscription.findUnique({
    where: { organizationId: orgId },
    select: { fiscalDocsUsed: true, fiscalDocsSince: true },
  });

  const since = sub?.fiscalDocsSince ?? new Date();
  const expired = Date.now() - since.getTime() >= WINDOW_MS;
  const used = expired ? 0 : (sub?.fiscalDocsUsed ?? 0);
  const resetsAt = new Date(
    (expired ? Date.now() : since.getTime()) + WINDOW_MS,
  );
  const overage = unlimited ? 0 : Math.max(0, used - included);

  return {
    included,
    used,
    remaining: unlimited
      ? Number.POSITIVE_INFINITY
      : Math.max(0, included - used),
    overage,
    overageAmount: centavos(overage * precoExcedente),
    overageUnitAmount: precoExcedente,
    unlimited,
    resetsAt,
    windowExpired: expired,
  };
}

/** Só conta o que custa: provedor real transmitindo em produção. */
export function documentoCusta(provider: string, ambiente: string): boolean {
  return provider !== "" && provider !== "simulado" && ambiente === "1";
}

export interface RegistroResult {
  /** Quantos documentos o ciclo já acumulou depois deste. */
  used: number;
  /** Passou da cota com este documento. */
  excedeu: boolean;
  /** Mensagem para a tela quando vale avisar. Vazia quando não vale. */
  aviso: string;
}

/**
 * Conta um documento transmitido. Nunca lança e nunca bloqueia.
 *
 * É chamado DEPOIS da emissão confirmada, e por isso não pode derrubar o
 * fluxo: a nota já existe na SEFAZ, e falhar aqui só perderia a contagem.
 * Em caso de erro, registra e segue.
 */
export async function registrarDocumentoFiscal(
  orgId: string,
  plano: string,
): Promise<RegistroResult> {
  // Degrau de trás primeiro, porque ele não faz consulta: se a leitura da
  // versão falhar, a contagem continua acontecendo com o teto do catálogo. A
  // nota já está na SEFAZ — perder a contagem é pior que contar com o teto
  // antigo.
  let included = planFiscalDocs(plano);
  let precoExcedente = FISCAL_DOC_OVERAGE;

  try {
    const ent = await entitlementsDaOrganizacao(orgId);
    if (ent) {
      included = ent.fiscalDocs;
      precoExcedente = ent.fiscalOverageCents / 100;
    }
  } catch (e) {
    logger.exception("Cota fiscal: falha ao ler a versão do plano", e, {
      orgId,
    });
  }
  const unlimited = included === -1;

  try {
    // Virada preguiçosa da janela, condicionada no `where` para que duas
    // emissões simultâneas não reiniciem o ciclo duas vezes.
    const virada = await prisma.subscription.updateMany({
      where: { organizationId: orgId, fiscalDocsSince: { lt: janelaAtual() } },
      data: { fiscalDocsUsed: 1, fiscalDocsSince: new Date() },
    });

    let used: number;
    if (virada.count > 0) {
      used = 1;
    } else {
      // Incremento atômico: nada de ler-somar-gravar, que perde contagem
      // quando duas vendas saem no mesmo instante.
      const sub = await prisma.subscription.update({
        where: { organizationId: orgId },
        data: { fiscalDocsUsed: { increment: 1 } },
        select: { fiscalDocsUsed: true },
      });
      used = sub.fiscalDocsUsed;
    }

    if (unlimited) return { used, excedeu: false, aviso: "" };

    const excedeu = used > included;
    return {
      used,
      excedeu,
      aviso: montarAviso(used, included, precoExcedente),
    };
  } catch (e) {
    // A nota está emitida. Perder a contagem é ruim para a nossa fatura, não
    // para o cliente — então vira log, não erro na tela dele.
    logger.exception("Cota fiscal: falha ao contar documento", e, { orgId });
    return { used: 0, excedeu: false, aviso: "" };
  }
}

/**
 * Avisa perto do limite e depois dele. Silencioso no meio do caminho: aviso
 * que aparece sempre deixa de ser aviso.
 */
function montarAviso(
  used: number,
  included: number,
  precoExcedente: number,
): string {
  if (included <= 0) return "";
  if (used > included) {
    const extras = used - included;
    const valor = centavos(extras * precoExcedente).toLocaleString(
      "pt-BR",
      { style: "currency", currency: "BRL" },
    );
    return `Você passou dos ${included} documentos fiscais do plano neste ciclo. Os ${extras} adicionais serão cobrados: ${valor}.`;
  }
  const restam = included - used;
  if (restam === 0)
    return `Este foi o último dos ${included} documentos fiscais do ciclo. Os próximos serão cobrados à parte.`;
  if (restam <= Math.max(10, Math.round(included * 0.1)))
    return `Restam ${restam} documentos fiscais no seu plano neste ciclo.`;
  return "";
}
