import { FileText, TrendingUp } from "lucide-react";
import { getFiscalDocBalance } from "@/lib/endurance/fiscal-quota";
import { FISCAL_DOC_OVERAGE } from "@/lib/endurance/billing";

/**
 * Medidor da cota de documentos fiscais do ciclo.
 *
 * Existe porque cobrança que aparece só no boleto vira contestação. O
 * excedente não bloqueia a emissão — nota barrada é venda barrada —, então a
 * única proteção do cliente contra uma fatura inesperada é ver o contador
 * subir enquanto ele emite.
 *
 * Conta apenas emissão real em produção: quem ainda está em homologação vê
 * zero, que é a verdade (ensaio não custa).
 */
export default async function FiscalQuotaMeter({ org }: { org: string }) {
  const saldo = await getFiscalDocBalance(org);
  if (saldo.unlimited) return null;

  const pct =
    saldo.included > 0
      ? Math.min(100, Math.round((saldo.used / saldo.included) * 100))
      : 0;
  const estourou = saldo.overage > 0;
  const perto = !estourou && pct >= 80;

  const brl = (n: number) =>
    n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const reset = saldo.resetsAt.toLocaleDateString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
  });

  const barra = estourou
    ? "bg-red-500"
    : perto
      ? "bg-amber-500"
      : "bg-brand-500";

  return (
    <section
      className={`rounded-2xl border p-5 ${
        estourou
          ? "border-red-300 bg-red-50 dark:border-red-500/40 dark:bg-red-500/10"
          : "border-slate-200 bg-white dark:border-ink-700 dark:bg-ink-900"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="grid h-9 w-9 place-items-center rounded-xl bg-brand-500/10 text-brand-500">
            <FileText className="h-4.5 w-4.5" />
          </span>
          <div>
            <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100">
              Documentos fiscais do ciclo
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Renova em {reset} · conta só emissão em produção
            </p>
          </div>
        </div>
        <p className="text-sm tabular-nums text-slate-700 dark:text-slate-200">
          <strong className="text-base">{saldo.used}</strong>
          <span className="text-slate-400"> / {saldo.included}</span>
        </p>
      </div>

      <div className="mt-4 h-2 overflow-hidden rounded-full bg-slate-200 dark:bg-ink-700">
        <div
          className={`h-full rounded-full transition-all ${barra}`}
          style={{ width: `${pct}%` }}
        />
      </div>

      {estourou && (
        <p className="mt-3 text-sm text-red-700 dark:text-red-300">
          <TrendingUp className="mr-1 inline h-4 w-4" />
          {saldo.overage}{" "}
          {saldo.overage === 1
            ? "documento acima da cota"
            : "documentos acima da cota"}{" "}
          · serão cobrados {brl(saldo.overageAmount)} nesta fatura, a{" "}
          {brl(FISCAL_DOC_OVERAGE)} por documento.
        </p>
      )}
      {perto && (
        <p className="mt-3 text-sm text-amber-700 dark:text-amber-300">
          Restam {saldo.remaining} documentos no plano. Acima disso, cada um
          custa {brl(FISCAL_DOC_OVERAGE)} — a emissão não para.
        </p>
      )}
    </section>
  );
}
