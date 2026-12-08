"use client";

import { Fragment, useState, useTransition, type ReactNode } from "react";
import { precoEmTexto } from "@/lib/endurance/plan-price-text";
import type { PlanoVitrine } from "@/lib/endurance/plan-showcase-types";
import { useRouter } from "next/navigation";
import {
  CreditCard,
  Check,
  Crown,
  AlertTriangle,
  Loader2,
  Users,
  CalendarClock,
  ArrowUpRight,
  ArrowDownRight,
  RefreshCw,
  XCircle,
  Receipt,
  ChevronRight,
} from "lucide-react";
import {
  formatPlanPrice,
  seatsLabel,
  statusLabel,
  planLabel,

  type PlanId,
  type BillingView,
  type InvoiceView,
} from "@/lib/endurance/billing";
import BillingDocumentCard from "./billing-document-card";
import { textoDoCartao } from "@/lib/endurance/billing-card-text";
import {
  changePlanAction,
  cancelSubscriptionAction,
  resumeSubscriptionAction,
} from "./billing-actions";

const BRL = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
});

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("pt-BR", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(new Date(iso));
}

const STATUS_TONE: Record<string, string> = {
  active:
    "bg-emerald-500/15 text-emerald-600 ring-emerald-500/30 dark:text-emerald-300",
  trialing:
    "bg-brand-500/15 text-brand-600 ring-brand-500/30 dark:text-brand-300",
  past_due:
    "bg-amber-500/15 text-amber-600 ring-amber-500/30 dark:text-amber-300",
  canceled: "bg-red-500/15 text-red-600 ring-red-500/30 dark:text-red-300",
};

const INVOICE_TONE: Record<string, string> = {
  paga: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300",
  pendente: "bg-amber-500/15 text-amber-600 dark:text-amber-300",
  falhou: "bg-red-500/15 text-red-600 dark:text-red-300",
};

const PLAN_ORDER: PlanId[] = [
  "starter",
  "professional",
  "business",
  "enterprise",
];

