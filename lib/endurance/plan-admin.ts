import "server-only";

/**
 * Escrita do catálogo comercial — o lado administrativo do `plan-store`.
 *
 * O objetivo da tarefa é poder reprecificar sem deploy. O risco de conceder
 * isso é mudar o preço de quem já é cliente por engano, e esse risco não é
 * abstrato: era literalmente impossível antes (o preço morava num arquivo
 * TypeScript revisado em pull request) e passa a ser possível a partir daqui.
 *
 * Por isso a regra central: **versão em vigor não se edita**. Reprecificar é
 * criar uma versão nova, com data de início, que vale para contrato NOVO.
 * Quem já assinou continua apontando para a versão que assinou — é a mesma
 * garantia que o `plan-store` dá na leitura, só que agora defendida também na
 * escrita.
 *
 * Só é editável o RASCUNHO: versão com início no futuro e sem nenhuma
 * assinatura apontando para ela. Fora disso, a resposta é "crie outra versão".
 *
 * ── Por que `prismaAdmin` e não `prisma`
 *
 * `Subscription` e `Invoice` estão sob RLS. O administrador de plataforma
 * tem sessão, e `getSession` carimba o escopo na organização DELE — então um
 * `subscription.groupBy` pelo client normal contaria apenas os contratos da
 * própria organização do administrador e mostraria "0 assinaturas" em todos os
 * planos, sem erro nenhum. Decidir publicar ou aposentar um plano olhando um
 * zero falso é pior que não ter a tela.
 *
 * O preço disto é que o isolamento aqui não é garantido pelo banco: é o
 * `where` e a guarda de `platform-admin`. É o mesmo trato que cron e webhook
 * já fazem, e vale pelo mesmo motivo — este código atravessa empresas de
 * propósito. Nenhuma consulta deste módulo recebe id de organização de fora.
 */

import { prismaAdmin as prisma } from "@/lib/db";
import type { Prisma } from "@prisma/client";
import type { EstrategiaPreco } from "./billing-engine";
import {
  validarDados,
  avisosDosDados,
  situacaoDaVersao,
  versaoEditavel,
  ESTRATEGIAS,
  type DadosDaVersao,
  type Resultado,
  type VersaoParaAdmin,
} from "./plan-rules";

// Reexporta as regras puras: quem já importava daqui continua funcionando, e
// o painel (componente de cliente) importa direto de `plan-rules`.
export {
  validarDados,
  avisosDosDados,
  situacaoDaVersao,
  versaoEditavel,
} from "./plan-rules";
export type {
  DadosDaVersao,
  SituacaoDaVersao,
  Resultado,
  VersaoParaAdmin,
} from "./plan-rules";

export interface ConferenciaDeExcedente {
  /** Impede salvar: cobrar isto dá prejuízo em cada nota. */
  erro?: string;
  /** Deixa salvar, mas a margem é fina. */
  aviso?: string;
}

/**
 * Confronta o excedente cobrado com o custo no fornecedor fiscal.
 *
 * Trava verificável em vez de disciplina: sem isto, o painel permite cadastrar
 * excedente de R$ 0,10 contra um custo de R$ 0,125 e cada nota emitida acima
 * da franquia passa a dar prejuízo — silenciosamente, porque nada no sistema
 * compara as duas pontas.
 *
 * Abaixo do CUSTO é erro. Entre o custo e o mínimo saudável (2×) é aviso: pode
 * ser uma decisão comercial deliberada, e o painel não deve decidir no lugar
 * de quem vende.
 *
 * Sem contrato cadastrado não há com o que comparar — devolve vazio em vez de
 * inventar um piso.
 */
export async function conferirExcedente(
  fiscalOverageCents: number,
  provider = "focusnfe",
): Promise<ConferenciaDeExcedente> {
  const contrato = await contratoVigente(provider);
  if (!contrato) return {};

  const custo = millicentsParaCents(contrato.custoExcedenteMillicents);
  const minimo = precoMinimoExcedenteCents(contrato.custoExcedenteMillicents);
  const brl = (c: number) => `R$ ${(c / 100).toFixed(2).replace(".", ",")}`;

  if (fiscalOverageCents < custo)
    return {
      erro:
        `Excedente de ${brl(fiscalOverageCents)} fica abaixo do custo de ` +
        `${brl(custo)} por documento no ${contrato.provider}: cada nota ` +
        `acima da franquia daria prejuízo.`,
    };
  if (fiscalOverageCents < minimo)
    return {
      aviso:
        `Excedente de ${brl(fiscalOverageCents)} cobre o custo de ` +
        `${brl(custo)} mas fica abaixo da margem mínima de ${brl(minimo)}.`,
    };
  return {};
}
import {
  contratoVigente,
  millicentsParaCents,
  precoMinimoExcedenteCents,
} from "./fiscal-supplier";


