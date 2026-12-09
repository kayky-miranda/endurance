"use client";

import { Fragment, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  FileText,
  Settings,
  Loader2,
  CheckCircle2,
  XCircle,
  Clock,
  ExternalLink,
  AlertTriangle,
  Search,
  RotateCw,
  History,
  Zap,
  Download,
  WifiOff,
  Ban,
} from "lucide-react";
import {
  emitNfceAction,
  cancelNfceAction,
  saveFiscalConfigAction,
  type FiscalConfigInput,
} from "./fiscal-actions";
import {
  historicoFiscalAction,
  reenviarNotaAction,
  salvarEmissaoAutomaticaAction,
} from "./fiscal-emission-actions";
import { lookupCnpjAction } from "./lookup-actions";
import CertificateCard from "./certificate-card";
import type {
  NfceRow,
  NfceRowStatus,
  FiscalConfigView,
} from "@/lib/endurance/fiscal-service";

const brl = (n: number) =>
  n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

const STATUS: Record<
  NfceRowStatus,
  { label: string; cls: string; icon: typeof Clock }
> = {
  autorizada: {
    label: "Autorizada",
    cls: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
    icon: CheckCircle2,
  },
  cancelada: {
    label: "Cancelada",
    cls: "bg-slate-500/15 text-slate-600 dark:text-slate-300",
    icon: XCircle,
  },
  processando: {
    label: "Processando",
    cls: "bg-sky-500/15 text-sky-600 dark:text-sky-400",
    icon: Loader2,
  },
  pendente: {
    label: "Pendente",
    cls: "bg-amber-500/15 text-amber-600 dark:text-amber-400",
    icon: Clock,
  },
  erro: {
    label: "Sem comunicação",
    cls: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
    icon: WifiOff,
  },
  rejeitada: {
    label: "Rejeitada",
    cls: "bg-red-500/15 text-red-600 dark:text-red-400",
    icon: Ban,
  },
  sem_nota: {
    label: "Sem nota",
    cls: "bg-slate-500/10 text-slate-500 dark:text-slate-400",
    icon: FileText,
  },
};

const FILTRO_STATUS: { v: string; label: string }[] = [
  { v: "", label: "Todos os status" },
  { v: "autorizada", label: "Autorizadas" },
  { v: "rejeitada", label: "Rejeitadas" },
  { v: "erro", label: "Sem comunicação" },
  { v: "processando", label: "Processando" },
  { v: "pendente", label: "Pendentes" },
  { v: "cancelada", label: "Canceladas" },
  { v: "sem_nota", label: "Sem nota" },
];

interface Filtros {
  de: string;
  ate: string;
  status: string;
  q: string;
  modelo: string;
  venda: string;
}

type Evento = {
  tipo: string;
  detalhe: string;
  modelo: string;
  actor: string;
  em: string;
};

