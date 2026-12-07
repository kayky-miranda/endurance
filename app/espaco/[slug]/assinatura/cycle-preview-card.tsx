import { CalendarClock, Info } from "lucide-react";
import { previaDoCiclo } from "@/lib/endurance/cycle-preview";

/**
 * Prévia da próxima fatura.
 *
 * Mostra as linhas que estão se formando no ciclo em andamento. No plano
 * híbrido o valor varia com o faturamento do cliente, e ele precisa poder
 * conferir a base — não só receber o total no fim.
 *
 * Diz claramente que é projeção. Apresentar como valor final seria prometer um
 * número que ainda vai mudar com as vendas de hoje.
 */

const BRL = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
});
const brl = (cents: number) => BRL.format(cents / 100);

const data = (iso: string) =>
  new Date(iso).toLocaleDateString("pt-BR", {
    day: "2-digit",
    month: "short",
  });

const TOM_DA_LINHA: Record<string, string> = {
  assinatura: "text-slate-700 dark:text-slate-200",
  participacao: "text-slate-700 dark:text-slate-200",
  excedente: "text-amber-700 dark:text-amber-300",
  adicional: "text-slate-700 dark:text-slate-200",
  ajuste: "text-emerald-700 dark:text-emerald-300",
  desconto: "text-emerald-700 dark:text-emerald-300",
};

export default async function CyclePreviewCard({ org }: { org: string }) {
  const p = await previaDoCiclo(org);
  if (!p) return null;

  return (
    <section className="rounded-2xl border border-slate-200 bg-white dark:border-ink-800 dark:bg-ink-900">
      <div className="flex items-center gap-2 border-b border-slate-100 px-6 py-4 dark:border-ink-800">
        <CalendarClock className="h-4 w-4 text-slate-400" />
        <h2 className="text-sm font-semibold">Prévia da próxima fatura</h2>
        <span className="ml-auto text-xs text-slate-400">
          {data(p.inicio)} – {data(p.fim)}
        </span>
      </div>

      <div className="px-6 py-4">
        <table className="w-full text-sm">
          <tbody className="divide-y divide-slate-100 dark:divide-ink-800">
            {p.linhas.map((l, i) => (
              <tr key={i}>
                <td className={`py-2 pr-4 ${TOM_DA_LINHA[l.kind] ?? ""}`}>
                  {l.descricao}
                  {l.quantidade > 1 && (
                    <span className="ml-2 text-xs text-slate-400">
                      {l.quantidade} × {brl(l.unitarioCents)}
                    </span>
                  )}
                </td>
                <td
                  className={`py-2 text-right font-medium tabular-nums ${
                    TOM_DA_LINHA[l.kind] ?? ""
                  }`}
                >
                  {brl(l.totalCents)}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-slate-200 dark:border-ink-700">
              <td className="pt-3 text-sm font-semibold">
                Total projetado
                <span className="ml-2 font-normal text-xs text-slate-400">
                  até agora
                </span>
              </td>
              <td className="pt-3 text-right text-base font-semibold tabular-nums">
                {brl(p.totalCents)}
              </td>
            </tr>
          </tfoot>
        </table>

        {p.temPercentual && (
          <p className="mt-4 text-xs text-slate-500 dark:text-slate-400">
            Base do percentual: {brl(p.vendasElegiveisCents)} em {p.vendas}{" "}
            {p.vendas === 1 ? "venda" : "vendas"}
            {p.canceladoCents > 0 && (
              <> , já descontados {brl(p.canceladoCents)} de notas canceladas</>
            )}
            .
          </p>
        )}

        {p.creditoDisponivelCents > 0 && (
          <p className="mt-2 text-xs text-emerald-700 dark:text-emerald-300">
            Você tem {brl(p.creditoDisponivelCents)} de crédito
            {p.creditoAplicadoCents < p.creditoDisponivelCents && (
              <>
                {" "}
                — {brl(p.creditoAplicadoCents)} entram nesta fatura e o resto
                fica para as seguintes
              </>
            )}
            .
          </p>
        )}

        <p className="mt-4 flex gap-2 text-xs text-slate-400">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            Projeção do ciclo em andamento: as vendas de hoje ainda entram, e um
            cancelamento pode reduzir a base. O valor final é o da fatura
            emitida no fechamento.
          </span>
        </p>
      </div>
    </section>
  );
}
