import { after } from "next/server";
import { prisma } from "@/lib/db";
import { comEscopo } from "@/lib/db-rls";
import { logger } from "@/lib/logger";
import { hasPermission } from "@/lib/endurance/permissions";
import { ETAPAS, getQuadroCompras } from "@/lib/endurance/purchasing-board";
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
    Partial<Record<"vista" | "q" | "fornecedor" | "de" | "ate" | "centro" | "produto" | "etapa" | "pagina", string>>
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
  };
  const [colunas, dfe, fornecedores, centros, produtos] = await Promise.all([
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
        fornecedores={fornecedores}
        centros={centros}
        produtos={produtos}
        filtros={{
          q: sp.q ?? "", fornecedor: sp.fornecedor ?? "", de: sp.de ?? "", ate: sp.ate ?? "",
          centro: sp.centro ?? "", produto: sp.produto ?? "",
        }}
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
