"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { ArrowLeft, Info } from "lucide-react";
import type { DadosDaVersao } from "@/lib/endurance/plan-rules";
import { novaVersaoAction, editarVersaoAction } from "../../../actions";
import Estado from "../../../estado";

const reais = (c: number) => (c / 100).toFixed(2).replace(".", ",");

const Campo = ({
  rotulo,
  dica,
  children,
}: {
  rotulo: string;
  dica?: string;
  children: React.ReactNode;
}) => (
  <label className="block text-xs font-medium text-slate-600">
    {rotulo}
    {children}
    {dica && <span className="mt-1 block font-normal text-slate-400">{dica}</span>}
  </label>
);

const entrada =
  "mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm tabular-nums";

/**
 * Formulário de versão — serve para criar e para editar rascunho.
 *
 * É o mesmo formulário de propósito: dois formulários com os mesmos quinze
 * campos divergem na primeira regra nova, e a divergência aqui é um preço
 * errado em produção. O que muda é a action e a presença da data de início
 * (um rascunho já tem a sua; mudá-la junto com o preço seria outra operação).
 */
export default function VersionForm({
  planId,
  planName,
  versaoAtual,
  rascunho,
}: {
  planId: string;
  planName: string;
  /** Versão vigente, para pré-preencher. */
  versaoAtual: DadosDaVersao | null;
  /** Rascunho sendo editado, se houver. */
  rascunho: { id: string; version: number; dados: DadosDaVersao } | null;
}) {
  const base = rascunho?.dados ?? versaoAtual;
  const [estado, enviar] = useActionState(
    rascunho ? editarVersaoAction : novaVersaoAction,
    {},
  );
  const [estrategia, setEstrategia] = useState(base?.estrategia ?? "FIXED");

  return (
    <div className="space-y-6">
      <Link
        href="/admin/planos"
        className="inline-flex items-center gap-1 text-sm text-slate-500 hover:underline"
      >
        <ArrowLeft className="h-4 w-4" /> Planos
      </Link>

      <div>
        <h1 className="text-xl font-semibold">
          {rascunho
            ? `Editar rascunho v${rascunho.version} · ${planName}`
            : `Nova versão · ${planName}`}
        </h1>
        <p className="mt-1 text-sm text-slate-500">
          {rascunho
            ? "Rascunho ainda não vigente e sem contrato: pode ser alterado no lugar."
            : base
              ? "Campos pré-preenchidos com a versão vigente. Mude o que muda."
              : "Primeira versão deste plano."}
        </p>
      </div>

      <Estado estado={estado} />

      <form action={enviar} className="space-y-8">
        <input type="hidden" name="planId" value={planId} />
        {rascunho && (
          <input type="hidden" name="versionId" value={rascunho.id} />
        )}

        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <h2 className="text-sm font-semibold">Preço</h2>
          <div className="mt-4 grid gap-4 sm:grid-cols-4">
            <Campo rotulo="Estratégia">
              <select
                name="estrategia"
                value={estrategia}
                onChange={(e) =>
                  setEstrategia(e.target.value as DadosDaVersao["estrategia"])
                }
                className={entrada}
              >
                <option value="FIXED">FIXED — só mensalidade</option>
                <option value="HYBRID">HYBRID — mensalidade + %</option>
                <option value="USAGE_BASED">USAGE_BASED — só %</option>
              </select>
            </Campo>
            <Campo
              rotulo="Mensalidade (R$)"
              dica={
                estrategia === "USAGE_BASED" ? "Ignorada em USAGE_BASED." : undefined
              }
            >
              <input
                name="mensalidade"
                defaultValue={reais(base?.mensalidadeCents ?? 0)}
                className={entrada}
              />
            </Campo>
            <Campo
              rotulo="Percentual (bps)"
              dica={
                estrategia === "FIXED"
                  ? "FIXED não cobra percentual: tem de ficar 0."
                  : "50 = 0,5% das vendas elegíveis."
              }
            >
              <input
                name="percentualBps"
                defaultValue={base?.percentualBps ?? 0}
                className={entrada}
              />
            </Campo>
            <Campo rotulo="Teto (R$)" dica="0 = sem teto. Limita só a assinatura.">
              <input
                name="teto"
                defaultValue={reais(base?.tetoCents ?? 0)}
                className={entrada}
              />
            </Campo>
          </div>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <h2 className="text-sm font-semibold">Franquias do ciclo</h2>
          <div className="mt-4 grid gap-4 sm:grid-cols-5">
            <Campo rotulo="Usuários inclusos" dica="0 = ilimitado.">
              <input
                name="seats"
                defaultValue={base?.seats ?? 2}
                className={entrada}
              />
            </Campo>
            <Campo rotulo="Usuário adicional (R$)" dica="Vazio = não vende avulso.">
              <input
                name="extraSeat"
                defaultValue={
                  base?.extraSeatCents == null ? "" : reais(base.extraSeatCents)
                }
                className={entrada}
              />
            </Campo>
            <Campo rotulo="Créditos de IA" dica="-1 = sem teto.">
              <input
                name="aiCredits"
                defaultValue={base?.aiCredits ?? 0}
                className={entrada}
              />
            </Campo>
            <Campo rotulo="Documentos fiscais" dica="-1 = sem teto.">
              <input
                name="fiscalDocs"
                defaultValue={base?.fiscalDocs ?? 0}
                className={entrada}
              />
            </Campo>
            <Campo
              rotulo="Documento excedente (R$)"
              dica="Tem de ficar acima do custo no fornecedor."
            >
              <input
                name="fiscalOverage"
                defaultValue={reais(base?.fiscalOverageCents ?? 25)}
                className={entrada}
              />
            </Campo>
          </div>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-5">
          <h2 className="text-sm font-semibold">Capacidades e texto</h2>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <Campo
              rotulo="Capacidades que esta versão acrescenta"
              dica="Um id de PlanFeature por linha."
            >
              <textarea
                name="adds"
                rows={5}
                defaultValue={(base?.adds ?? []).join("\n")}
                className={`${entrada} font-mono`}
              />
            </Campo>
            <Campo rotulo="Destaques da tabela de preços" dica="Uma linha cada.">
              <textarea
                name="highlights"
                rows={5}
                defaultValue={(base?.highlights ?? []).join("\n")}
                className={entrada}
              />
            </Campo>
          </div>
          <div className="mt-4">
            <Campo
              rotulo="Por que esta versão existe"
              dica="É a resposta a “por que meu preço mudou?”. Vale escrever."
            >
              <textarea
                name="notes"
                rows={2}
                defaultValue={base?.notes ?? ""}
                className={entrada}
              />
            </Campo>
          </div>
        </section>

        {!rascunho && (
          <section className="rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="text-sm font-semibold">Entrada em vigor</h2>
            <div className="mt-4 max-w-xs">
              <Campo
                rotulo="A partir de (AAAA-MM-DD, UTC)"
                dica="Vazio = agora. Data futura cria um rascunho, ainda editável."
              >
                <input name="aPartirDe" placeholder="2027-01-01" className={entrada} />
              </Campo>
            </div>
            <p className="mt-4 flex gap-2 text-xs text-slate-500">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                A versão vigente é encerrada nesta mesma data, sem lacuna. Quem
                já assinou continua na versão que assinou — isto vale para
                contrato novo.
              </span>
            </p>
          </section>
        )}

        <button className="rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-medium text-white">
          {rascunho ? "Salvar rascunho" : "Criar versão"}
        </button>
      </form>
    </div>
  );
}