export default function BillingClient({
  plans,
  billing,
  invoices,
  seatsUsed,
  previa,
}: {
  slug: string;
  plans: PlanoVitrine[];
  billing: BillingView;
  invoices: InvoiceView[];
  seatsUsed: number;
  /** Cartão de prévia do ciclo, renderizado no servidor. */
  previa?: ReactNode;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [busyPlan, setBusyPlan] = useState<string | null>(null);
  // Fatura expandida nas linhas. Só faturas de fechamento de ciclo têm linhas;
  // as antigas (troca de plano) não abrem, e a seta não aparece nelas.
  const [aberta, setFaturaAberta] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(
    null,
  );
  // Checkout recusado por falta do CPF/CNPJ: leva o cliente ao campo em vez de
  // deixá-lo procurar onde resolver.
  const [pedirDocumento, setPedirDocumento] = useState(0);

  const current = plans.find((p) => p.id === billing.plan) ?? plans[0];
  const seatLimit = current.seats; // 0 = ilimitado
  const overSeats = seatLimit > 0 && seatsUsed > seatLimit;
  const seatPct =
    seatLimit > 0
      ? Math.min(100, Math.round((seatsUsed / seatLimit) * 100))
      : 0;

  function run(
    fn: () => Promise<{
      ok: boolean;
      error?: string;
      redirectUrl?: string | null;
      pendingPayment?: boolean;
      needsDocument?: boolean;
    }>,
    plan?: string,
  ) {
    setMsg(null);
    setBusyPlan(plan ?? "__sub__");
    startTransition(async () => {
      const res = await fn();
      setBusyPlan(null);
      if (res.ok) {
        if (res.redirectUrl) {
          // Checkout do gateway: leva o cliente para pagar a 1ª cobrança.
          // O plano só muda quando o webhook confirmar o pagamento.
          window.location.href = res.redirectUrl;
          return;
        }
        setMsg({
          tone: "ok",
          text: res.pendingPayment
            ? "Cobrança criada — o plano será ativado após a confirmação do pagamento."
            : "Assinatura atualizada.",
        });
        router.refresh();
      } else {
        setMsg({
          tone: "err",
          text: res.error ?? "Não foi possível concluir.",
        });
        if (res.needsDocument) setPedirDocumento((n) => n + 1);
      }
    });
  }

  /**
   * Subida ou descida — comparando PREÇO, não posição na lista.
   *
   * A posição não serve porque o plano ATUAL pode não estar na vitrine: quem
   * está num plano `legacy` (Business, Professional) não o vê entre as
   * opções, `indexOf` devolve -1, e toda troca vira "fazer upgrade". Visto
   * na tela: um cliente do Business (R$ 349,00) recebia "Fazer upgrade" no
   * Flex de R$ 149,90, que é uma DESCIDA — e o botão o empurrava para ela
   * chamando-a de melhoria.
   *
   * Compara-se a parte fixa, que é o compromisso mensal garantido. O
   * percentual de um plano híbrido depende do faturamento e não é comparável
   * de antemão; quem precisa dessa conta tem a prévia do ciclo logo acima.
   */
  function sentidoDaTroca(p: PlanoVitrine): number {
    const atual = billing.planPriceCents;
    const destino =
      p.preco.forma === "sob-consulta" ? atual : p.preco.mensalidadeCents;
    return destino - atual;
  }

  return (
    <div className="mx-auto max-w-6xl space-y-8">
      {/* Cabeçalho */}
      <div className="flex items-start gap-3">
        <div className="grid h-11 w-11 place-items-center rounded-xl bg-brand-500/15 text-brand-500 ring-1 ring-brand-500/30">
          <CreditCard className="h-5 w-5" />
        </div>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">
            Plano e cobrança
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Gerencie o plano contratado, os limites do espaço e as faturas.
          </p>
        </div>
      </div>

      {msg && (
        <div
          className={`rounded-lg border px-4 py-3 text-sm ${
            msg.tone === "ok"
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
              : "border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300"
          }`}
        >
          {msg.text}
        </div>
      )}

      <BillingDocumentCard
        initial={billing.billingDocument}
        highlight={pedirDocumento > 0}
        key={pedirDocumento}
      />

      {/* Checkout iniciado mas ainda sem pagamento confirmado: o plano só
          muda quando o webhook do gateway confirmar. */}
      {billing.pendingPlan && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-700 dark:text-amber-300">
          Pagamento pendente: a mudança para o plano{" "}
          <strong>
            {plans.find((p) => p.id === billing.pendingPlan)?.name ??
              billing.pendingPlan}
          </strong>{" "}
          será aplicada assim que o pagamento for confirmado. Enquanto isso, seu
          plano atual permanece ativo. Se desistir, basta não concluir o
          pagamento — nada será alterado.
        </div>
      )}

      {/* Resumo da assinatura */}
      <section className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-ink-800 dark:bg-ink-900">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Plano atual
            </p>
            <div className="mt-1 flex items-center gap-2">
              {/* Nome e preço vêm da assinatura, não de `current` (que é o
                  catálogo TypeScript): plano novo não existe lá, e `asPlanId`
                  o transformava em "Teste / Grátis" na tela enquanto a fatura
                  cobrava o valor real. */}
              <span className="text-xl font-bold">{billing.planName}</span>
              <span
                className={`rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ${
                  STATUS_TONE[billing.status] ?? STATUS_TONE.active
                }`}
              >
                {statusLabel(billing.status)}
              </span>
            </div>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              {billing.planPriceCents > 0
                ? `${BRL.format(billing.planPriceCents / 100)} /mês`
                : formatPlanPrice(0)}
            </p>
          </div>

          <div className="flex flex-col items-end gap-1 text-sm">
            <span className="inline-flex items-center gap-1.5 text-slate-500 dark:text-slate-400">
              <CalendarClock className="h-4 w-4" />
              {billing.cancelAtPeriodEnd ? "Acesso até" : "Renova em"}{" "}
              <span className="font-medium text-slate-700 dark:text-slate-200">
                {formatDate(billing.currentPeriodEnd)}
              </span>
            </span>
            {billing.virtual && (
              <span className="text-xs text-slate-400">
                Período de avaliação — escolha um plano para ativar.
              </span>
            )}
          </div>
        </div>

        {/* Uso de assentos */}
        <div className="mt-6">
          <div className="flex items-center justify-between text-sm">
            <span className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
              <Users className="h-4 w-4" /> Usuários
            </span>
            <span
              className={
                overSeats
                  ? "font-semibold text-red-600 dark:text-red-300"
                  : "text-slate-500 dark:text-slate-400"
              }
            >
              {seatsUsed} de {seatsLabel(seatLimit)}
            </span>
          </div>
          {seatLimit > 0 && (
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-ink-800">
              <div
                className={`h-full rounded-full ${
                  overSeats ? "bg-red-500" : "bg-brand-500"
                }`}
                style={{ width: `${Math.max(6, seatPct)}%` }}
              />
            </div>
          )}
          {overSeats && (
            <p className="mt-2 inline-flex items-center gap-1.5 text-xs text-red-600 dark:text-red-300">
              <AlertTriangle className="h-3.5 w-3.5" />
              Você ultrapassou o limite do plano. Faça upgrade para regularizar.
            </p>
          )}
        </div>

        {/* Forma de pagamento: o cadastro promete cartão, data da primeira
            cobrança e "cancelar no teste não custa nada" — aqui o cliente
            reencontra as três depois de cadastrar. */}
        {!billing.virtual && <FormaDePagamento billing={billing} />}

        {/* Cancelamento / reativação */}
        {!billing.virtual && (
          <div className="mt-6 border-t border-slate-100 pt-4 dark:border-ink-800">
            {billing.cancelAtPeriodEnd ? (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="inline-flex items-center gap-2 text-sm text-amber-600 dark:text-amber-300">
                  <AlertTriangle className="h-4 w-4" />
                  Renovação cancelada — o acesso encerra em{" "}
                  {formatDate(billing.currentPeriodEnd)}.
                </p>
                <button
                  onClick={() => run(resumeSubscriptionAction)}
                  disabled={pending}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-brand-500 px-3.5 py-2 text-sm font-medium text-white transition hover:bg-brand-600 disabled:opacity-60"
                >
                  {pending && busyPlan === "__sub__" ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <RefreshCw className="h-4 w-4" />
                  )}
                  Reativar renovação
                </button>
              </div>
            ) : (
              <button
                onClick={() => run(cancelSubscriptionAction)}
                disabled={pending}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3.5 py-2 text-sm font-medium text-slate-600 transition hover:border-red-300 hover:text-red-600 disabled:opacity-60 dark:border-ink-700 dark:text-slate-300"
              >
                {pending && busyPlan === "__sub__" ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <XCircle className="h-4 w-4" />
                )}
                Cancelar assinatura
              </button>
            )}
          </div>
        )}
      </section>

      {/* Prévia do ciclo: entre o plano atual e a escolha de plano, porque é
          aí que ela responde à pergunta que o cliente tem ao ver o plano —
          "quanto vou pagar neste ciclo?". É um nó de servidor, montado na
          página: este componente é cliente e não pode consultar o banco. */}
      {previa}

      {/* Comparativo de planos */}
      <section>
        <h2 className="mb-4 text-lg font-semibold">Escolha seu plano</h2>
        <div
          className={`grid gap-4 ${
            plans.length >= 4 ? "lg:grid-cols-4" : "lg:grid-cols-3"
          }`}
        >
          {plans.map((p) => {
            const isCurrent = p.id === billing.planIdReal && !billing.virtual;
            const direction = sentidoDaTroca(p);
            const busy = pending && busyPlan === p.id;
            const preco = precoEmTexto(p.preco);
            return (
              <div
                key={p.id}
                className={`relative flex flex-col rounded-2xl border bg-white p-5 dark:bg-ink-900 ${
                  isCurrent
                    ? "border-brand-500 ring-1 ring-brand-500"
                    : p.featured
                      ? "border-brand-300 dark:border-brand-500/40"
                      : "border-slate-200 dark:border-ink-800"
                }`}
              >
                {p.featured && !isCurrent && (
                  <span className="absolute -top-2.5 left-5 inline-flex items-center gap-1 rounded-full bg-brand-500 px-2.5 py-0.5 text-[11px] font-semibold text-white">
                    <Crown className="h-3 w-3" /> Recomendado
                  </span>
                )}
                {isCurrent && (
                  <span className="absolute -top-2.5 left-5 rounded-full bg-emerald-500 px-2.5 py-0.5 text-[11px] font-semibold text-white">
                    Plano atual
                  </span>
                )}

                <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                  {p.name}
                </p>
                <div className="mt-1.5 flex items-baseline gap-1">
                  <span className="text-2xl font-bold">{preco.principal}</span>
                  {preco.sufixo && (
                    <span className="text-xs text-slate-400">
                      {preco.sufixo}
                    </span>
                  )}
                </div>
                {/* Mesmo peso do número grande: ver D24. */}
                {preco.variavel && (
                  <p className="mt-1 text-sm font-semibold text-brand-600 dark:text-brand-400">
                    {preco.variavel}
                  </p>
                )}
                {preco.teto && (
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                    Assinatura limitada a {preco.teto.replace("até ", "")}
                  </p>
                )}
                <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                  {p.description}
                </p>

                <ul className="mt-4 flex-1 space-y-2 text-sm">
                  {p.destaques.map((f) => (
                    <li key={f} className="flex items-start gap-2">
                      <Check className="mt-0.5 h-4 w-4 shrink-0 text-brand-500" />
                      <span className="text-slate-600 dark:text-slate-300">
                        {f}
                      </span>
                    </li>
                  ))}
                </ul>

                <div className="mt-5">
                  {isCurrent ? (
                    <button
                      disabled
                      className="w-full rounded-lg border border-slate-200 py-2 text-sm font-medium text-slate-400 dark:border-ink-700"
                    >
                      Plano atual
                    </button>
                  ) : p.contactSales ? (
                    <a
                      href="mailto:vendas@endurance.app?subject=Plano%20Enterprise"
                      className="block w-full rounded-lg border border-slate-200 py-2 text-center text-sm font-medium text-slate-600 transition hover:border-brand-500 hover:text-brand-500 dark:border-ink-700 dark:text-slate-300"
                    >
                      Falar com vendas
                    </a>
                  ) : (
                    <button
                      onClick={() => run(() => changePlanAction(p.id), p.id)}
                      disabled={pending}
                      className={`inline-flex w-full items-center justify-center gap-1.5 rounded-lg py-2 text-sm font-medium transition disabled:opacity-60 ${
                        p.featured
                          ? "bg-brand-500 text-white hover:bg-brand-600"
                          : "border border-slate-200 text-slate-700 hover:border-brand-500 hover:text-brand-500 dark:border-ink-700 dark:text-slate-200"
                      }`}
                    >
                      {busy ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : direction > 0 ? (
                        <ArrowUpRight className="h-4 w-4" />
                      ) : (
                        <ArrowDownRight className="h-4 w-4" />
                      )}
                      {direction > 0
                        ? "Fazer upgrade"
                        : direction < 0
                          ? "Mudar para este plano"
                          : "Mudar plano"}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Histórico de faturas */}
      <section className="rounded-2xl border border-slate-200 bg-white dark:border-ink-800 dark:bg-ink-900">
        <div className="flex items-center gap-2 border-b border-slate-100 px-6 py-4 dark:border-ink-800">
          <Receipt className="h-4 w-4 text-slate-400" />
          <h2 className="text-sm font-semibold">Histórico de faturas</h2>
        </div>
        {invoices.length === 0 ? (
          <p className="px-6 py-10 text-center text-sm text-slate-400">
            Nenhuma fatura emitida ainda.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wider text-slate-400">
                  <th className="w-8 px-2 py-3" />
                  <th className="px-6 py-3 font-medium">Fatura</th>
                  <th className="px-6 py-3 font-medium">Plano</th>
                  <th className="px-6 py-3 font-medium">Período</th>
                  <th className="px-6 py-3 font-medium">Emitida</th>
                  <th className="px-6 py-3 text-right font-medium">Valor</th>
                  <th className="px-6 py-3 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-ink-800">
                {invoices.map((inv) => (
                  <Fragment key={inv.id}>
                  <tr
                    className={
                      inv.lines.length > 0
                        ? "cursor-pointer hover:bg-slate-50 dark:hover:bg-ink-800/50"
                        : ""
                    }
                    onClick={() =>
                      inv.lines.length > 0 &&
                      setFaturaAberta(aberta === inv.id ? null : inv.id)
                    }
                  >
                    <td className="px-2 py-3 text-slate-400">
                      {inv.lines.length > 0 && (
                        <ChevronRight
                          className={`h-4 w-4 transition-transform ${
                            aberta === inv.id ? "rotate-90" : ""
                          }`}
                        />
                      )}
                    </td>
                    <td className="px-6 py-3 font-medium text-slate-700 dark:text-slate-200">
                      {inv.number}
                    </td>
                    <td className="px-6 py-3 text-slate-500 dark:text-slate-400">
                      {inv.planName}
                    </td>
                    <td className="px-6 py-3 text-slate-500 dark:text-slate-400">
                      {formatDate(inv.periodStart)} –{" "}
                      {formatDate(inv.periodEnd)}
                    </td>
                    <td className="px-6 py-3 text-slate-500 dark:text-slate-400">
                      {formatDate(inv.issuedAt)}
                    </td>
                    <td className="px-6 py-3 text-right font-medium text-slate-700 dark:text-slate-200">
                      {BRL.format(inv.amount)}
                    </td>
                    <td className="px-6 py-3">
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                          INVOICE_TONE[inv.status] ?? INVOICE_TONE.pendente
                        }`}
                      >
                        {inv.status}
                      </span>
                    </td>
                  </tr>
                  {aberta === inv.id && (
                    <tr className="bg-slate-50/70 dark:bg-ink-800/30">
                      <td />
                      <td colSpan={5} className="px-6 py-4">
                        <table className="w-full max-w-xl text-sm">
                          <tbody className="divide-y divide-slate-200 dark:divide-ink-700">
                            {inv.lines.map((l, i) => (
                              <tr key={i}>
                                <td className="py-1.5 pr-4 text-slate-600 dark:text-slate-300">
                                  {l.descricao}
                                  {l.quantidade > 1 && (
                                    <span className="ml-2 text-xs text-slate-400">
                                      {l.quantidade} ×{" "}
                                      {BRL.format(l.unitarioCents / 100)}
                                    </span>
                                  )}
                                </td>
                                <td className="py-1.5 text-right tabular-nums text-slate-700 dark:text-slate-200">
                                  {BRL.format(l.totalCents / 100)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        {inv.vendasElegiveisCents > 0 && (
                          <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
                            Base do percentual neste ciclo:{" "}
                            {BRL.format(inv.vendasElegiveisCents / 100)}.
                          </p>
                        )}
                      </td>
                    </tr>
                  )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function FormaDePagamento({ billing }: { billing: BillingView }) {
  const t = textoDoCartao(billing);
  return (
    <div className="mt-6 border-t border-slate-100 pt-4 dark:border-ink-800">
      <div className="flex flex-wrap items-start justify-between gap-3 text-sm">
        <span className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
          <CreditCard className="h-4 w-4" /> Forma de pagamento
        </span>
        <div className="text-right">
          <p
            className={
              billing.temCartao
                ? "font-medium text-slate-700 dark:text-slate-200"
                : "text-slate-500 dark:text-slate-400"
            }
          >
            {t.titulo}
          </p>
          {t.primeiraCobranca && (
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              {t.primeiraCobranca}
            </p>
          )}
          {t.avisoDoTeste && (
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              {t.avisoDoTeste}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
