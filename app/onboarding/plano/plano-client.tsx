"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { ArrowRight, Check, Loader2 } from "lucide-react";
import { BrandMark } from "@/app/components/BrandMark";
import { Progress } from "../signup-client";
import { escolherPlanoAction } from "../contratacao-actions";
import { precoEmTexto } from "@/lib/endurance/plan-price-text";
import type { PrecoVitrine } from "@/lib/endurance/plan-showcase-types";

interface PlanoView {
  id: string;
  name: string;
  description: string;
  preco: PrecoVitrine;
  destaques: string[];
  seats: number;
  featured: boolean;
}

/**
 * Etapa 3 — escolha do plano.
 *
 * Os 7 dias grátis não aparecem como um plano à parte de propósito: eles são
 * condição do plano escolhido, e oferecer "Teste" como quarta opção faria o
 * cliente escolher e depois descobrir que precisa escolher de novo. Por isso o
 * preço de cada card já vem acompanhado de quando ele começa a valer.
 */
export default function PlanoClient({
  planos,
  diasDeTeste,
}: {
  planos: PlanoView[];
  diasDeTeste: number;
}) {
  const [pendente, startTransition] = useTransition();
  const [escolhido, setEscolhido] = useState<string | null>(null);
  const [erro, setErro] = useState("");

  const cobrancaEm = new Date();
  cobrancaEm.setDate(cobrancaEm.getDate() + diasDeTeste);
  const data = cobrancaEm.toLocaleDateString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });

  function escolher(id: string) {
    setErro("");
    setEscolhido(id);
    startTransition(async () => {
      const r = await escolherPlanoAction(id);
      if (!r.ok) {
        setErro(r.error ?? "Não consegui registrar o plano.");
        setEscolhido(null);
        return;
      }
      window.location.assign("/onboarding/pagamento");
    });
  }

  return (
    <main className="mx-auto min-h-screen w-full max-w-5xl px-5 py-10 sm:py-14">
      <Link href="/" className="mb-8 flex items-center gap-2.5">
        <span className="grid h-8 w-8 place-items-center rounded-lg bg-brand-500/15 text-brand-300 ring-1 ring-brand-500/30">
          <BrandMark className="h-6 w-6" />
        </span>
        <span className="font-semibold tracking-tight text-slate-100">
          ENDURANCE
        </span>
      </Link>

      <Progress current={3} />

      <section className="mt-8">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-100 sm:text-3xl">
          Escolha seu plano
        </h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-slate-400">
          Todos começam com <strong className="text-slate-200">
            {diasDeTeste} dias grátis
          </strong>
          . Você informa o cartão no passo seguinte, nada é cobrado hoje, e a
          primeira cobrança acontece em{" "}
          <strong className="text-slate-200">{data}</strong> — no valor do plano
          que escolher aqui.
        </p>
      </section>

      <div className="mt-8 grid gap-4 md:grid-cols-3">
        {planos.map((p) => {
          const carregando = pendente && escolhido === p.id;
          const preco = precoEmTexto(p.preco);
          return (
            <article
              key={p.id}
              className={`flex flex-col rounded-2xl border p-5 transition ${
                p.featured
                  ? "border-brand-500/60 bg-ink-900/80"
                  : "border-ink-700 bg-ink-900/40"
              }`}
            >
              {p.featured && (
                <span className="mb-3 w-fit rounded-full bg-brand-500/15 px-2.5 py-1 text-[11px] font-medium text-brand-300">
                  Mais escolhido
                </span>
              )}
              <h2 className="text-lg font-semibold text-slate-100">{p.name}</h2>
              <p className="mt-1 text-xs leading-relaxed text-slate-500">
                {p.description}
              </p>

              <p className="mt-4 flex items-baseline gap-1">
                <span className="text-3xl font-bold tracking-tight text-slate-100">
                  {preco.principal}
                </span>
                {preco.sufixo && (
                  <span className="text-sm text-slate-500">
                    {preco.sufixo}
                  </span>
                )}
              </p>
              {/* A parte variável fica no card, do mesmo tamanho da fixa.
                  Enterrá-la num rodapé é como o cliente assina achando que
                  paga R$ 149,90 e recebe R$ 249,90 no primeiro mês bom. */}
              {preco.variavel && (
                <p className="mt-1 text-sm font-semibold text-brand-300">
                  {preco.variavel}
                </p>
              )}
              {preco.teto && (
                <p className="mt-0.5 text-[11px] text-slate-400">
                  Assinatura limitada a {preco.teto.replace("até ", "")}
                </p>
              )}
              <p className="mt-1 text-[11px] text-slate-500">
                a partir de {data}
              </p>

              <ul className="mt-4 flex-1 space-y-2">
                {p.destaques.map((f) => (
                  <li key={f} className="flex gap-2 text-xs text-slate-300">
                    <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-brand-400" />
                    <span>{f}</span>
                  </li>
                ))}
              </ul>

              <button
                type="button"
                onClick={() => escolher(p.id)}
                disabled={pendente}
                className={`mt-5 inline-flex items-center justify-center gap-2 rounded-xl px-4 py-3 text-sm font-semibold transition disabled:opacity-60 ${
                  p.featured
                    ? "bg-brand-500 text-ink-950 hover:bg-brand-400"
                    : "border border-ink-600 bg-ink-900/60 text-slate-100 hover:border-brand-500/60"
                }`}
              >
                {carregando ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : null}
                {carregando ? "Salvando…" : `Começar com o ${p.name}`}
                {!carregando && <ArrowRight className="h-4 w-4" />}
              </button>
            </article>
          );
        })}
      </div>

      {erro && (
        <p
          role="alert"
          className="mt-5 rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-300"
        >
          {erro}
        </p>
      )}

      <p className="mt-6 text-center text-xs text-slate-500">
        Cancele antes de {data} e você não paga nada. Dá para trocar de plano
        depois, dentro do sistema.
      </p>
    </main>
  );
}
