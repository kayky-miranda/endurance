"use client";

import { useState, useTransition } from "react";
import { precoEmTexto } from "@/lib/endurance/plan-price-text";
import Link from "next/link";
import { ArrowLeft, Check, CreditCard, Loader2, Lock } from "lucide-react";
import { BrandMark } from "@/app/components/BrandMark";
import { Progress } from "../signup-client";
import {
  contratarAction,
  trocarPlanoAction,
  type DadosCartao,
} from "../contratacao-actions";

/**
 * Etapa 4 — confirmação da contratação. É aqui que o cadastro termina.
 *
 * O bloco de avisos no topo não é enfeite; cada linha responde a uma pergunta
 * que o cliente faria antes de digitar o número do cartão:
 *
 *   "por que preciso de cartão?"  → o cartão é necessário para começar
 *   "vou pagar agora?"            → os 7 primeiros dias são gratuitos
 *   "quando vão me cobrar?"       → a data exata da primeira cobrança
 *   "quanto?"                     → o valor, e de qual plano
 *
 * Esconder qualquer uma delas atrás de um link vira cobrança-surpresa, que é o
 * motivo nº 1 de estorno em assinatura.
 */
export default function PagamentoClient({
  plano,
  diasDeTeste,
  emailDoTitular,
  documento,
}: {
  plano: {
    id: string;
    name: string;
    /** Parte fixa, em centavos. */
    mensalidadeCents: number;
    /** Base points sobre o faturamento. 0 = plano sem parte variável. */
    percentualBps: number;
    /** Teto da assinatura, em centavos. 0 = sem teto. */
    tetoCents: number;
  };
  diasDeTeste: number;
  emailDoTitular: string;
  documento: string;
}) {
  const [pendente, startTransition] = useTransition();
  const [erro, setErro] = useState("");
  const [recusado, setRecusado] = useState(false);
  const [sucesso, setSucesso] = useState<null | {
    slug?: string;
    cardBrand?: string;
    cardLast4?: string;
  }>(null);

  const [form, setForm] = useState({
    holderName: "",
    number: "",
    expiryMonth: "",
    expiryYear: "",
    ccv: "",
    holderEmail: emailDoTitular,
    holderCpfCnpj: documento,
    holderPostalCode: "",
    holderAddressNumber: "",
    holderPhone: "",
  });

  const cobrancaEm = new Date();
  cobrancaEm.setDate(cobrancaEm.getDate() + diasDeTeste);
  const data = cobrancaEm.toLocaleDateString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
  // Formatação pela MESMA função da vitrine e do onboarding. Escrever o
  // percentual à mão aqui já rendeu "0,%" em vez de "0,5%" — um texto que o
  // cliente lê no instante anterior a digitar o cartão.
  const preco = precoEmTexto({
    forma: plano.percentualBps > 0 ? "hibrido" : "fixo",
    mensalidadeCents: plano.mensalidadeCents,
    percentualBps: plano.percentualBps,
    tetoCents: plano.tetoCents,
  });
  const valor = preco.principal;

  const set =
    (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) =>
      setForm((f) => ({ ...f, [k]: e.target.value }));

  function enviar(e: React.FormEvent) {
    e.preventDefault();
    setErro("");
    setRecusado(false);
    startTransition(async () => {
      const r = await contratarAction({
        ...form,
        number: form.number.replace(/\D/g, ""),
        holderCpfCnpj: form.holderCpfCnpj.replace(/\D/g, ""),
        holderPostalCode: form.holderPostalCode.replace(/\D/g, ""),
      } as DadosCartao);

      if (!r.ok) {
        setErro(r.error ?? "Não consegui confirmar o cartão.");
        setRecusado(Boolean(r.recusado));
        return;
      }
      // Sucesso mostrado ANTES de sair da tela: o cliente acabou de autorizar
      // uma cobrança futura e merece ver a confirmação, não um salto mudo para
      // o painel.
      setSucesso({
        slug: r.slug,
        cardBrand: r.cardBrand,
        cardLast4: r.cardLast4,
      });
    });
  }

  function voltarParaPlanos() {
    startTransition(async () => {
      await trocarPlanoAction();
      window.location.assign("/onboarding/plano");
    });
  }

  if (sucesso) {
    return (
      <main className="mx-auto min-h-screen w-full max-w-lg px-5 py-10 sm:py-14">
        <Marca />
        <Progress current={4} />
        <section className="mt-10 rounded-2xl border border-brand-500/40 bg-ink-900/60 p-6 text-center">
          <span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-brand-500/15 text-brand-300">
            <Check className="h-6 w-6" />
          </span>
          <h1 className="mt-4 text-2xl font-semibold tracking-tight text-slate-100">
            Cadastro concluído
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-slate-400">
            Seus {diasDeTeste} dias grátis do {plano.name} começam agora.
            {sucesso.cardLast4
              ? ` Cartão ${sucesso.cardBrand ?? ""} ••••${sucesso.cardLast4} guardado com segurança.`
              : ""}
          </p>
          <dl className="mt-5 space-y-2 rounded-xl border border-ink-700 bg-ink-950/40 p-4 text-left text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500">Cobrado hoje</dt>
              <dd className="font-medium text-slate-100">R$ 0,00</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500">Primeira cobrança</dt>
              <dd className="font-medium text-slate-100">{data}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500">Valor a partir dela</dt>
              <dd className="font-medium text-slate-100">{valor} por mês</dd>
            </div>
          </dl>
          <a
            href={`/espaco/${sucesso.slug ?? ""}`}
            className="mt-6 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-brand-500 px-6 py-3 text-sm font-semibold text-ink-950 transition hover:bg-brand-400"
          >
            Entrar no sistema
          </a>
        </section>
      </main>
    );
  }

  return (
    <main className="mx-auto min-h-screen w-full max-w-lg px-5 py-10 sm:py-14">
      <Marca />
      <Progress current={4} />

      <section className="mt-8">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-100 sm:text-3xl">
          Confirme a contratação
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-slate-400">
          Último passo. Depois dele o sistema está liberado.
        </p>
      </section>

      {/* As informações obrigatórias, juntas e antes do formulário. */}
      <ul className="mt-6 space-y-2 rounded-xl border border-brand-500/40 bg-brand-500/5 p-4 text-sm text-slate-300">
        <li>
          Plano <strong className="text-slate-100">{plano.name}</strong>, com{" "}
          <strong className="text-slate-100">{diasDeTeste} dias grátis</strong>.
        </li>
        <li>
          O cartão é{" "}
          <strong className="text-slate-100">necessário para iniciar</strong> —
          mas <strong className="text-slate-100">nada é cobrado hoje</strong>.
        </li>
        <li>
          A primeira cobrança acontece em{" "}
          <strong className="text-slate-100">{data}</strong>.
        </li>
        <li>
          Valor a partir dessa data:{" "}
          <strong className="text-slate-100">{valor} por mês</strong>
          {preco.variavel && (
            <>
              {" "}
              <strong className="text-slate-100">
                {preco.variavel.replace("+ ", "mais ")} do período
              </strong>
              {preco.teto && (
                <>
                  , com a assinatura limitada a{" "}
                  <strong className="text-slate-100">
                    {preco.teto.replace("até ", "")}
                  </strong>
                </>
              )}
            </>
          )}
          .
        </li>
        <li className="text-slate-500">
          Cancele antes de {data} e você não paga nada.
        </li>
      </ul>

      <button
        type="button"
        onClick={voltarParaPlanos}
        disabled={pendente}
        className="mt-3 inline-flex items-center gap-1.5 text-xs text-slate-400 transition hover:text-slate-200 disabled:opacity-60"
      >
        <ArrowLeft className="h-3.5 w-3.5" /> Trocar de plano
      </button>

      <form onSubmit={enviar} className="mt-6 space-y-3">
        <Campo
          rotulo="Nome impresso no cartão"
          valor={form.holderName}
          onChange={set("holderName")}
          autoComplete="cc-name"
        />
        <Campo
          rotulo="Número do cartão"
          valor={form.number}
          onChange={set("number")}
          inputMode="numeric"
          autoComplete="cc-number"
          placeholder="0000 0000 0000 0000"
        />
        <div className="grid grid-cols-3 gap-3">
          <Campo
            rotulo="Mês"
            valor={form.expiryMonth}
            onChange={set("expiryMonth")}
            inputMode="numeric"
            autoComplete="cc-exp-month"
            placeholder="MM"
            maxLength={2}
          />
          <Campo
            rotulo="Ano"
            valor={form.expiryYear}
            onChange={set("expiryYear")}
            inputMode="numeric"
            autoComplete="cc-exp-year"
            placeholder="AAAA"
            maxLength={4}
          />
          <Campo
            rotulo="CVV"
            valor={form.ccv}
            onChange={set("ccv")}
            inputMode="numeric"
            autoComplete="cc-csc"
            maxLength={4}
          />
        </div>

        <p className="pt-2 text-[11px] uppercase tracking-wider text-slate-500">
          Dados do titular
        </p>
        <Campo
          rotulo="CPF ou CNPJ do responsável"
          valor={form.holderCpfCnpj}
          onChange={set("holderCpfCnpj")}
          inputMode="numeric"
        />
        <div className="grid grid-cols-2 gap-3">
          <Campo
            rotulo="E-mail"
            valor={form.holderEmail}
            onChange={set("holderEmail")}
            type="email"
          />
          <Campo
            rotulo="Telefone"
            valor={form.holderPhone}
            onChange={set("holderPhone")}
            inputMode="tel"
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Campo
            rotulo="CEP"
            valor={form.holderPostalCode}
            onChange={set("holderPostalCode")}
            inputMode="numeric"
          />
          <Campo
            rotulo="Número"
            valor={form.holderAddressNumber}
            onChange={set("holderAddressNumber")}
            inputMode="numeric"
          />
        </div>

        {erro && (
          <div
            role="alert"
            className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-300"
          >
            <p>{erro}</p>
            {recusado && (
              <p className="mt-1 text-xs text-red-300/80">
                Nada foi cobrado. Confira os dados ou use outro cartão — seu
                cadastro continua salvo.
              </p>
            )}
          </div>
        )}

        <button
          type="submit"
          disabled={pendente}
          className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-brand-500 px-6 py-3 text-sm font-semibold text-ink-950 transition hover:bg-brand-400 disabled:opacity-60"
        >
          {pendente ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" /> Validando cartão…
            </>
          ) : (
            <>
              <CreditCard className="h-4 w-4" /> Começar {diasDeTeste} dias
              grátis
            </>
          )}
        </button>

        <p className="flex items-center justify-center gap-1.5 text-center text-xs text-slate-500">
          <Lock className="h-3 w-3" />
          Nenhuma cobrança hoje. Primeira cobrança em {data}.
        </p>
        <p className="text-center text-[11px] leading-relaxed text-slate-600">
          Os dados do cartão são enviados ao nosso provedor de pagamentos e não
          ficam guardados no ENDURANCE.
        </p>
      </form>
    </main>
  );
}

function Marca() {
  return (
    <Link href="/" className="mb-8 flex items-center gap-2.5">
      <span className="grid h-8 w-8 place-items-center rounded-lg bg-brand-500/15 text-brand-300 ring-1 ring-brand-500/30">
        <BrandMark className="h-6 w-6" />
      </span>
      <span className="font-semibold tracking-tight text-slate-100">
        ENDURANCE
      </span>
    </Link>
  );
}

function Campo({
  rotulo,
  valor,
  onChange,
  ...rest
}: {
  rotulo: string;
  valor: string;
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
} & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs text-slate-400">{rotulo}</span>
      <input
        value={valor}
        onChange={onChange}
        required
        className="w-full rounded-xl border border-ink-700 bg-ink-950/60 px-3 py-2.5 text-sm text-slate-100 outline-none transition placeholder:text-slate-600 focus:border-brand-500/60"
        {...rest}
      />
    </label>
  );
}
