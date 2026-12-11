import { Prisma, PrismaClient } from "@prisma/client";
import {
  escopoAtual,
  dentroDaTransacao,
  rlsLigado,
  SQL_SET_ESCOPO,
  escopoDoRequest,
} from "./db-rls";

/**
 * Exclusão lógica global: Product, Customer e Supplier têm `deletedAt` e são
 * "apagados" marcando a data (o histórico — vendas, movimentações, pedidos —
 * continua íntegro). A extensão abaixo injeta `deletedAt: null` em toda
 * leitura desses modelos, para nenhuma listagem/busca vazar registro apagado.
 *
 * Para consultar apagados de propósito (ex.: auditoria/restauração), passe
 * `deletedAt` explicitamente no where — a extensão não sobrescreve.
 */
const SOFT_DELETE_MODELS = new Set([
  "Product",
  "Customer",
  "Supplier",
  "ClinicalNote",
  "MealPlan",
  "Anamnese",
  "WorkoutPlan",
  "Prescription",
  "Certificate",
  "DocumentTemplate",
  "LabExam",
]);

/**
 * URL do papel restrito (endurance_app, sem BYPASSRLS).
 *
 * A DATABASE_URL continua sendo a do papel dono — é onde `prisma migrate` e
 * as ferramentas esperam encontrá-la, e é o que os caminhos que atravessam
 * empresas de propósito usam. Ligar o RLS é acrescentar uma URL, não trocar a
 * que já existe.
 *
 * Se DB_RLS=on sem a URL, o processo morre no boot. O outro caminho seria cair
 * de volta na conexão dono, e aí o app rodaria SEM isolamento achando que tem —
 * exatamente a falha silenciosa que o RLS existe para eliminar.
 */
function urlRestrita(): string {
  const u = process.env.DATABASE_URL_RLS;
  if (!u)
    throw new Error(
      "DB_RLS=on exige DATABASE_URL_RLS (papel endurance_app). Sem ela o app " +
        "voltaria a conectar como dono, que tem BYPASSRLS — rodaria sem " +
        "isolamento nenhum achando que está protegido.",
    );
  return u;
}

/**
 * Diagnóstico de desempenho: `DB_LATENCIA_SIMULADA_MS=110` faz cada consulta
 * esperar esse tempo antes de rodar — reproduz, numa máquina perto do banco, a
 * distância que a produção paga (função em Washington, banco em São Paulo:
 * ~115 ms por ida e volta). Serve para medir antes/depois no regime real.
 * Sem a variável (o normal, e sempre na Vercel), não existe.
 */
const latenciaSimulada = Number(process.env.DB_LATENCIA_SIMULADA_MS ?? 0);
const comLatenciaSimulada = Prisma.defineExtension({
  query: {
    async $allOperations({ args, query }) {
      await new Promise((r) => setTimeout(r, latenciaSimulada));
      return query(args);
    },
  },
});

/** Operações de leitura em lote — onde venda cancelada deixa de contar. */
const LEITURAS_EM_LOTE = new Set([
  "findMany",
  "findFirst",
  "count",
  "aggregate",
  "groupBy",
]);

/** Extensão do soft-delete, compartilhada pelo client do app e pelo do dono. */
const softDelete = Prisma.defineExtension({
  query: {
    $allModels: {
      async $allOperations({ model, operation, args, query }) {
        if (
          model &&
          SOFT_DELETE_MODELS.has(model) &&
          (operation === "findMany" ||
            operation === "findFirst" ||
            operation === "count" ||
            operation === "aggregate" ||
            operation === "groupBy" ||
            operation === "updateMany")
        ) {
          const a = args as { where?: Record<string, unknown> };
          if (!a.where || !("deletedAt" in a.where))
            a.where = { ...(a.where ?? {}), deletedAt: null };
        }
        // VENDA CANCELADA (D64): a linha fica para auditoria, mas não conta.
        // Mesma ideia do soft delete, para as LEITURAS EM LOTE de vendas,
        // itens e pagamentos — relatórios, caixa, medição da cobrança, painéis.
        // Leitura por id/token (findUnique) não é filtrada: recibo, nota e a
        // idempotência do PDV precisam achar a venda mesmo cancelada.
        // Para incluir canceladas de propósito: `canceledAt` no where (vendas)
        // ou `sale: { canceledAt: ... }` (itens/pagamentos).
        if (model && LEITURAS_EM_LOTE.has(operation)) {
          const a = args as { where?: Record<string, unknown> };
          if (model === "Sale") {
            if (!a.where || !("canceledAt" in a.where))
              a.where = { ...(a.where ?? {}), canceledAt: null };
          } else if (model === "SaleItem" || model === "SalePayment") {
            const sale = (a.where?.sale ?? {}) as Record<string, unknown>;
            if (!("canceledAt" in sale))
              a.where = {
                ...(a.where ?? {}),
                sale: { ...sale, canceledAt: null },
              };
          }
        }
        return query(args);
      },
    },
  },
});