function paraDados(v: {
  estrategia: string;
  mensalidadeCents: number;
  percentualBps: number;
  tetoCents: number;
  seats: number;
  extraSeatCents: number | null;
  aiCredits: number;
  fiscalDocs: number;
  fiscalOverageCents: number;
  adds: string[];
  highlights: string[];
  notes: string;
}): DadosDaVersao {
  return {
    estrategia: (ESTRATEGIAS.includes(v.estrategia as EstrategiaPreco)
      ? v.estrategia
      : "FIXED") as EstrategiaPreco,
    mensalidadeCents: v.mensalidadeCents,
    percentualBps: v.percentualBps,
    tetoCents: v.tetoCents,
    seats: v.seats,
    extraSeatCents: v.extraSeatCents,
    aiCredits: v.aiCredits,
    fiscalDocs: v.fiscalDocs,
    fiscalOverageCents: v.fiscalOverageCents,
    adds: v.adds,
    highlights: v.highlights,
    notes: v.notes,
  };
}

export interface PlanoParaAdmin {
  id: string;
  name: string;
  description: string;
  rank: number;
  featured: boolean;
  contactSales: boolean;
  status: string;
  /** Assinaturas no plano, somando todas as versões. */
  contratos: number;
  versoes: VersaoParaAdmin[];
}

/**
 * Catálogo inteiro para a tela: planos, versões e contagem de contratos.
 *
 * ── Por que a contagem NÃO usa `_count: { subscriptions: true }`
 *
 * A relação `Plan.subscriptions` passa por `Subscription.planRefId`, e nada
 * no sistema preenche esse campo — contratação, troca de plano e seed todos
 * gravam `Subscription.plan` (o slug), que é o que `condicoesDaAssinatura`
 * lê para cobrar. Pelo `_count` da relação o painel mostrava
 * **"0 assinatura(s)" em todos os planos**, inclusive no Professional, que
 * tinha duas organizações. Encontrado na verificação no navegador, no
 * staging.
 *
 * É pior que um número errado: é o número que alguém olha antes de aposentar
 * um plano. Conta-se pelo slug, que é a verdade da cobrança.
 */
export async function listarPlanosAdmin(): Promise<PlanoParaAdmin[]> {
  const planos = await prisma.plan.findMany({
    orderBy: [{ rank: "asc" }, { id: "asc" }],
    include: { versions: { orderBy: { version: "desc" } } },
  });

  // Duas agregações, não uma por plano nem uma por versão.
  const [porVersao, porPlano] = await Promise.all([
    prisma.subscription.groupBy({ by: ["planVersionId"], _count: { _all: true } }),
    prisma.subscription.groupBy({ by: ["plan"], _count: { _all: true } }),
  ]).then(([v, p]) => {
    const mv = new Map<string, number>();
    for (const g of v)
      if (g.planVersionId) mv.set(g.planVersionId, g._count._all);
    const mp = new Map<string, number>();
    for (const g of p) mp.set(g.plan, g._count._all);
    return [mv, mp] as const;
  });

  return planos.map((p) => ({
    id: p.id,
    name: p.name,
    description: p.description,
    rank: p.rank,
    featured: p.featured,
    contactSales: p.contactSales,
    status: p.status,
    contratos: porPlano.get(p.id) ?? 0,
    versoes: p.versions.map((v) => ({
      id: v.id,
      planId: v.planId,
      version: v.version,
      effectiveFrom: v.effectiveFrom,
      effectiveTo: v.effectiveTo,
      dados: paraDados(v),
      contratos: porVersao.get(v.id) ?? 0,
    })),
  }));
}

const SLUG = /^[a-z][a-z0-9-]{1,30}$/;
const STATUS_DE_PLANO = ["active", "legacy", "draft"];

