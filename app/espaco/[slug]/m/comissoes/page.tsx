import { CalendarCheck2, DollarSign, Percent, Users } from "lucide-react";
import { getProductivityReport } from "@/lib/endurance/productivity";
import { getCommissionReport } from "@/lib/endurance/commissions";
import { sessionHasPermission } from "@/lib/auth";
import { parsePeriod, periodLabel } from "@/lib/endurance/period";
import { agoraNaAgenda } from "@/lib/endurance/scheduling";
import {
  loadModule,
  DeniedModule,
  ModuleHeader,
  KpiCard,
  EmptyCard,
} from "../module-kit";
import { PeriodFilter } from "../period-filter";
import ProductivityPanel from "../../productivity-panel";
import CommissionsPanel from "../../commissions-panel";

const brl = (n: number) =>
  n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/**
 * Comissões do salão. Mesmo cálculo da clínica (`commissions.ts`): percentual
 * por profissional sobre o valor dos atendimentos marcados como ATENDIDO na
 * agenda, no período. Relatório — não lança nada no financeiro.
 */
export default async function ComissoesPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ dias?: string }>;
}) {
  const { slug } = await params;
  const sp = await searchParams;
  const { mod, session, denied } = await loadModule(slug, "comissoes");
  if (denied) return <DeniedModule slug={slug} mod={mod} />;
  if (!session)
    return (
      <div className="space-y-6">
        <ModuleHeader
          slug={slug}
          label={mod.label}
          description={mod.description}
        />
        <EmptyCard>
          Sessão expirada. Entre novamente para ver as comissões.
        </EmptyCard>
      </div>
    );

  const days = parsePeriod(sp, 30);
  // "Agora" na convenção de startsAt (hora de parede de Brasília — T5).
  const to = agoraNaAgenda();
  const from = new Date(to.getTime() - days * 86_400_000);
  const label = periodLabel(days);

  const [productivity, commissions] = await Promise.all([
    getProductivityReport(session.org, from, to),
    getCommissionReport(session.org, from, to),
  ]);
  const canConfig = sessionHasPermission(session, "settings.general");
  const comAtendimento = commissions.rows.filter((r) => r.atendidos > 0).length;

  return (
    <div className="space-y-6">
      <ModuleHeader
        slug={slug}
        label={mod.label}
        description={mod.description}
        action={<PeriodFilter days={days} />}
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          icon={CalendarCheck2}
          label="Atendimentos"
          value={String(productivity.totalAtendidos)}
          sub={label}
          from="from-cyan-500"
        />
        <KpiCard
          icon={DollarSign}
          label="Faturamento dos serviços"
          value={brl(commissions.totalRevenue)}
          from="from-violet-500"
        />
        <KpiCard
          icon={Percent}
          label="Comissões a pagar"
          value={brl(commissions.totalCommission)}
          from="from-amber-500"
        />
        <KpiCard
          icon={Users}
          label="Profissionais com atendimento"
          value={String(comAtendimento)}
          from="from-emerald-500"
        />
      </div>

      {productivity.totalAtendidos === 0 && (
        <EmptyCard>
          Nenhum atendimento concluído em {label.toLowerCase()}. A comissão é
          calculada sobre os horários marcados como <strong>Atendido</strong> na
          agenda, com o valor do serviço. Abaixo você já pode definir o
          percentual de cada profissional.
        </EmptyCard>
      )}

      {productivity.rows.length > 0 && (
        <ProductivityPanel
          report={productivity}
          periodLabel={label}
          defaultOpen
        />
      )}
      <CommissionsPanel
        report={commissions}
        canConfig={canConfig}
        periodLabel={label}
        mostrarRegistro={false}
        defaultOpen
      />
    </div>
  );
}