/**
 * Diagnóstico de desempenho: `DB_QUERY_LOG=1` imprime cada consulta com a
 * duração, para contar quantas um request faz e quantas vêm em sequência.
 * Desligado (o normal), não registra nada e não custa nada.
 */
const logDeConsultas = process.env.DB_QUERY_LOG === "1";

function comLogDeConsultas(c: PrismaClient): PrismaClient {
  if (logDeConsultas)
    (
      c as unknown as {
        $on: (e: string, cb: (q: Prisma.QueryEvent) => void) => void;
      }
    ).$on("query", (q) =>
      console.log(
        `[db] ${q.duration}ms ${q.query.replace(/s+/g, " ").slice(0, 140)}`,
      ),
    );
  return c;
}

function makeClient() {
  const log = logDeConsultas
    ? [{ emit: "event" as const, level: "query" as const }]
    : undefined;
  const base = comLogDeConsultas(
    rlsLigado
      ? new PrismaClient({ datasources: { db: { url: urlRestrita() } }, log })
      : new PrismaClient({ log }),
  );
  const comSoftDelete =
    latenciaSimulada > 0
      ? base.$extends(comLatenciaSimulada).$extends(softDelete)
      : base.$extends(softDelete);

  if (!rlsLigado) return comSoftDelete;

  /**
   * Carimba o escopo da empresa na conexão antes de cada consulta.
   *
   * Atrás de um pooler em modo transação nada de sessão sobrevive, então o
   * `set_config(..., is_local=true)` precisa rodar na MESMA transação que a
   * consulta. A forma-ARRAY do $transaction faz isso — mas só com promessas
   * que o próprio client ainda não despachou.
   *
   * Por isso a operação é RE-DESPACHADA aqui, em vez de reaproveitar o
   * `query(args)` do hook. Medido: o `query(args)` já saiu para outra conexão
   * quando chega na lista, o set_config não vale para ele, e a política
   * devolve zero linhas — o app inteiro ficava cego achando que estava
   * isolado. Refazer a chamada em `base` produz uma PrismaPromise preguiçosa,
   * que o $transaction consegue alistar de verdade.
   *
   * Sem escopo no contexto a consulta segue sem carimbo, e aí o banco devolve
   * zero linhas: um caminho que não abriu escopo falha visível, em vez de
   * rodar sem isolamento.
   */
  type Delegate = Record<string, (a: unknown) => Prisma.PrismaPromise<unknown>>;
  const delegates = base as unknown as Record<string, Delegate>;

  const escopoRls = Prisma.defineExtension({
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          // Escopo explícito (comEscopo/orgTx) primeiro; senão, o da sessão
          // do request (B7 — ver escopoDoRequest).
          const explicito = escopoAtual();
          const doRequest = explicito ? null : await escopoDoRequest();
          const escopo = explicito ?? (doRequest ? { orgId: doRequest, emTransacao: false } : undefined);
          if (!escopo || escopo.emTransacao || !model) return query(args);

          // Nome do modelo → nome do delegate ("SaleItem" → "saleItem").
          const nome = model[0].toLowerCase() + model.slice(1);
          if (!delegates[nome]?.[operation]) return query(args);

          // Transação INTERATIVA, não a forma em array.
          //
          // A forma em array exige que cada operação seja uma PrismaPromise
          // preguiçosa e vire uma instrução só. Vale para create, count e
          // findMany, mas é premissa frágil: `update` e `delete` por id
          // resolvem o registro antes de escrever. Na forma interativa tudo
          // corre na mesma conexão, inclusive os passos internos do Prisma, e
          // o `set_config` local alcança todos eles — sem depender do formato
          // de cada operação.
          //
          // (Não foi isto que derrubou o login com DB_RLS=on: aquilo era o
          // `comEscopo` fechando o contexto antes do despacho. Ver db-rls.ts.)
          return base.$transaction(async (tx) => {
            await tx.$executeRawUnsafe(SQL_SET_ESCOPO, escopo.orgId);
            const d = (tx as unknown as Record<string, Delegate>)[nome];
            return d[operation](args);
          });
        },
      },
    },
  });

  /**
   * O mesmo carimbo, para SQL cru.
   *
   * `$queryRaw` e companhia não são operações de modelo, então o hook acima
   * não as alcança — e o RLS, falhando fechado, devolvia ZERO linha. Isso
   * atinge os relatórios que agregam em SQL (mais vendidos, vendas por dia,
   * melhores vendedores, fiado do cliente): a tela mostraria tudo zerado,
   * sem erro nenhum. Defeito silencioso é o pior tipo.
   *
   * Medido no verificador de aplicação antes do conserto: `$queryRaw` dentro
   * de `orgTx` via `prisma` devolvia 0 onde o modelo devolvia 6.
   *
   * O `$transaction` em array é o mesmo truque do hook de modelos: as duas
   * instruções viajam na MESMA conexão, que é o que o `set_config` local
   * exige — no pooler, uma sessão não guarda estado entre consultas.
   */
  const escopoRlsCru = Prisma.defineExtension({
    query: {
      async $allOperations({ operation, args, query }) {
        const explicito = escopoAtual();
        const doRequest = explicito ? null : await escopoDoRequest();
        const escopo = explicito ?? (doRequest ? { orgId: doRequest, emTransacao: false } : undefined);
        const ehCru =
          operation === "$queryRaw" ||
          operation === "$queryRawUnsafe" ||
          operation === "$executeRaw" ||
          operation === "$executeRawUnsafe";
        if (!escopo || escopo.emTransacao || !ehCru) return query(args);

        return base.$transaction(async (tx) => {
          await tx.$executeRawUnsafe(SQL_SET_ESCOPO, escopo.orgId);
          const chamar = (
            tx as unknown as Record<string, (a: unknown) => unknown>
          )[operation];
          if (!chamar) return query(args);
          return chamar.call(tx, args);
        });
      },
    },
  });

  // O RLS fica por DENTRO do soft-delete de propósito: o hook do soft-delete
  // roda primeiro, ajusta o `where`, e só então o RLS re-despacha em `base`.
  // Re-despachar no client já estendido devolvia uma Promise comum em vez de
  // uma PrismaPromise, que o $transaction não consegue alistar — a consulta
  // escapava da transação e o escopo não valia para ela. Medido: `count`
  // devolvia 0 onde `findMany` devolvia 6, no mesmo escopo.
  return base.$extends(escopoRls).$extends(escopoRlsCru).$extends(softDelete);
}

