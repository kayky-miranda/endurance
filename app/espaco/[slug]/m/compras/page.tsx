import { after } from "next/server";
import { prisma } from "@/lib/db";
import { comEscopo } from "@/lib/db-rls";
import { logger } from "@/lib/logger";
import { hasPermission } from "@/lib/endurance/permissions";
import { ETAPAS, SITUACOES, getPendenciasCompras, getQuadroCompras } from "@/lib/endurance/purchasing-board";
import { situacaoDfe, sincronizarDfe } from "@/lib/endurance/dfe-service";
import { loadModule, DeniedModule, ModuleHeader, EmptyCard } from "../module-kit";
import QuadroCompras from "./quadro-client";
import PainelCompras from "./painel";

/**
 * Compras (D65): o fluxo inteiro num quadro — Requisição → Pedido → Aprovação
 * → Faturado pelo fornecedor → Recebido → Conferido — com a vista em tabela e
 * o painel executivo. Filtros na URL (o servidor filtra e conta).
 */
export default async function ComprasPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<
    Partial<Record<"vista" | "q" | "fornecedor" | "de" | "ate" | "centro" | "produto" | "etapa" | "pagina" | "responsavel" | "local" | "situacao" | "ord" | "dir", string>>
  >;
}) {
  const { slug } = await params;
  const sp = await searchParams;
  const { mod, session, denied } = await loadModule(slug, "compras");
  if (denied) return <DeniedModule slug={slug} mod={mod} />;
  if (!session)
    return (
      <div className="space-y-6">
        <ModuleHeader slug={slug} label={mod.label} description={mod.description} />
        <EmptyCard>Sessão expirada.</EmptyCard>
      </div>
    );

  const org = session.org;
  const vista = sp.vista === "tabela" || sp.vista === "painel" ? sp.vista : "quadro";
  const etapa = vista === "tabela" ? ETAPAS.find((e) => e === sp.etapa) : undefined;
  const pagina = etapa ? Math.min(10_000, Math.max(1, Math.trunc(Number(sp.pagina)) || 1)) : 1;
  const filtros = {
    q: sp.q, fornecedor: sp.fornecedor, de: sp.de, ate: sp.ate,
    centro: sp.centro, produto: sp.produto, etapa, pagina,
    responsavel: sp.responsavel, local: sp.local,
    situacao: sp.situacao && Object.hasOwn(SITUACOES, sp.situacao) ? sp.situacao : undefined,
    ord: vista === "tabela" ? sp.ord : undefined, dir: sp.dir,
  };
  const [pendencias, pessoas, locais, colunas, dfe, fornecedores, centros, produtos] = await Promise.all([
    getPendenciasCompras(org),
    prisma.user.findMany({ where: { organizationId: org }, select: { name: true }, orderBy: { name: "asc" }, take: 200 }),
    prisma.location.findMany({ where: { organizationId: org, active: true, bloqueado: false }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    getQuadroCompras(org, filtros, slug),
    situacaoDfe(org),
    prisma.supplier.findMany({
      where: { organizationId: org },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
      take: 500,
    }),
    prisma.costCenter.findMany({
      where: { organizationId: org },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    prisma.product.findMany({
      where: { organizationId: org },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
      take: 1000,
    }),
  ]);

  // Captura automática de notas ao abrir o quadro (respeita o intervalo de
  // 1 h — ver dfe-service). Depois da resposta: a página não espera a SEFAZ.
  if (dfe.disponivel)
    after(() =>
      comEscopo(org, () => sincronizarDfe(org)).catch((e) =>
        logger.error("Captura de DF-e ao abrir Compras falhou", { org, err: String(e) }),
      ),
    );

  const pode = (p: Parameters<typeof hasPermission>[2]) =>
    hasPermission(session.role, session.permissions, p);

  return (
    <div className="space-y-6">
      <ModuleHeader slug={slug} label={mod.label} description={mod.description} />
      <QuadroCompras
        slug={slug}
        vista={vista}
        colunas={colunas}
        pendencias={pendencias}
        campos={[
          { name: "fornecedor", label: "Fornecedor", type: "select", options: fornecedores.map((x) => ({ value: x.id, label: x.name })) },
          { name: "situacao", label: "Pendência", type: "select", options: Object.entries(SITUACOES).map(([value, label]) => ({ value, label })) },
          { name: "de", label: "De", type: "date" },
          { name: "ate", label: "Até", type: "date" },
          { name: "responsavel", label: "Responsável", type: "select", options: [...new Set(pessoas.map((x) => x.name))].map((n) => ({ value: n, label: n })) },
          { name: "produto", label: "Produto", type: "select", options: produtos.map((x) => ({ value: x.id, label: x.name })) },
          ...(centros.length ? [{ name: "centro", label: "Centro de custo", type: "select" as const, options: centros.map((x) => ({ value: x.id, label: x.name })) }] : []),
          ...(locais.length > 1 ? [{ name: "local", label: "Unidade", type: "select" as const, options: locais.map((x) => ({ value: x.id, label: x.name })) }] : []),
          ...(vista === "tabela" ? [{ name: "etapa", label: "Etapa", type: "select" as const, options: colunas.map((c) => ({ value: c.id, label: c.titulo })) }] : []),
        ]}
        ord={{ field: filtros.ord ?? "", dir: sp.dir === "asc" ? "asc" : "desc" }}
        etapa={etapa ?? ""}
        pagina={pagina}
        dfe={dfe}
        podeGerenciar={pode("purchasing.manage")}
        podeAprovar={pode("purchasing.approve")}
        podeConfigurar={pode("settings.general")}
      />
      {vista === "painel" && <PainelCompras org={org} colunas={colunas} filtros={filtros} />}
    </div>
  );
}
