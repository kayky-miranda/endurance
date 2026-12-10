import { getCaixaOverview } from "@/lib/endurance/cash";
import { listarVendasDoDia } from "@/lib/endurance/sale-service";
import { hasPermission } from "@/lib/endurance/permissions";
import CaixaClient from "../caixa-client";
import VendasClient from "../vendas-client";
import {
  loadModule,
  DeniedModule,
  ModuleHeader,
  EmptyCard,
} from "../module-kit";

// Fechamento de caixa — turno do PDV (abertura, sangria/suprimento, conferência).
export default async function CaixaPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ dia?: string; vendas?: string }>;
}) {
  const { slug } = await params;
  const sp = await searchParams;
  const { mod, session, denied } = await loadModule(slug, "caixa");
  if (denied) return <DeniedModule slug={slug} mod={mod} />;

  // Sem "ver vendas de toda a equipe", o histórico mostra só as próprias.
  const verTodas =
    !!session &&
    hasPermission(session.role, session.permissions, "sales.view_all");
  const [overview, vendas] = session
    ? await Promise.all([
        getCaixaOverview(session.org, session.sub, session.role),
        listarVendasDoDia(session.org, {
          dia: sp.dia,
          userId: verTodas ? null : session.sub,
          page: Number(sp.vendas) || 1,
        }),
      ])
    : [null, null];

  return (
    <div className="space-y-6">
      <ModuleHeader
        slug={slug}
        label={mod.label}
        description={mod.description}
      />
      {!overview ? (
        <EmptyCard>Sessão expirada.</EmptyCard>
      ) : (
        <>
          <CaixaClient overview={overview} />
          {vendas && (
            <VendasClient
              slug={slug}
              dia={vendas.dia}
              rows={vendas.rows}
              resumo={vendas.resumo}
              page={vendas.page}
              pageCount={vendas.pageCount}
              soMinhas={!verTodas}
              podeCancelar={hasPermission(
                session!.role,
                session!.permissions,
                "pdv.cancel",
              )}
            />
          )}
        </>
      )}
    </div>
  );
}