type ExtendedClient = ReturnType<typeof makeClient>;

/**
 * Tipo do client dentro de prisma.$transaction(async (tx) => …) do client
 * ESTENDIDO. Use este (e não Prisma.TransactionClient) em funções que
 * recebem `tx` — os tipos do client base não são compatíveis com a extensão.
 */
export type Tx = Parameters<
  Parameters<ExtendedClient["$transaction"]>[0] extends (tx: infer T) => unknown
    ? (tx: T) => unknown
    : never
>[0];

// Singleton — evita criar várias conexões no dev (hot reload do Next).
const globalForPrisma = globalThis as unknown as {
  prisma: ExtendedClient | undefined;
  prismaAdmin: ExtendedClient | undefined;
};

export const prisma = globalForPrisma.prisma ?? makeClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}

/**
 * Transação escopada — a ÚNICA forma segura de usar $transaction com RLS.
 *
 * Uma `prisma.$transaction` comum dentro de um escopo está quebrada: a
 * extensão re-despacha cada operação para carimbar o escopo, e com isso a
 * operação sai da transação do chamador. Medido: um create seguido de erro
 * proposital SOBREVIVEU ao rollback. Para venda, estoque e financeiro isso é
 * pior que o problema que o RLS resolve.
 *
 * Aqui o `set_config` roda dentro da própria transação, e o `dentroDaTransacao`
 * avisa a extensão para não se meter — as operações usam o `tx` do chamador,
 * na mesma conexão, com escopo válido e rollback funcionando.
 */
export function orgTx<T>(
  orgId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  if (!rlsLigado) return prisma.$transaction((tx) => fn(tx as Tx));
  return prisma.$transaction((tx) =>
    // `dentroDaTransacao` envolve TAMBÉM o set_config, e não só o callback.
    //
    // Fora dele, esse primeiro comando era ele próprio interceptado pelo
    // gancho de SQL cru — que, vendo escopo ativo e nenhuma transação
    // marcada, tentava abrir outra transação de dentro desta. Sintoma:
    // `$executeRawUnsafe` estourando no meio de qualquer fluxo que chamasse
    // orgTx já dentro de um comEscopo (criar contagem de estoque, por
    // exemplo).
    dentroDaTransacao(orgId, async () => {
      await tx.$executeRawUnsafe(SQL_SET_ESCOPO, orgId);
      return fn(tx as Tx);
    }),
  );
}

/**
 * Conexão com o papel DONO — atravessa o RLS.
 *
 * Existe para os caminhos que legitimamente não têm uma empresa: cron e
 * webhook, que percorrem todas; e tudo que roda antes de haver sessão (login,
 * cadastro, verificação de e-mail, recuperação de senha, convite, chave de
 * API), onde a consulta é justamente o que DESCOBRE de quem é o request.
 *
 * Toda chamada aqui é isolamento que o banco não garante mais — o `where` é a
 * única proteção. Use no MENOR trecho possível: descubra a empresa com este
 * client e passe o resto para `comEscopo`, que devolve o trabalho ao papel
 * restrito e às políticas.
 *
 * Quando o RLS está desligado é literalmente o mesmo objeto: não há segunda
 * conexão nem custo, e nenhum comportamento muda.
 */
export const prismaAdmin: ExtendedClient = rlsLigado
  ? (globalForPrisma.prismaAdmin ??= new PrismaClient().$extends(
      softDelete,
    ) as ExtendedClient)
  : prisma;

if (process.env.NODE_ENV !== "production" && rlsLigado) {
  globalForPrisma.prismaAdmin = prismaAdmin;
}
