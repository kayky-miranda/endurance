import Link from "next/link";
import {
  listarFaturas,
  ciclosComFatura,
  LIMITE_PADRAO,
} from "@/lib/endurance/invoice-admin";

export const dynamic = "force-dynamic";

const brl = (c: number) =>
  new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(
    c / 100,
  );

const dia = (d: Date) => d.toISOString().slice(0, 10).split("-").reverse().join("/");

const CORES_DE_STATUS: Record<string, string> = {
  paga: "bg-emerald-100 text-emerald-800",
  pendente: "bg-amber-100 text-amber-900",
  falhou: "bg-rose-100 text-rose-800",
};

const TOM_DA_LINHA: Record<string, string> = {
  participacao: "text-rose-700",
  ajuste: "text-emerald-700",
  desconto: "text-emerald-700",
  excedente: "text-amber-700",
};

/**
 * Faturamento atravessando empresas.
 *
 * Só leitura. Mostra as LINHAS de cada fatura porque a pergunta real da
 * operação não é "quanto", é "por que tanto" — e a resposta está na
 * decomposição: assinatura, percentual sobre qual base, excedente de quantas
 * notas, crédito aplicado.
 */
export default async function FaturasPage({
  searchParams,
}: {
  searchParams: Promise<{ ciclo?: string; status?: string }>;
}) {
  const { ciclo, status } = await searchParams;
  const [{ faturas, resumo }, ciclos] = await Promise.all([
    listarFaturas({ cycleKey: ciclo, status }),
    ciclosComFatura(),
  ]);

  const link = (p: Record<string, string | undefined>) => {
    const q = new URLSearchParams();
    const atual = { ciclo, status, ...p };
    for (const [k, v] of Object.entries(atual)) if (v) q.set(k, v);
    const s = q.toString();
    return `/admin/faturas${s ? `?${s}` : ""}`;
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Faturamento</h1>
        <p className="mt-1 text-sm text-slate-500">
          Somente leitura. Os totais descrevem as {resumo.faturas} faturas
          abaixo, não o histórico inteiro.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-4">
        {[
          ["Faturas", String(resumo.faturas)],
          ["Total", brl(resumo.totalCents)],
          ["A receber", brl(resumo.aReceberCents)],
          ["Base de percentual", brl(resumo.vendasElegiveisCents)],
        ].map(([rotulo, valor]) => (
          <div
            key={rotulo}
            className="rounded-xl border border-slate-200 bg-white px-4 py-3"
          >
            <p className="text-xs uppercase tracking-wide text-slate-400">
              {rotulo}
            </p>
            <p className="mt-1 text-lg font-semibold tabular-nums">{valor}</p>
          </div>
        ))}
      </div>

      {resumo.participacaoCents > 0 && (
        <p className="rounded-xl border border-rose-200 bg-rose-50 px-5 py-4 text-sm text-rose-900">
          <strong className="font-semibold">
            {brl(resumo.participacaoCents)}
          </strong>{" "}
          de participação no faturamento foi faturado e{" "}
          <strong className="font-semibold">não cobrado</strong>. A assinatura
          recorrente do gateway carrega só o valor fixo do plano; a parte
          variável do híbrido entra na fatura, aparece para o cliente e fica a
          receber. Destrava com a etapa 1.9 — ver B9 em BLOCKERS.
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="text-slate-400">Ciclo:</span>
        <Link
          href={link({ ciclo: undefined })}
          className={`rounded-full px-3 py-1 ${
            ciclo ? "bg-white border border-slate-300" : "bg-slate-900 text-white"
          }`}
        >
          todos
        </Link>
        {ciclos.map((c) => (
          <Link
            key={c}
            href={link({ ciclo: c })}
            className={`rounded-full px-3 py-1 tabular-nums ${
              ciclo === c
                ? "bg-slate-900 text-white"
                : "bg-white border border-slate-300"
            }`}
          >
            {c}
          </Link>
        ))}
        <span className="ml-4 text-slate-400">Status:</span>
        {[undefined, "paga", "pendente", "falhou"].map((s) => (
          <Link
            key={s ?? "todos"}
            href={link({ status: s })}
            className={`rounded-full px-3 py-1 ${
              status === s
                ? "bg-slate-900 text-white"
                : "bg-white border border-slate-300"
            }`}
          >
            {s ?? "todos"}
          </Link>
        ))}
      </div>

      {faturas.length === 0 ? (
        <p className="rounded-xl border border-slate-200 bg-white px-5 py-8 text-center text-sm text-slate-500">
          Nenhuma fatura com estes filtros.
        </p>
      ) : (
        <div className="space-y-3">
          {faturas.map((f) => (
            <details
              key={f.id}
              className="rounded-xl border border-slate-200 bg-white"
            >
              <summary className="flex cursor-pointer flex-wrap items-center gap-3 px-5 py-3 text-sm">
                <span className="font-medium tabular-nums">{f.number}</span>
                <span className="text-slate-700">{f.organizacao}</span>
                <code className="text-xs text-slate-400">{f.slug}</code>
                <span className="text-xs text-slate-500">
                  {f.planName || f.plan}
                  {f.versao != null && ` v${f.versao}`}
                </span>
                <span
                  className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                    CORES_DE_STATUS[f.status] ?? "bg-slate-100"
                  }`}
                >
                  {f.status}
                </span>
                <span className="text-xs text-slate-400 tabular-nums">
                  {dia(f.periodStart)} – {dia(f.periodEnd)}
                </span>
                <span className="ml-auto font-semibold tabular-nums">
                  {brl(f.totalCents)}
                </span>
              </summary>

              <div className="border-t border-slate-100 px-5 py-4">
                {f.linhas.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    Fatura anterior ao fechamento por linhas — só o total foi
                    guardado.
                  </p>
                ) : (
                  <table className="w-full text-sm">
                    <tbody className="divide-y divide-slate-100">
                      {f.linhas.map((l, i) => (
                        <tr key={i} className={TOM_DA_LINHA[l.kind] ?? ""}>
                          <td className="py-1.5 pr-4">
                            {l.descricao}
                            {l.quantidade > 1 && (
                              <span className="ml-2 text-xs text-slate-400 tabular-nums">
                                {l.quantidade} × {brl(l.unitarioCents)}
                              </span>
                            )}
                          </td>
                          <td className="py-1.5 text-right tabular-nums">
                            {brl(l.totalCents)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}

                <dl className="mt-4 grid gap-x-6 gap-y-1 text-xs text-slate-500 sm:grid-cols-2">
                  {f.vendasElegiveisCents > 0 && (
                    <div className="flex justify-between">
                      <dt>Base do percentual</dt>
                      <dd className="tabular-nums">
                        {brl(f.vendasElegiveisCents)}
                      </dd>
                    </div>
                  )}
                  {f.creditoAplicadoCents > 0 && (
                    <div className="flex justify-between">
                      <dt>Crédito aplicado</dt>
                      <dd className="tabular-nums">
                        {brl(f.creditoAplicadoCents)}
                      </dd>
                    </div>
                  )}
                  {f.creditoGeradoCents > 0 && (
                    <div className="flex justify-between">
                      <dt>Crédito gerado</dt>
                      <dd className="tabular-nums">
                        {brl(f.creditoGeradoCents)}
                      </dd>
                    </div>
                  )}
                  <div className="flex justify-between">
                    <dt>Ciclo</dt>
                    <dd className="tabular-nums">{f.cycleKey ?? "—"}</dd>
                  </div>
                </dl>
              </div>
            </details>
          ))}
        </div>
      )}

      {faturas.length >= LIMITE_PADRAO && (
        <p className="text-xs text-slate-400">
          Mostrando as {LIMITE_PADRAO} mais recentes. Use o filtro de ciclo para
          ver as anteriores.
        </p>
      )}
    </div>
  );
}
