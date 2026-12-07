import Link from "next/link";
import {
  listarTrilhaDaPlataforma,
  acoesRegistradas,
  LIMITE_DA_TRILHA,
} from "@/lib/endurance/platform-audit";

export const dynamic = "force-dynamic";

const quando = (d: Date) =>
  d.toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

const TOM_DA_ACAO: Record<string, string> = {
  "plan.create": "bg-sky-100 text-sky-800",
  "plan.update": "bg-slate-100 text-slate-700",
  "plan.status": "bg-amber-100 text-amber-900",
  "plan.version.create": "bg-rose-100 text-rose-800",
  "plan.version.update": "bg-slate-100 text-slate-700",
};

/**
 * Trilha de auditoria da plataforma.
 *
 * Só leitura, e sem ação de apagar: trilha que o próprio operador pode
 * limpar não serve de trilha. A pergunta que ela responde é "quem mudou o
 * preço, quando e para quanto" — por isso `plan.version.create` é a linha
 * destacada, e por isso o detalhe guarda os centavos e os bps crus, do jeito
 * que foram gravados, em vez de um valor formatado que esconderia um
 * arredondamento.
 */
export default async function AuditoriaPage({
  searchParams,
}: {
  searchParams: Promise<{ acao?: string }>;
}) {
  const { acao } = await searchParams;
  const [trilha, acoes] = await Promise.all([
    listarTrilhaDaPlataforma({ action: acao }),
    acoesRegistradas(),
  ]);

  const link = (a?: string) =>
    `/admin/auditoria${a ? `?acao=${encodeURIComponent(a)}` : ""}`;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold">Auditoria da plataforma</h1>
        <p className="mt-1 text-sm text-slate-500">
          Quem mexeu no catálogo comercial, quando e no quê. Não pertence a
          nenhuma empresa cliente e não pode ser apagada pelo painel.
        </p>
      </div>

      {acoes.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-slate-400">Ação:</span>
          <Link
            href={link()}
            className={`rounded-full px-3 py-1 ${
              acao ? "border border-slate-300 bg-white" : "bg-slate-900 text-white"
            }`}
          >
            todas
          </Link>
          {acoes.map((a) => (
            <Link
              key={a}
              href={link(a)}
              className={`rounded-full px-3 py-1 font-mono ${
                acao === a
                  ? "bg-slate-900 text-white"
                  : "border border-slate-300 bg-white"
              }`}
            >
              {a}
            </Link>
          ))}
        </div>
      )}

      {trilha.length === 0 ? (
        <p className="rounded-xl border border-slate-200 bg-white px-5 py-8 text-center text-sm text-slate-500">
          {acao
            ? "Nenhuma entrada com este filtro."
            : "Nada registrado ainda. A trilha começa na primeira edição de catálogo feita por este painel."}
        </p>
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-400">
              <tr>
                <th className="px-5 py-3 font-medium">Quando</th>
                <th className="px-5 py-3 font-medium">Quem</th>
                <th className="px-5 py-3 font-medium">Ação</th>
                <th className="px-5 py-3 font-medium">Detalhe</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {trilha.map((e) => (
                <tr key={e.id}>
                  <td className="whitespace-nowrap px-5 py-3 tabular-nums text-slate-500">
                    {quando(e.createdAt)}
                  </td>
                  <td className="px-5 py-3">
                    <span className="block">{e.actorName || "—"}</span>
                    <code className="text-xs text-slate-400">
                      {e.actorEmail}
                    </code>
                  </td>
                  <td className="px-5 py-3">
                    <span
                      className={`rounded-full px-2 py-0.5 font-mono text-xs ${
                        TOM_DA_ACAO[e.action] ?? "bg-slate-100 text-slate-700"
                      }`}
                    >
                      {e.action}
                    </span>
                  </td>
                  <td className="px-5 py-3 text-slate-700">
                    {e.detail}
                    {e.targetId && (
                      <code className="ml-2 text-xs text-slate-400">
                        {e.targetId}
                      </code>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {trilha.length >= LIMITE_DA_TRILHA && (
        <p className="text-xs text-slate-400">
          Mostrando as {LIMITE_DA_TRILHA} mais recentes. Use o filtro de ação
          para alcançar as anteriores.
        </p>
      )}
    </div>
  );
}