/**
 * Cria um plano vazio, em `draft`, sem nenhuma versão.
 *
 * Nasce invisível ao cliente de propósito: um plano sem versão não tem preço,
 * e `planosPublicados` o devolveria com lista de versões vazia. Publicar é um
 * segundo ato, depois de a primeira versão existir.
 */
export async function criarPlano(entrada: {
  id: string;
  name: string;
  description?: string;
  rank?: number;
}): Promise<Resultado<{ id: string }>> {
  const id = entrada.id.trim().toLowerCase();
  if (!SLUG.test(id))
    return {
      ok: false,
      error:
        "Identificador do plano: minúsculas, números e hífen, começando por letra.",
    };
  if (!entrada.name.trim())
    return { ok: false, error: "Nome do plano é obrigatório." };

  const existe = await prisma.plan.findUnique({ where: { id } });
  if (existe) return { ok: false, error: `Já existe um plano "${id}".` };

  await prisma.plan.create({
    data: {
      id,
      name: entrada.name.trim(),
      description: entrada.description?.trim() ?? "",
      rank: entrada.rank ?? 0,
      status: "draft",
    },
  });
  return { ok: true, valor: { id }, avisos: [] };
}

/**
 * Cria a próxima versão de um plano e encerra a anterior na mesma data.
 *
 * `aPartirDe` no futuro gera um RASCUNHO, que é a única coisa editável depois
 * de salva — é o caminho recomendado para reajuste: cadastra, revisa na tela,
 * e entra em vigor na data.
 *
 * A anterior é encerrada com `effectiveTo = aPartirDe`, não com a data de hoje:
 * `versaoVigente` resolve por intervalo, e deixar uma lacuna entre as duas faz
 * um contrato novo nascer sem versão nenhuma e cair no catálogo TypeScript —
 * que é como o Flex vira "Teste, grátis". Sem sobreposição e sem lacuna.
 *
 * Tudo numa transação: a versão nova e o encerramento da anterior são um
 * único fato comercial, e aplicar metade deixaria duas versões vigentes ao
 * mesmo tempo.
 */
export async function novaVersao(
  planId: string,
  dados: DadosDaVersao,
  opts: { aPartirDe?: Date } = {},
): Promise<Resultado<{ id: string; version: number }>> {
  const erro = validarDados(dados);
  if (erro) return { ok: false, error: erro };

  const plano = await prisma.plan.findUnique({ where: { id: planId } });
  if (!plano) return { ok: false, error: `Plano "${planId}" não existe.` };

  const agora = new Date();
  const aPartirDe = opts.aPartirDe ?? agora;

  const conferencia = await conferirExcedente(dados.fiscalOverageCents);
  if (conferencia.erro) return { ok: false, error: conferencia.erro };

  const avisos = [...avisosDosDados(dados)];
  if (conferencia.aviso) avisos.push(conferencia.aviso);

  const ultima = await prisma.planVersion.findFirst({
    where: { planId },
    orderBy: { version: "desc" },
    select: { id: true, version: true, effectiveFrom: true },
  });

  if (ultima && aPartirDe <= ultima.effectiveFrom)
    return {
      ok: false,
      error:
        `A versão ${ultima.version} começa em ` +
        `${ultima.effectiveFrom.toISOString().slice(0, 10)}: a nova tem de ` +
        `começar depois disso.`,
    };

  const version = (ultima?.version ?? 0) + 1;

  try {
    const criada = await prisma.$transaction(async (tx) => {
      if (ultima)
        await tx.planVersion.update({
          where: { id: ultima.id },
          data: { effectiveTo: aPartirDe },
        });
      return tx.planVersion.create({
        data: {
          planId,
          version,
          effectiveFrom: aPartirDe,
          effectiveTo: null,
          ...dados,
        },
        select: { id: true, version: true },
      });
    });
    return { ok: true, valor: criada, avisos };
  } catch (e) {
    // O índice único (planId, version) é a trava real contra dois
    // administradores criando a mesma versão ao mesmo tempo. A checagem acima
    // é conveniência de mensagem; esta é a garantia.
    if ((e as Prisma.PrismaClientKnownRequestError)?.code === "P2002")
      return {
        ok: false,
        error:
          `A versão ${version} acabou de ser criada por outra pessoa. ` +
          `Recarregue a tela.`,
      };
    throw e;
  }
}

