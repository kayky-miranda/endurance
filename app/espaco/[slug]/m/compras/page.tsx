import { after } from "next/server";
import { prisma } from "@/lib/db";
import { comEscopo } from "@/lib/db-rls";
import { logger } from "@/lib/logger";
import { hasPermission } from "@/lib/endurance/permissions";
import { getQuadroCompras } from "@/lib/endurance/purchasing-board";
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
  searchParams: Promise<{ vista?: string; q?: string; fornecedor?: string; de?: string; ate?: string }>;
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
  const filtros = { q: sp.q, fornecedor: sp.fornecedor, de: sp.de, ate: sp.ate };
  const [colunas, dfe, fornecedores] = await Promise.all([
    getQuadroCompras(org, filtros, slug),
    situacaoDfe(org),
    prisma.supplier.findMany({
      where: { organizationId: org },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
      take: 500,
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
  const vista = sp.vista === "tabela" || sp.vista === "painel" ? sp.vista : "quadro";

  return (
    <div className="space-y-6">
      <ModuleHeader slug={slug} label={mod.label} description={mod.description} />
      <QuadroCompras
        slug={slug}
        vista={vista}
        colunas={colunas}
        fornecedores={fornecedores}
        filtros={{ q: sp.q ?? "", fornecedor: sp.fornecedor ?? "", de: sp.de ?? "", ate: sp.ate ?? "" }}
        dfe={dfe}
        podeGerenciar={pode("purchasing.manage")}
        podeAprovar={pode("purchasing.approve")}
        podeConfigurar={pode("settings.general")}
      />
      {vista === "painel" && <PainelCompras org={org} colunas={colunas} />}
    </div>
  );
}
