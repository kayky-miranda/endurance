import { Receipt, Printer } from "lucide-react";
import { atendimentosComRecibo } from "@/lib/endurance/recibos";
import { parsePeriod, periodLabel } from "@/lib/endurance/period";
import { hojeNaAgenda } from "@/lib/endurance/scheduling";
import {
  loadModule,
  DeniedModule,
  ModuleHeader,
  KpiCard,
  EmptyCard,
} from "../module-kit";
import { PeriodFilter } from "../period-filter";

const brl = (cents: number) =>
  (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const quando = (iso: string) =>
  new Date(iso).toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

/**
 * Emissão de recibo: os atendimentos concluídos e com valor no período, cada
 * um com o seu recibo (documento `recibo-atendimento`, aberto pelo id do
 * atendimento). Também sai pelo botão "Recibo" do próprio atendimento na agenda.
 */
export default async function ReciboPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ dias?: string }>;
}) {
  const { slug } = await params;
  const sp = await searchParams;
  const { mod, session, denied } = await loadModule(slug, "recibo");
  if (denied) return <DeniedModule slug={slug} mod={mod} />;

  const days = parsePeriod(sp, 30);
  // Até o fim de hoje: o atendimento das 18h concluído às 18h30 já entra.
  // Na convenção de startsAt (hora de parede de Brasília — T5).
  const hoje = hojeNaAgenda();
  const ate = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate() + 1);
  const de = new Date(ate.getTime() - days * 86_400_000);
  const label = periodLabel(days);

  const lista = session
    ? await atendimentosComRecibo(session.org, de, ate)
    : [];
  const total = lista.reduce((s, a) => s + a.valorCents, 0);

  return (
    <div className="space-y-6">
      <ModuleHeader
        slug={slug}
        label={mod.label}
        description={mod.description}
        action={<PeriodFilter days={days} />}
      />

      <div className="grid gap-4 sm:grid-cols-2">
        <KpiCard
          icon={Receipt}
          label="Atendimentos com recibo"
          value={String(lista.length)}
          sub={label}
          from="from-cyan-500"
        />
        <KpiCard
          icon={Receipt}
          label="Valor dos atendimentos"
          value={brl(total)}
          sub={label}
          from="from-violet-500"
        />
      </div>

      {lista.length === 0 ? (
        <EmptyCard>
          Nenhum atendimento concluído com valor em {label.toLowerCase()}. O
          recibo sai de atendimentos marcados como <strong>Atendido</strong> na
          agenda, com o valor preenchido.
        </EmptyCard>
      ) : (
        <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white dark:border-ink-800 dark:bg-ink-900">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-100 text-left text-xs uppercase tracking-wide text-slate-400 dark:border-ink-800">
                <th className="px-4 py-3 font-medium">Data</th>
                <th className="px-4 py-3 font-medium">Cliente</th>
                <th className="px-4 py-3 font-medium">Serviço</th>
                <th className="px-4 py-3 font-medium">Profissional</th>
                <th className="px-4 py-3 text-right font-medium">Valor</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-ink-800">
              {lista.map((a) => (
                <tr key={a.id}>
                  <td className="px-4 py-3 text-slate-500">
                    {quando(a.realizadoEm)}
                  </td>
                  <td className="px-4 py-3 font-medium text-slate-700 dark:text-slate-200">
                    {a.cliente}
                  </td>
                  <td className="px-4 py-3 text-slate-600 dark:text-slate-300">
                    {a.servico || "—"}
                  </td>
                  <td className="px-4 py-3 text-slate-600 dark:text-slate-300">
                    {a.profissional || "—"}
                  </td>
                  <td className="px-4 py-3 text-right text-slate-700 dark:text-slate-200">
                    {brl(a.valorCents)}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <a
                      href={`/espaco/${slug}/documento/recibo-atendimento/${a.id}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold text-slate-600 transition hover:border-brand-500 hover:text-brand-500 dark:border-ink-600 dark:text-slate-300"
                    >
                      <Printer className="h-3.5 w-3.5" /> Emitir recibo
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
