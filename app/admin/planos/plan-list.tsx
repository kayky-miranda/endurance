"use client";

import Link from "next/link";
import { useActionState } from "react";
import { Lock, Pencil, Plus } from "lucide-react";
import type { PlanoParaAdmin } from "@/lib/endurance/plan-admin";
// De `plan-rules`, não de `plan-admin`: este é componente de cliente e
// `plan-admin` é server-only. Mesma função que a action usa.
import { situacaoDaVersao, versaoEditavel } from "@/lib/endurance/plan-rules";
import { statusDoPlanoAction, criarPlanoAction } from "../actions";
import Estado from "../estado";

const brl = (c: number) =>
  new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(
    c / 100,
  );

const dia = (d: Date | string) =>
  new Date(d).toISOString().slice(0, 10).split("-").reverse().join("/");

const CORES_DE_SITUACAO: Record<string, string> = {
  rascunho: "bg-sky-100 text-sky-800",
  vigente: "bg-emerald-100 text-emerald-800",
  encerrada: "bg-slate-100 text-slate-600",
};

const CORES_DE_STATUS: Record<string, string> = {
  active: "bg-emerald-100 text-emerald-800",
  legacy: "bg-amber-100 text-amber-900",
  draft: "bg-slate-100 text-slate-600",
};

function Preco({ dados }: { dados: PlanoParaAdmin["versoes"][number]["dados"] }) {
  const partes: string[] = [];
  if (dados.estrategia !== "USAGE_BASED")
    partes.push(`${brl(dados.mensalidadeCents)}/mês`);
  if (dados.estrategia === "HYBRID" && dados.percentualBps > 0)
    partes.push(
      `+ ${(dados.percentualBps / 100).toFixed(2).replace(".", ",")}% das vendas`,
    );
  if (dados.tetoCents > 0) partes.push(`teto ${brl(dados.tetoCents)}`);
  return <span className="tabular-nums">{partes.join(" · ")}</span>;
}

export default function PlanList({ planos }: { planos: PlanoParaAdmin[] }) {
  const [estadoStatus, mudarStatus] = useActionState(statusDoPlanoAction, {});
  const [estadoNovo, criar] = useActionState(criarPlanoAction, {});
  const agora = new Date();

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-xl font-semibold">Catálogo comercial</h1>
        <p className="mt-1 text-sm text-slate-500">
          Cada versão guarda o preço de quem assinou sob ela. Reajuste é versão
          nova, não edição.
        </p>
      </div>

      <Estado estado={estadoStatus} />

      <div className="space-y-6">
        {planos.map((p) => (
          <section
            key={p.id}
            className="rounded-xl border border-slate-200 bg-white"
          >
            <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 px-5 py-4">
              <h2 className="font-semibold">{p.name}</h2>
              <code className="text-xs text-slate-400">{p.id}</code>
              <span
                className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                  CORES_DE_STATUS[p.status] ?? "bg-slate-100"
                }`}
              >
                {p.status}
              </span>
              <span className="text-xs text-slate-500">
                {p.contratos} assinatura(s)
              </span>

              <div className="ml-auto flex items-center gap-2">
                <form action={mudarStatus} className="flex items-center gap-2">
                  <input type="hidden" name="planId" value={p.id} />
                  <select
                    name="status"
                    defaultValue={p.status}
                    className="rounded-lg border border-slate-300 px-2 py-1 text-xs"
                  >
                    <option value="active">active — vendido hoje</option>
                    <option value="legacy">legacy — só contrato atual</option>
                    <option value="draft">draft — invisível</option>
                  </select>
                  <button className="rounded-lg bg-slate-900 px-3 py-1 text-xs font-medium text-white">
                    Aplicar
                  </button>
                </form>
                <Link
                  href={`/admin/planos/${p.id}/versao`}
                  className="flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-1 text-xs font-medium hover:bg-slate-50"
                >
                  <Plus className="h-3 w-3" /> Nova versão
                </Link>
              </div>
            </div>

            {p.versoes.length === 0 ? (
              <p className="px-5 py-4 text-sm text-slate-500">
                Sem versão: este plano não tem preço e não pode ser publicado.
              </p>
            ) : (
              <table className="w-full text-sm">
                <thead className="text-left text-xs uppercase tracking-wide text-slate-400">
                  <tr>
                    <th className="px-5 py-2">Versão</th>
                    <th className="px-5 py-2">Vigência</th>
                    <th className="px-5 py-2">Preço</th>
                    <th className="px-5 py-2">Franquias</th>
                    <th className="px-5 py-2">Contratos</th>
                    <th className="px-5 py-2" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {p.versoes.map((v) => {
                    const situacao = situacaoDaVersao(v, agora);
                    const pode = versaoEditavel(v, agora);
                    return (
                      <tr key={v.id}>
                        <td className="px-5 py-3">
                          <span className="font-medium">v{v.version}</span>
                          <span
                            className={`ml-2 rounded-full px-2 py-0.5 text-xs ${
                              CORES_DE_SITUACAO[situacao]
                            }`}
                          >
                            {situacao}
                          </span>
                        </td>
                        <td className="px-5 py-3 text-slate-600 tabular-nums">
                          {dia(v.effectiveFrom)} —{" "}
                          {v.effectiveTo ? dia(v.effectiveTo) : "em diante"}
                        </td>
                        <td className="px-5 py-3">
                          <Preco dados={v.dados} />
                        </td>
                        <td className="px-5 py-3 text-slate-600">
                          {v.dados.fiscalDocs === -1
                            ? "notas ilimitadas"
                            : `${v.dados.fiscalDocs} notas`}
                          {" · "}
                          {v.dados.seats === 0
                            ? "usuários ilimitados"
                            : `${v.dados.seats} usuários`}
                          {" · "}
                          excedente {brl(v.dados.fiscalOverageCents)}
                        </td>
                        <td className="px-5 py-3 tabular-nums">{v.contratos}</td>
                        <td className="px-5 py-3 text-right">
                          {pode.editavel ? (
                            <Link
                              href={`/admin/planos/${p.id}/versao?editar=${v.id}`}
                              className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:underline"
                            >
                              <Pencil className="h-3 w-3" /> Editar rascunho
                            </Link>
                          ) : (
                            <span
                              title={pode.motivo}
                              className="inline-flex items-center gap-1 text-xs text-slate-400"
                            >
                              <Lock className="h-3 w-3" /> travada
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </section>
        ))}
      </div>

      <section className="rounded-xl border border-dashed border-slate-300 bg-white p-5">
        <h2 className="font-semibold">Novo plano</h2>
        <p className="mt-1 text-sm text-slate-500">
          Nasce como rascunho e sem preço. A primeira versão vem depois.
        </p>
        <form action={criar} className="mt-4 grid gap-3 sm:grid-cols-4">
          <label className="text-xs font-medium text-slate-600">
            Identificador
            <input
              name="id"
              required
              placeholder="scale"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </label>
          <label className="text-xs font-medium text-slate-600">
            Nome
            <input
              name="name"
              required
              placeholder="Scale"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </label>
          <label className="text-xs font-medium text-slate-600 sm:col-span-1">
            Ordem
            <input
              name="rank"
              defaultValue={0}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </label>
          <label className="text-xs font-medium text-slate-600">
            Descrição
            <input
              name="description"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </label>
          <div className="sm:col-span-4">
            <button className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white">
              Criar plano
            </button>
          </div>
        </form>
        <div className="mt-3">
          <Estado estado={estadoNovo} />
        </div>
      </section>
    </div>
  );
}