export default function FiscalClient({
  slug,
  rows,
  config,
  automatica = false,
  comFalha = 0,
  produtosSemNcm = 0,
  filtros = { de: "", ate: "", status: "", q: "", modelo: "", venda: "" },
}: {
  slug: string;
  rows: NfceRow[];
  config: FiscalConfigView;
  automatica?: boolean;
  comFalha?: number;
  produtosSemNcm?: number;
  filtros?: Filtros;
}) {
  const router = useRouter();
  const [showConfig, setShowConfig] = useState(!config.configured);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [historico, setHistorico] = useState<{
    saleId: string;
    eventos: Evento[];
  } | null>(null);
  const [autoBusy, setAutoBusy] = useState(false);

  async function emit(saleId: string) {
    setBusy(saleId);
    setError(null);
    setAviso(null);
    const res = await emitNfceAction(saleId);
    setBusy(null);
    if (res.ok) {
      router.push(`/espaco/${slug}/nfce/${res.docId}`);
    } else {
      setError(res.error);
      router.refresh();
    }
  }

  async function reenviar(saleId: string) {
    setBusy(saleId);
    setError(null);
    setAviso(null);
    const res = await reenviarNotaAction(saleId);
    setBusy(null);
    if (!res.ok) setError(res.error);
    else if (res.view.status !== "autorizada") setError(res.view.mensagem);
    else setAviso(res.view.mensagem);
    router.refresh();
  }

  async function verHistorico(saleId: string) {
    if (historico?.saleId === saleId) {
      setHistorico(null);
      return;
    }
    setBusy(`h:${saleId}`);
    const res = await historicoFiscalAction(saleId);
    setBusy(null);
    if (res.ok) setHistorico({ saleId, eventos: res.eventos });
    else setError(res.error);
  }

  async function alternarAutomatica() {
    setAutoBusy(true);
    setError(null);
    const res = await salvarEmissaoAutomaticaAction(!automatica);
    setAutoBusy(false);
    if (res.ok) router.refresh();
    else setError(res.error);
  }

  async function cancel(docId: string) {
    const motivo = window.prompt(
      "Justificativa do cancelamento (mínimo 15 caracteres):",
    );
    if (motivo === null) return;
    setBusy(docId);
    setError(null);
    const res = await cancelNfceAction(docId, motivo);
    setBusy(null);
    if (res.ok) router.refresh();
    else setError(res.error ?? "Falha ao cancelar.");
  }

  const inputCls =
    "rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 outline-none focus:border-brand-500 dark:border-ink-600 dark:bg-ink-950 dark:text-slate-200";

  return (
    <div className="space-y-5">
      {!config.configured && (
        <div className="flex items-start gap-3 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-700 dark:text-amber-300">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
          <div>
            <p className="font-semibold">Dados fiscais incompletos</p>
            <p className="mt-0.5 text-amber-700/80 dark:text-amber-300/80">
              Informe CNPJ, razão social e credenciais do CSC para emitir NFC-e.
            </p>
          </div>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-600 dark:text-red-400"
        >
          {error}
        </div>
      )}
      {aviso && (
        <div
          role="status"
          className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-700 dark:text-emerald-300"
        >
          {aviso}
        </div>
      )}

      {/* Emissão no ato da venda: a escolha que mais muda o dia do caixa. */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-ink-700 dark:bg-ink-900">
        <div className="flex items-start gap-3">
          <Zap
            className={`mt-0.5 h-5 w-5 shrink-0 ${automatica ? "text-emerald-500" : "text-slate-400"}`}
          />
          <div>
            <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
              Emissão automática no PDV{" "}
              <span
                className={`ml-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${automatica ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400" : "bg-slate-500/10 text-slate-500"}`}
              >
                {automatica ? "ligada" : "desligada"}
              </span>
            </p>
            <p className="mt-0.5 max-w-xl text-xs text-slate-500 dark:text-slate-400">
              {automatica
                ? "A NFC-e é transmitida assim que a venda é finalizada. Se a SEFAZ não responder, a venda segue e a nota é reenviada sozinha."
                : "Desligada, o caixa emite a nota com um clique logo após a venda."}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={alternarAutomatica}
          disabled={autoBusy}
          aria-pressed={automatica}
          className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition disabled:opacity-50 ${automatica ? "border border-slate-200 text-slate-600 hover:border-red-400 hover:text-red-500 dark:border-ink-600 dark:text-slate-300" : "bg-brand-500 text-white hover:bg-brand-600"}`}
        >
          {autoBusy && <Loader2 className="h-4 w-4 animate-spin" />}
          {automatica ? "Desligar" : "Ligar emissão automática"}
        </button>
      </div>

      {(comFalha > 0 || produtosSemNcm > 0) && (
        <div className="grid gap-3 sm:grid-cols-2">
          {comFalha > 0 && (
            <Link
              href={`/espaco/${slug}/m/nfce?status=rejeitada`}
              className="flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/5 p-3 text-sm text-red-700 transition hover:bg-red-500/10 dark:text-red-300"
            >
              <Ban className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                <strong>{comFalha}</strong>{" "}
                {comFalha === 1 ? "nota precisa" : "notas precisam"} de atenção
                (rejeitadas ou sem comunicação). Ver lista.
              </span>
            </Link>
          )}
          {produtosSemNcm > 0 && (
            <Link
              href={`/espaco/${slug}/m/produtos`}
              className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm text-amber-700 transition hover:bg-amber-500/10 dark:text-amber-300"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                <strong>{produtosSemNcm}</strong>{" "}
                {produtosSemNcm === 1 ? "produto sem" : "produtos sem"} NCM de 8
                dígitos.{" "}
                {config.defaultNcm
                  ? `Saem com o NCM padrão ${config.defaultNcm} — confira com a contabilidade.`
                  : "Sem NCM padrão, a nota desses itens é recusada."}
              </span>
            </Link>
          )}
        </div>
      )}

      <div className="flex items-center justify-between">
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Ambiente:{" "}
          <span className="font-medium text-slate-700 dark:text-slate-200">
            {config.ambiente === "1" ? "Produção" : "Homologação"}
          </span>{" "}
          · Série {config.serie} · Próximo nº {config.proxNumero}
        </p>
        <button
          onClick={() => setShowConfig((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-sm text-slate-600 transition hover:border-brand-500 hover:text-brand-500 dark:border-ink-600 dark:text-slate-300"
        >
          <Settings className="h-4 w-4" />
          Configuração fiscal
        </button>
      </div>

      {showConfig && (
        <ConfigForm
          config={config}
          onSaved={() => {
            setShowConfig(false);
            router.refresh();
          }}
        />
      )}

      {config.configured && (
        <CertificateCard
          validoAte={config.certValidoAte}
          habilitado={config.certHabilitado}
        />
      )}

      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-ink-700 dark:bg-ink-900">
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
          <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">
            Documentos fiscais
            <span className="ml-2 font-normal text-slate-400">
              notas de cada venda
            </span>
          </p>
          {/* Filtros na URL (GET): a busca roda no servidor e o link pode ser
              compartilhado com a contabilidade. */}
          <form method="get" className="flex flex-wrap items-center gap-2">
            {filtros.venda && (
              <input type="hidden" name="venda" value={filtros.venda} />
            )}
            <input
              type="date"
              name="de"
              defaultValue={filtros.de}
              aria-label="De"
              className={inputCls}
            />
            <input
              type="date"
              name="ate"
              defaultValue={filtros.ate}
              aria-label="Até"
              className={inputCls}
            />
            <select
              name="status"
              defaultValue={filtros.status}
              aria-label="Status"
              className={inputCls}
            >
              {FILTRO_STATUS.map((o) => (
                <option key={o.v} value={o.v}>
                  {o.label}
                </option>
              ))}
            </select>
            <select
              name="modelo"
              defaultValue={filtros.modelo}
              aria-label="Tipo de documento"
              className={inputCls}
            >
              <option value="">NFC-e e NF-e</option>
              <option value="65">NFC-e (65)</option>
              <option value="55">NF-e (55)</option>
            </select>
            <input
              type="search"
              name="q"
              defaultValue={filtros.q}
              placeholder="Cliente ou código da venda"
              aria-label="Buscar cliente ou venda"
              className={`${inputCls} w-48`}
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1 rounded-lg bg-brand-500 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-brand-600"
            >
              <Search className="h-3.5 w-3.5" />
              Filtrar
            </button>
            {(filtros.de ||
              filtros.ate ||
              filtros.status ||
              filtros.q ||
              filtros.modelo ||
              filtros.venda) && (
              <Link
                href={`/espaco/${slug}/m/nfce`}
                className="text-xs text-slate-500 underline"
              >
                limpar
              </Link>
            )}
          </form>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-y border-slate-100 text-left text-xs uppercase tracking-wider text-slate-400 dark:border-ink-800">
                <th className="px-5 py-2.5 font-medium">Venda</th>
                <th className="px-5 py-2.5 font-medium">Cliente</th>
                <th className="px-5 py-2.5 font-medium">Total</th>
                <th className="px-5 py-2.5 font-medium">Documento</th>
                <th className="px-5 py-2.5 font-medium">Status</th>
                <th className="px-5 py-2.5 text-right font-medium">Ações</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && (
                <tr>
                  <td
                    colSpan={6}
                    className="px-5 py-10 text-center text-slate-400"
                  >
                    Nenhuma venda encontrada.
                  </td>
                </tr>
              )}
              {rows.map((r) => {
                const st = STATUS[r.status];
                const Icon = st.icon;
                const loading =
                  busy !== null && (busy === r.saleId || busy === r.docId);
                const doc = r.modelo === "55" ? "NF-e" : "NFC-e";
                const aberto = historico?.saleId === r.saleId;
                return (
                  <Fragment key={r.saleId}>
                    <tr
                      data-sale={r.saleId}
                      className="border-b border-slate-100 last:border-0 dark:border-ink-800"
                    >
                      <td className="px-5 py-3 text-slate-500 dark:text-slate-400">
                        <span className="block font-medium text-slate-700 dark:text-slate-200">
                          #{r.saleId.slice(-6).toUpperCase()}
                        </span>
                        {r.quando}
                      </td>
                      <td className="px-5 py-3 text-slate-600 dark:text-slate-300">
                        {r.cliente}
                      </td>
                      <td className="px-5 py-3 font-medium text-slate-700 dark:text-slate-200">
                        {brl(r.total)}
                      </td>
                      <td className="px-5 py-3 text-slate-500 dark:text-slate-400">
                        {doc}
                        {r.numero ? ` nº ${r.numero}` : ""}
                        {r.simulado && (
                          <span className="mt-0.5 block text-[10px] font-semibold uppercase text-amber-600 dark:text-amber-400">
                            simulada
                          </span>
                        )}
                      </td>
                      <td className="px-5 py-3">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium ${st.cls}`}
                        >
                          <Icon
                            className={`h-3.5 w-3.5 ${r.status === "processando" ? "animate-spin" : ""}`}
                          />
                          {st.label}
                        </span>
                        {r.ultimoErro &&
                          (r.status === "rejeitada" || r.status === "erro") && (
                            <span className="mt-1 block max-w-xs text-[11px] text-slate-500 dark:text-slate-400">
                              {r.ultimoErro}
                            </span>
                          )}
                      </td>
                      <td className="px-5 py-3">
                        <div className="flex items-center justify-end gap-2">
                          {r.docId && r.status !== "sem_nota" && (
                            <>
                              <Link
                                href={`/espaco/${slug}/nfce/${r.docId}`}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-600 transition hover:border-brand-500 hover:text-brand-500 dark:border-ink-600 dark:text-slate-300"
                              >
                                <ExternalLink className="h-3.5 w-3.5" />
                                DANFE
                              </Link>
                              <a
                                href={`/espaco/${slug}/nfce/${r.docId}/xml`}
                                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-600 transition hover:border-brand-500 hover:text-brand-500 dark:border-ink-600 dark:text-slate-300"
                              >
                                <Download className="h-3.5 w-3.5" />
                                XML
                              </a>
                            </>
                          )}
                          {(r.status === "sem_nota" ||
                            r.status === "pendente" ||
                            (r.status === "cancelada" && !r.docId)) && (
                            <button
                              onClick={() => emit(r.saleId)}
                              disabled={loading || !config.configured}
                              title={
                                !config.configured
                                  ? "Complete o cadastro do estabelecimento para emitir — veja as pendências acima."
                                  : undefined
                              }
                              className="inline-flex items-center gap-1 rounded-lg bg-brand-500 px-2.5 py-1.5 text-xs font-medium text-white transition hover:bg-brand-600 disabled:opacity-40"
                            >
                              {loading ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <FileText className="h-3.5 w-3.5" />
                              )}
                              Emitir
                            </button>
                          )}
                          {(r.status === "rejeitada" ||
                            r.status === "erro" ||
                            r.status === "cancelada") && (
                            <button
                              onClick={() => reenviar(r.saleId)}
                              disabled={loading}
                              title={
                                r.status === "cancelada"
                                  ? "Emite uma nova nota para esta venda (a cancelada fica arquivada)."
                                  : "Transmite de novo. Corrija o motivo da rejeição antes."
                              }
                              className="inline-flex items-center gap-1 rounded-lg border border-brand-500/40 px-2.5 py-1.5 text-xs font-medium text-brand-600 transition hover:bg-brand-500/10 disabled:opacity-40 dark:text-brand-400"
                            >
                              {loading ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <RotateCw className="h-3.5 w-3.5" />
                              )}
                              {r.status === "cancelada" ? "Emitir de novo" : "Reenviar"}
                            </button>
                          )}
                          {r.status === "autorizada" && r.docId && (
                            <button
                              onClick={() => cancel(r.docId!)}
                              disabled={loading}
                              title={r.prazoCancelamento}
                              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs transition disabled:opacity-40 ${
                                r.podeCancelar
                                  ? "border-red-200 text-red-500 hover:bg-red-500/10 dark:border-red-500/30"
                                  : "border-slate-200 text-slate-400 hover:bg-slate-500/10 dark:border-ink-600"
                              }`}
                            >
                              {loading ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <XCircle className="h-3.5 w-3.5" />
                              )}
                              Cancelar
                            </button>
                          )}
                          {r.status !== "sem_nota" && (
                            <button
                              onClick={() => verHistorico(r.saleId)}
                              aria-expanded={aberto}
                              title="Histórico fiscal desta venda"
                              className="inline-flex items-center rounded-lg border border-slate-200 p-1.5 text-slate-500 transition hover:border-brand-500 hover:text-brand-500 dark:border-ink-600"
                            >
                              {busy === `h:${r.saleId}` ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <History className="h-3.5 w-3.5" />
                              )}
                              <span className="sr-only">Histórico</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                    {aberto && (
                      <tr className="bg-slate-50 dark:bg-ink-950/50">
                        <td colSpan={6} className="px-5 py-3">
                          {historico!.eventos.length === 0 ? (
                            <p className="text-xs text-slate-400">
                              Sem eventos registrados (venda anterior ao
                              histórico fiscal).
                            </p>
                          ) : (
                            <ol className="space-y-1 text-xs">
                              {historico!.eventos.map((e, i) => (
                                <li
                                  key={i}
                                  className="flex flex-wrap gap-x-2 text-slate-600 dark:text-slate-300"
                                >
                                  <span className="font-mono text-slate-400">
                                    {new Date(e.em).toLocaleString("pt-BR")}
                                  </span>
                                  <span className="font-semibold">{e.tipo}</span>
                                  <span>{e.detalhe}</span>
                                  {e.actor && (
                                    <span className="text-slate-400">
                                      · {e.actor}
                                    </span>
                                  )}
                                </li>
                              ))}
                            </ol>
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

function ConfigForm({
  config,
  onSaved,
}: {
  config: FiscalConfigView;
  onSaved: () => void;
}) {
  const [form, setForm] = useState<FiscalConfigInput>({
    cnpj: config.cnpj,
    razaoSocial: config.razaoSocial,
    nomeFantasia: config.nomeFantasia,
    ie: config.ie,
    crt: config.crt,
    uf: config.uf,
    municipio: config.municipio,
    cMun: config.cMun,
    serie: config.serie,
    ambiente: config.ambiente,
    cscId: config.cscId,
    csc: config.csc,
    provider: config.provider,
    defaultNcm: config.defaultNcm,
  });
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [looking, setLooking] = useState(false);

  function set<K extends keyof FiscalConfigInput>(
    k: K,
    v: FiscalConfigInput[K],
  ) {
    setForm((f) => ({ ...f, [k]: v }));
  }

  async function fillFromCnpj() {
    setErr(null);
    setLooking(true);
    const res = await lookupCnpjAction(form.cnpj);
    setLooking(false);
    if (!res.ok) {
      setErr(res.error);
      return;
    }
    const d = res.data;
    setForm((f) => ({
      ...f,
      razaoSocial: d.razaoSocial || f.razaoSocial,
      nomeFantasia: d.nomeFantasia || f.nomeFantasia,
      municipio: d.city || f.municipio,
      uf: d.state || f.uf,
      cMun: d.codigoMunicipioIbge || f.cMun,
    }));
    if (d.situacao && d.situacao.toUpperCase() !== "ATIVA")
      setErr(`Atenção: situação cadastral na Receita é "${d.situacao}".`);
  }

  function save() {
    setErr(null);
    start(async () => {
      const res = await saveFiscalConfigAction(form);
      if (res.ok) onSaved();
      else setErr(res.error ?? "Falha ao salvar.");
    });
  }

  const inputCls =
    "w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-800 outline-none focus:border-brand-500 dark:border-ink-600 dark:bg-ink-950 dark:text-slate-100";

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-ink-700 dark:bg-ink-900">
      <h2 className="mb-4 flex items-center gap-2 text-sm font-semibold text-slate-800 dark:text-slate-100">
        <Settings className="h-4 w-4 text-brand-500" />
        Dados do emitente (NFC-e)
      </h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="CNPJ">
          <div className="flex gap-2">
            <input
              value={form.cnpj}
              onChange={(e) => set("cnpj", e.target.value)}
              placeholder="00.000.000/0000-00"
              className={inputCls}
            />
            <button
              type="button"
              onClick={fillFromCnpj}
              disabled={looking}
              title="Buscar dados na Receita (preenche razão social, município e cód. IBGE)"
              className="flex shrink-0 items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 text-sm font-medium text-slate-600 hover:border-brand-500 hover:text-brand-500 disabled:opacity-50 dark:border-ink-600 dark:text-slate-300"
            >
              {looking ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Search className="h-4 w-4" />
              )}
              Buscar
            </button>
          </div>
        </Field>
        <Field label="Inscrição estadual">
          <input
            value={form.ie}
            onChange={(e) => set("ie", e.target.value)}
            className={inputCls}
          />
        </Field>
        <Field label="Razão social">
          <input
            value={form.razaoSocial}
            onChange={(e) => set("razaoSocial", e.target.value)}
            className={inputCls}
          />
        </Field>
        <Field label="Nome fantasia">
          <input
            value={form.nomeFantasia}
            onChange={(e) => set("nomeFantasia", e.target.value)}
            className={inputCls}
          />
        </Field>
        <Field label="Município">
          <input
            value={form.municipio}
            onChange={(e) => set("municipio", e.target.value)}
            className={inputCls}
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="UF">
            <input
              value={form.uf}
              onChange={(e) => set("uf", e.target.value)}
              maxLength={2}
              className={inputCls}
            />
          </Field>
          <Field label="Cód. IBGE munic.">
            <input
              value={form.cMun}
              onChange={(e) => set("cMun", e.target.value)}
              className={inputCls}
            />
          </Field>
        </div>
        <Field label="Regime tributário">
          <select
            value={form.crt}
            onChange={(e) => set("crt", e.target.value)}
            className={inputCls}
          >
            <option value="1">Simples Nacional</option>
            <option value="3">Regime Normal</option>
          </select>
        </Field>
        <Field label="Ambiente">
          <select
            value={form.ambiente}
            onChange={(e) => set("ambiente", e.target.value)}
            className={inputCls}
          >
            <option value="2">Homologação</option>
            <option value="1">Produção</option>
          </select>
        </Field>
        <Field label="Série">
          <input
            type="number"
            value={form.serie}
            onChange={(e) => set("serie", Number(e.target.value))}
            className={inputCls}
          />
        </Field>
        <Field label="ID do CSC">
          <input
            value={form.cscId}
            onChange={(e) => set("cscId", e.target.value)}
            className={inputCls}
          />
        </Field>
        <Field label="CSC (token)">
          <input
            value={form.csc}
            onChange={(e) => set("csc", e.target.value)}
            placeholder="Código de Segurança do Contribuinte"
            className={inputCls}
          />
        </Field>
        <Field label="Emissão">
          <select
            value={form.provider}
            onChange={(e) => set("provider", e.target.value)}
            className={inputCls}
          >
            <option value="">Simulada (protótipo)</option>
            <option value="focusnfe">Real · Focus NFe</option>
          </select>
        </Field>
        <Field label="NCM padrão dos produtos">
          <input
            value={form.defaultNcm}
            onChange={(e) => set("defaultNcm", e.target.value)}
            maxLength={8}
            placeholder="8 dígitos (ex.: 22021000)"
            className={inputCls}
          />
        </Field>
      </div>

      {form.provider === "focusnfe" && (
        <p className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
          Emissão real via Focus NFe. Em <strong>Homologação</strong> as notas
          não têm valor fiscal. A produção exige certificado A1 cadastrado no
          provedor e liberação no servidor — só ligue após validar em
          homologação.
        </p>
      )}

      {err && <p className="mt-3 text-sm text-red-500">{err}</p>}

      <div className="mt-4 flex justify-end">
        <button
          onClick={save}
          disabled={pending}
          className="inline-flex items-center gap-2 rounded-xl bg-brand-500 px-4 py-2 text-sm font-medium text-white transition hover:bg-brand-600 disabled:opacity-50"
        >
          {pending && <Loader2 className="h-4 w-4 animate-spin" />}
          Salvar dados fiscais
        </button>
      </div>
    </div>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs text-slate-500">{label}</span>
      {children}
    </label>
  );
}