/**
 * Altera um rascunho no lugar. Recusa qualquer versão vigente ou encerrada.
 *
 * A verificação é refeita AQUI, contra o banco, e não confiada à tela: a
 * mesma versão pode ter entrado em vigor entre o carregamento do formulário e
 * o envio, e nesse intervalo a edição deixou de ser legítima.
 */
export async function editarVersao(
  planVersionId: string,
  dados: DadosDaVersao,
): Promise<Resultado<{ id: string }>> {
  const erro = validarDados(dados);
  if (erro) return { ok: false, error: erro };

  const v = await prisma.planVersion.findUnique({
    where: { id: planVersionId },
    select: {
      id: true,
      effectiveFrom: true,
      effectiveTo: true,
      _count: { select: { subscriptions: true } },
    },
  });
  if (!v) return { ok: false, error: "Versão não encontrada." };

  const pode = versaoEditavel(
    {
      effectiveFrom: v.effectiveFrom,
      effectiveTo: v.effectiveTo,
      contratos: v._count.subscriptions,
    },
    new Date(),
  );
  if (!pode.editavel) return { ok: false, error: pode.motivo };

  const conferencia = await conferirExcedente(dados.fiscalOverageCents);
  if (conferencia.erro) return { ok: false, error: conferencia.erro };

  const avisos = [...avisosDosDados(dados)];
  if (conferencia.aviso) avisos.push(conferencia.aviso);

  await prisma.planVersion.update({ where: { id: v.id }, data: { ...dados } });
  return { ok: true, valor: { id: v.id }, avisos };
}

/**
 * Muda o status comercial do plano.
 *
 * `active` exige uma versão vigente: publicar um plano sem preço o colocaria
 * na tabela de preços para ser contratado, e o contrato nasceria sem
 * `planVersionId` — o cliente entraria no plano e seria faturado pelo catálogo
 * TypeScript, que para Flex/Growth/Scale significa R$ 0.
 *
 * Nunca exclui: `legacy` mantém o contrato de quem já assinou e tira o plano da
 * vitrine. Apagar um plano com assinatura apontando para ele quebraria a
 * leitura do preço de um cliente em produção.
 */
export async function alterarStatusDoPlano(
  planId: string,
  status: string,
): Promise<Resultado<{ status: string }>> {
  if (!STATUS_DE_PLANO.includes(status))
    return { ok: false, error: "Status inválido." };

  const plano = await prisma.plan.findUnique({ where: { id: planId } });
  if (!plano) return { ok: false, error: `Plano "${planId}" não existe.` };

  // Pelo slug, não pela relação: ver o cabeçalho de `listarPlanosAdmin`.
  const assinantes = await prisma.subscription.count({
    where: { plan: planId },
  });

  const avisos: string[] = [];

  if (status === "active") {
    const agora = new Date();
    const vigente = await prisma.planVersion.findFirst({
      where: {
        planId,
        effectiveFrom: { lte: agora },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: agora } }],
      },
      select: { id: true },
    });
    if (!vigente)
      return {
        ok: false,
        error:
          "Plano sem versão vigente não pode ser publicado: o contrato " +
          "nasceria sem preço.",
      };
  }

  if (status === "draft" && assinantes > 0)
    avisos.push(
      `${assinantes} assinatura(s) seguem neste plano e ` +
        `continuam sendo faturadas normalmente.`,
    );

  await prisma.plan.update({ where: { id: planId }, data: { status } });
  return { ok: true, valor: { status }, avisos };
}

/** Dados cadastrais do plano (não o preço — isso é versão). */
export async function editarPlano(
  planId: string,
  entrada: {
    name: string;
    description?: string;
    rank?: number;
    featured?: boolean;
    contactSales?: boolean;
  },
): Promise<Resultado<{ id: string }>> {
  if (!entrada.name.trim())
    return { ok: false, error: "Nome do plano é obrigatório." };
  const plano = await prisma.plan.findUnique({ where: { id: planId } });
  if (!plano) return { ok: false, error: `Plano "${planId}" não existe.` };

  await prisma.plan.update({
    where: { id: planId },
    data: {
      name: entrada.name.trim(),
      description: entrada.description?.trim() ?? plano.description,
      rank: entrada.rank ?? plano.rank,
      featured: entrada.featured ?? plano.featured,
      contactSales: entrada.contactSales ?? plano.contactSales,
    },
  });
  return { ok: true, valor: { id: planId }, avisos: [] };
}
