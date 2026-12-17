"use client";

import { useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  Clock,
  FileDown,
  KanbanSquare,
  LayoutDashboard,
  Loader2,
  Plus,
  RefreshCw,
  Settings,
  ShieldCheck,
  Table2,
  ThumbsDown,
  ThumbsUp,
  Undo2,
  Upload,
  UserX,
} from "lucide-react";
import type { Cartao, Coluna } from "@/lib/endurance/purchasing-board";
import type { SortState } from "@/lib/endurance/sorting";
import {
  aprovarEmLoteAction,
  decidirPedidoAction,
  importarXmlEntradaAction,
  reenviarAprovacaoAction,
  sincronizarDfeAction,
} from "../compras-actions";
import FilterBar, { type FilterField } from "../filter-bar";
import { SortableTh } from "../sortable-header";

const brl = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/** Uma cor por etapa, usada em tudo: borda, contador e etiqueta da tabela. */
const COR: Record<string, { barra: string; chip: string }> = {
  requisicao: { barra: "bg-slate-400", chip: "bg-slate-500/10 text-slate-600 dark:text-slate-300" },
  pedido: { barra: "bg-brand-500", chip: "bg-brand-500/10 text-brand-700 dark:text-brand-300" },
  aprovacao: { barra: "bg-violet-500", chip: "bg-violet-500/10 text-violet-700 dark:text-violet-300" },
  faturado: { barra: "bg-amber-500", chip: "bg-amber-500/10 text-amber-700 dark:text-amber-300" },
  recebido: { barra: "bg-sky-500", chip: "bg-sky-500/10 text-sky-700 dark:text-sky-300" },
  conferido: { barra: "bg-emerald-500", chip: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" },
};
const TOM: Record<string, string> = {
  erro: "bg-red-500/10 text-red-600 dark:text-red-400",
  aviso: "bg-amber-500/10 text-amber-700 dark:text-amber-300",
  info: "bg-slate-500/10 text-slate-600 dark:text-slate-300",
};
const botao =
  "inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 transition hover:border-brand-500 hover:text-brand-600 disabled:opacity-50 dark:border-ink-600 dark:bg-ink-900 dark:text-slate-200";

type Msg = { tom: "ok" | "erro"; texto: string } | null;

interface Props {
  slug: string;
  vista: "quadro" | "tabela" | "painel";
  colunas: Coluna[];
  campos: FilterField[];
  pendencias: { atrasados: number; aprovar: number; divergencias: number; semFornecedor: number };
  etapa: string;
  pagina: number;
  ord: SortState;
  dfe: { disponivel: boolean; motivo: string; ultimaConsulta: string | null; ultimoErro: string; ambiente: string | null };
  podeGerenciar: boolean;
  podeAprovar: boolean;
  podeConfigurar: boolean;
}

/**
 * Para onde o cartão pode ir arrastando. Arrastar nunca pula regra: aprova pelo
 * mesmo caminho do botão, ou abre o documento, onde recebimento e conferência
 * são feitos de fato.
 */
function destino(k: Cartao, coluna: string, p: { podeAprovar: boolean; podeGerenciar: boolean }): string | null {
  if (coluna === "aprovacao") return p.podeAprovar ? "pedido" : null;
  if (coluna === "pedido") return k.reenviar && p.podeGerenciar ? "aprovacao" : null;
  if (k.tipo === "nota" && p.podeGerenciar) return coluna === "faturado" ? "recebido" : coluna === "recebido" ? "conferido" : null;
  return null;
}

export default function QuadroCompras(p: Props) {
  const router = useRouter();
  const sp = useSearchParams();
  const [msg, setMsg] = useState<Msg>(null);
  const [sync, startSync] = useTransition();
  const [importando, setImportando] = useState(false);
  const [lote, setLote] = useState(false);
  const arquivo = useRef<HTMLInputElement>(null);
  // Celular: etapa escolhida; sem escolha, a primeira que tem documento.
  const [escolhida, setSel] = useState<string | null>(null);
  const sel = escolhida ?? (p.colunas.find((c) => c.total > 0) ?? p.colunas[0]).id;
  const [arrasta, setArrasta] = useState<{ k: Cartao; de: string; para: string } | null>(null);
  const base = `/espaco/${p.slug}/m`;

  const url = (muda: Record<string, string>) => {
    const q = new URLSearchParams(sp.toString());
    q.delete("pagina");
    for (const [k, v] of Object.entries(muda)) if (v) q.set(k, v); else q.delete(k);
    return `${base}/compras${q.size ? `?${q}` : ""}`;
  };

  function sincronizar() {
    setMsg(null);
    startSync(async () => {
      const r = await sincronizarDfeAction();
      if ("pulou" in r && r.pulou) setMsg({ tom: "ok", texto: r.pulou });
      else if (!r.ok) setMsg({ tom: "erro", texto: explicarDfe(r.error ?? "Falha na captura.") });
      else {
        const rr = r as { novos: number; ctes: number; cancelados: number };
        setMsg({
          tom: "ok",
          texto: `${rr.novos} NF-e e ${rr.ctes} CT-e novos capturados${rr.cancelados ? ` · ${rr.cancelados} cancelamento(s)` : ""}.`,
        });
        router.refresh();
      }
    });
  }

  async function importar(files: FileList | null) {
    if (!files?.length) return;
    setImportando(true);
    setMsg(null);
    const lidos = await Promise.all(Array.from(files).map(async (f) => ({ name: f.name, text: await f.text() })));
    const r = await importarXmlEntradaAction(lidos);
    setImportando(false);
    if (arquivo.current) arquivo.current.value = "";
    if (!r.ok) return setMsg({ tom: "erro", texto: r.error });
    setMsg({
      tom: r.erros.length ? "erro" : "ok",
      texto: `${r.novos} nota(s) na coluna Faturado${r.repetidos ? ` · ${r.repetidos} já existiam` : ""}${r.erros.length ? ` · ${r.erros.join("; ")}` : ""}`,
    });
    router.refresh();
  }

  async function aprovarTodos(cs: Cartao[]) {
    const soma = brl(cs.reduce((a, k) => a + k.valor, 0));
    if (!window.confirm(`Aprovar ${cs.length} pedido(s), no total de ${soma}?`)) return;
    setLote(true);
    setMsg(null);
    const r = await aprovarEmLoteAction(cs.map((k) => k.id)).catch(() => ({
      ok: false as const,
      error: "Sem resposta do servidor. Recarregue antes de tentar de novo.",
    }));
    setLote(false);
    if (!r.ok) return setMsg({ tom: "erro", texto: r.error });
    const nome = new Map(cs.map((k) => [k.id, k.numero]));
    setMsg({
      tom: r.recusados.length ? "erro" : "ok",
      texto: [
        `${r.aprovados.length} aprovado(s)`,
        r.pendentes.length ? `${r.pendentes.length} aguardam outra aprovação` : "",
        ...r.recusados.map((x) => `${nome.get(x.id) ?? "Pedido"}: ${x.error}`),
      ].filter(Boolean).join(" · "),
    });
    router.refresh();
  }

  async function soltar(coluna: string) {
    const a = arrasta;
    setArrasta(null);
    if (!a || a.para !== coluna) return;
    if (a.k.tipo === "nota") return router.push(a.k.href);
    setMsg(null);
    if (coluna === "pedido") {
      if (!window.confirm(`Aprovar ${a.k.numero}, de ${brl(a.k.valor)}?`)) return;
      const r = await decidirPedidoAction(a.k.id, "aprovado", "");
      if (!r.ok) return setMsg({ tom: "erro", texto: r.error });
      setMsg({ tom: "ok", texto: `${a.k.numero}: ${r.estado === "aprovada" ? "aprovado" : "aprovação registrada — aguarda as demais"}.` });
    } else {
      const r = await reenviarAprovacaoAction(a.k.id);
      if (!r.ok) return setMsg({ tom: "erro", texto: r.error });
      setMsg({ tom: "ok", texto: `${a.k.numero}: enviado para aprovação.` });
    }
    router.refresh();
  }

  const naTabela = p.etapa ? p.colunas.filter((c) => c.id === p.etapa) : p.colunas;
  const total = naTabela.reduce((a, c) => a + c.cartoes.length, 0);
  const paginas = p.etapa ? Math.max(1, Math.ceil((naTabela[0]?.total ?? 0) / 30)) : 1;
  const rodape: Record<string, { href: string; texto: string }> = p.podeGerenciar
    ? {
        requisicao: { href: `${base}/solicitacoes`, texto: "Nova requisição" },
        pedido: { href: `${base}/pedidos_compra`, texto: "Novo pedido" },
        faturado: { href: `${base}/compras/novo-recebimento`, texto: "Novo recebimento" },
      }
    : {};
  const atencao = [
    { n: p.pendencias.atrasados, texto: "entregas atrasadas", icone: Clock, href: url({ situacao: "atrasado", vista: p.vista === "painel" ? "" : sp.get("vista") ?? "" }) },
    { n: p.pendencias.aprovar, texto: "aguardando aprovação", icone: ShieldCheck, href: url({ vista: "tabela", etapa: "aprovacao", situacao: "" }) },
    { n: p.pendencias.divergencias, texto: "notas com divergência", icone: AlertTriangle, href: url({ situacao: "divergencia", vista: p.vista === "painel" ? "" : sp.get("vista") ?? "" }) },
    { n: p.pendencias.semFornecedor, texto: "sem fornecedor cadastrado", icone: UserX, href: url({ situacao: "sem_fornecedor", vista: p.vista === "painel" ? "" : sp.get("vista") ?? "" }) },
  ].filter((x) => x.n > 0);

  return (
    <div className="space-y-4">
      {/* Vistas + ações principais */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1 dark:border-ink-700 dark:bg-ink-900" role="tablist" aria-label="Visualização">
          {([
            ["quadro", "Quadro", KanbanSquare],
            ["tabela", "Tabela", Table2],
            ["painel", "Painel", LayoutDashboard],
          ] as const).map(([v, label, Icon]) => (
            <Link
              key={v}
              href={url({ vista: v === "quadro" ? "" : v, etapa: "", ord: "", dir: "" })}
              role="tab"
              aria-selected={p.vista === v}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm transition ${p.vista === v ? "bg-brand-500 font-medium text-ink-950" : "text-slate-600 hover:text-brand-500 dark:text-slate-300"}`}
            >
              <Icon className="h-4 w-4" /> {label}
            </Link>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {p.podeGerenciar && (
            <>
              <button type="button" onClick={sincronizar} disabled={sync || !p.dfe.disponivel} title={p.dfe.disponivel ? "Buscar notas e CT-e emitidos contra o CNPJ da empresa" : p.dfe.motivo} className={botao}>
                {sync ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />} Buscar notas
              </button>
              <button type="button" onClick={() => arquivo.current?.click()} disabled={importando} className={botao}>
                {importando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />} Importar XML
              </button>
              <input ref={arquivo} type="file" accept=".xml,text/xml,application/xml" multiple hidden aria-label="Arquivos XML de notas de entrada" onChange={(e) => importar(e.target.files)} />
              <Link href={`${base}/pedidos_compra`} className="inline-flex items-center gap-1.5 rounded-xl bg-brand-500 px-4 py-2 text-sm font-semibold text-ink-950 transition hover:bg-brand-400">
                <Plus className="h-4 w-4" /> Pedido de compra
              </Link>
            </>
          )}
          {p.podeConfigurar && (
            <Link href={`${base}/compras/configuracoes`} title="Regras de aprovação e conferência" className={`${botao} px-2`}>
              <Settings className="h-4 w-4" />
              <span className="sr-only">Configurações de compras</span>
            </Link>
          )}
        </div>
      </div>

      <FilterBar placeholder="Número, fornecedor, CNPJ ou chave" fields={p.campos} />

      {atencao.length > 0 && (
        <nav aria-label="Precisa de atenção" className="flex flex-wrap gap-2">
          {atencao.map(({ n, texto, icone: Icone, href }) => (
            <Link key={texto} href={href} scroll={false} className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-3 py-1 text-xs text-amber-800 transition hover:border-amber-500 dark:text-amber-200">
              <Icone className="h-3.5 w-3.5" /> <strong>{n}</strong> {texto}
            </Link>
          ))}
        </nav>
      )}

      {msg && (
        <div role={msg.tom === "erro" ? "alert" : "status"} className={`flex items-start gap-2 rounded-xl px-4 py-3 text-sm ${msg.tom === "erro" ? "bg-red-500/10 text-red-600 dark:text-red-400" : "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"}`}>
          {msg.tom === "erro" ? <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /> : <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />}
          {msg.texto}
        </div>
      )}

      {p.vista === "quadro" && (
        <>
          {/* Tela estreita: uma etapa por vez, sem rolar para o lado. */}
          <div className="flex flex-wrap gap-1.5 lg:hidden" aria-label="Etapas">
            {p.colunas.map((c) => (
              <button key={c.id} type="button" aria-pressed={sel === c.id} onClick={() => setSel(c.id)} className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium ${sel === c.id ? "border-brand-500 bg-brand-500 text-ink-950" : "border-slate-200 bg-white text-slate-600 dark:border-ink-600 dark:bg-ink-900 dark:text-slate-300"}`}>
                {c.titulo} <span className="opacity-70">{c.total}</span>
              </button>
            ))}
          </div>
          <div className="flex gap-3 overflow-x-auto pb-1">
            {p.colunas.map((c) => {
              // Etapa vazia vira uma faixa fina em tela média: o espaço vai
              // para quem tem trabalho. Em tela larga, todas abertas.
              const fina = c.total === 0;
              const alvo = arrasta?.para === c.id;
              const rod = rodape[c.id];
              return (
                <section
                  key={c.id}
                  aria-label={c.titulo}
                  data-coluna={c.id}
                  onDragOver={(e) => { if (alvo) e.preventDefault(); }}
                  onDrop={(e) => { e.preventDefault(); void soltar(c.id); }}
                  className={`flex-col overflow-hidden rounded-2xl border bg-slate-50 transition dark:bg-ink-950/40 ${sel === c.id ? "flex" : "hidden lg:flex"} ${fina ? "min-w-0 flex-1 lg:max-2xl:w-12 lg:max-2xl:flex-none" : "min-w-0 flex-1 lg:min-w-44"} ${alvo ? "border-brand-500 ring-2 ring-brand-500/40" : "border-slate-200 dark:border-ink-700"} ${arrasta && !alvo && arrasta.de !== c.id ? "opacity-50" : ""}`}
                >
                  <div className={`h-1 shrink-0 ${COR[c.id].barra}`} />
                  {fina && (
                    <div className="hidden min-h-64 flex-1 flex-col items-center gap-2 py-3 lg:max-2xl:flex">
                      <span className="text-xs font-semibold text-slate-400">0</span>
                      <span className="text-xs font-medium text-slate-500 [writing-mode:vertical-rl] dark:text-slate-400">{c.titulo}</span>
                      {rod && (
                        <Link href={rod.href} title={rod.texto} className="mt-auto rounded-lg p-1.5 text-brand-600 hover:bg-brand-500/10">
                          <Plus className="h-4 w-4" /><span className="sr-only">{rod.texto}</span>
                        </Link>
                      )}
                    </div>
                  )}
                  <div className={`min-h-0 flex-1 flex-col ${fina ? "flex lg:max-2xl:hidden" : "flex"}`}>
                    <header className="px-3 pb-2 pt-2.5">
                      <h2 className="flex items-center justify-between gap-2 text-sm font-semibold text-slate-800 dark:text-slate-100">
                        <span className="truncate" title={c.titulo}>{c.titulo}</span>
                        <span className={`rounded-full px-2 py-0.5 text-xs ${COR[c.id].chip}`} data-contador>{c.total}</span>
                      </h2>
                      <p className="text-xs text-slate-500">{brl(c.valor)}</p>
                    </header>
                    <div className="flex max-h-[62vh] min-h-40 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2">
                      {c.cartoes.length === 0 && <p className="m-auto px-2 text-center text-xs text-slate-400">Nada nesta etapa.</p>}
                      {c.cartoes.map((k) => {
                        const para = destino(k, c.id, p);
                        return (
                          <CartaoView
                            key={k.id}
                            k={k}
                            coluna={c.id}
                            podeAprovar={p.podeAprovar}
                            podeGerenciar={p.podeGerenciar}
                            onMsg={setMsg}
                            arrasto={para ? { iniciar: () => setArrasta({ k, de: c.id, para }), fim: () => setArrasta(null) } : undefined}
                          />
                        );
                      })}
                      {c.total > c.cartoes.length && (
                        <Link href={url({ vista: "tabela", etapa: c.id })} className="px-2 py-1 text-center text-xs text-brand-600 underline">
                          Ver os {c.total} na tabela
                        </Link>
                      )}
                    </div>
                    {rod && (
                      <Link href={rod.href} className="m-2 mt-0 inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-brand-600 hover:bg-brand-500/10 dark:text-brand-300">
                        <Plus className="h-3.5 w-3.5" /> {rod.texto}
                      </Link>
                    )}
                    {c.id === "aprovacao" && p.podeAprovar && c.cartoes.length > 1 && (
                      <button type="button" disabled={lote} onClick={() => aprovarTodos(c.cartoes)} className="m-2 mt-0 inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
                        {lote ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ThumbsUp className="h-3.5 w-3.5" />}
                        Aprovar todos ({c.cartoes.length})
                      </button>
                    )}
                  </div>
                </section>
              );
            })}
          </div>
        </>
      )}

      {p.vista === "tabela" && (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-ink-700 dark:bg-ink-900">
          <div className="relative overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-100 text-left text-xs text-slate-400 dark:border-ink-800">
                  <th className="px-5 py-2.5 font-medium uppercase tracking-wider">Documento</th>
                  <SortableTh field="nome" label="Fornecedor / solicitante" sort={p.ord} />
                  <th className="px-5 py-2.5 font-medium uppercase tracking-wider">Etapa</th>
                  <SortableTh field="data" label="Data" sort={p.ord} className="max-md:hidden" />
                  <th className="px-5 py-2.5 font-medium uppercase tracking-wider max-lg:hidden">Pendências</th>
                  <SortableTh field="valor" label="Valor" sort={p.ord} align="right" />
                  <th className="px-5 py-2.5"><span className="sr-only">Ação</span></th>
                </tr>
              </thead>
              <tbody>
                {total === 0 && <tr><td colSpan={7} className="px-4 py-12 text-center text-slate-400">Nada encontrado com estes filtros.</td></tr>}
                {naTabela.flatMap((c) =>
                  c.cartoes.map((k) => (
                    <tr key={`${c.id}-${k.id}`} className="border-b border-slate-100 transition last:border-0 hover:bg-slate-50 dark:border-ink-800 dark:hover:bg-ink-800/40">
                      <td className="whitespace-nowrap px-5 py-3"><Link href={k.href} className="font-semibold text-slate-800 hover:text-brand-600 dark:text-slate-100">{k.numero}</Link>{k.itens > 0 && <span className="block text-xs text-slate-400">{k.itens} {k.itens === 1 ? "item" : "itens"}</span>}</td>
                      <td className="px-5 py-3 text-slate-700 dark:text-slate-200">{k.titulo}<span className="block text-xs text-slate-400">{k.documento}</span></td>
                      <td className="px-5 py-3"><span className={`whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium ${COR[c.id].chip}`}>{c.titulo}</span></td>
                      <td className="px-5 py-3 text-slate-500 max-md:hidden">{k.criadoEm}{(k.previsao || k.vencimento) && <span className="block text-xs text-slate-400">{k.previsao ? `para ${k.previsao}` : `vence ${k.vencimento}`}</span>}</td>
                      <td className="px-5 py-3 max-lg:hidden"><Alertas k={k} max={3} /></td>
                      <td className="whitespace-nowrap px-5 py-3 text-right font-semibold text-slate-800 dark:text-slate-100">{brl(k.valor)}</td>
                      <td className="px-5 py-3 text-right"><AcaoCartao k={k} coluna={c.id} podeAprovar={p.podeAprovar} podeGerenciar={p.podeGerenciar} onMsg={setMsg} /></td>
                    </tr>
                  )),
                )}
              </tbody>
            </table>
          </div>
          {p.etapa ? (
            <nav aria-label="Páginas" className="flex items-center justify-between px-5 py-2.5 text-xs text-slate-500">
              <span>{naTabela[0]?.total ?? 0} documento(s) · página {p.pagina} de {paginas}</span>
              <span className="flex gap-3">
                {p.pagina > 1 && <Link href={url({ pagina: p.pagina > 2 ? String(p.pagina - 1) : "" })} className="text-brand-600 underline">Anterior</Link>}
                {p.pagina < paginas && <Link href={url({ pagina: String(p.pagina + 1) })} className="text-brand-600 underline">Próxima</Link>}
              </span>
            </nav>
          ) : (
            <p className="px-5 py-2.5 text-xs text-slate-400">
              Até 30 de cada etapa. Para ver todos, com páginas, escolha a etapa:{" "}
              {p.colunas.filter((c) => c.total > 0).map((c, i) => (
                <span key={c.id}>{i > 0 && " · "}<Link href={url({ etapa: c.id })} className="text-brand-600 underline">{c.titulo} ({c.total})</Link></span>
              ))}
            </p>
          )}
        </div>
      )}

      {/* Situação da captura: informação de apoio, embaixo. */}
      <p className="text-xs text-slate-500 dark:text-slate-400">
        {p.dfe.disponivel ? (
          <>
            Captura de notas ativa ({p.dfe.ambiente === "producao" ? "produção" : "homologação"})
            {p.dfe.ultimaConsulta && ` · última consulta ${new Date(p.dfe.ultimaConsulta).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}`}
            {p.dfe.ultimoErro && <span className="text-amber-700 dark:text-amber-300"> · {explicarDfe(p.dfe.ultimoErro)}</span>}
          </>
        ) : (
          <>Captura automática de notas desligada: {p.dfe.motivo}</>
        )}
      </p>
    </div>
  );
}

/** O texto do provedor não diz ao usuário o que fazer; este diz. */
function explicarDfe(erro: string): string {
  return /cnpj do emitente n[ãa]o autorizado/i.test(erro)
    ? "O Focus ainda não reconhece o CNPJ desta empresa. Cadastre a empresa e o certificado A1 no Focus para as notas chegarem sozinhas; até lá, use Importar XML."
    : erro;
}

function Alertas({ k, max }: { k: Cartao; max: number }) {
  // O mais grave primeiro; o excedente vira "+n", com o texto no título.
  const peso = { erro: 0, aviso: 1, info: 2 };
  const l = [...k.alertas].sort((a, b) => peso[a.tom] - peso[b.tom]);
  const resto = l.slice(max);
  return (
    <div className="flex flex-wrap gap-1">
      {l.slice(0, max).map((a, i) => (
        <span key={i} className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${TOM[a.tom]}`}>{a.texto}</span>
      ))}
      {resto.length > 0 && <span title={resto.map((a) => a.texto).join("\n")} className={`rounded px-1.5 py-0.5 text-[11px] ${TOM.info}`}>+{resto.length}</span>}
    </div>
  );
}

interface AcaoProps {
  k: Cartao;
  coluna: string;
  podeAprovar: boolean;
  podeGerenciar: boolean;
  onMsg: (m: Msg) => void;
}

/** O próximo passo do documento — igual no quadro e na tabela. */
function AcaoCartao({ k, coluna, podeAprovar, podeGerenciar, onMsg }: AcaoProps) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const link = "inline-flex items-center gap-1 whitespace-nowrap text-xs font-medium text-brand-600 hover:underline disabled:opacity-50 dark:text-brand-300";

  async function decidir(decisao: "aprovado" | "reprovado" | "ajuste") {
    let note = "";
    if (decisao !== "aprovado") {
      const n = window.prompt(decisao === "reprovado" ? "Motivo da reprovação:" : "O que precisa ser ajustado?");
      if (n === null) return;
      note = n;
    }
    setBusy(true);
    const r = await decidirPedidoAction(k.id, decisao, note);
    setBusy(false);
    if (!r.ok) return onMsg({ tom: "erro", texto: r.error });
    onMsg({ tom: "ok", texto: `${k.numero}: ${decisao === "aprovado" ? (r.estado === "aprovada" ? "aprovado" : "aprovação registrada — aguarda as demais") : decisao === "reprovado" ? "reprovado" : "devolvido para ajuste"}.` });
    router.refresh();
  }
  async function reenviar() {
    setBusy(true);
    const r = await reenviarAprovacaoAction(k.id);
    setBusy(false);
    if (!r.ok) return onMsg({ tom: "erro", texto: r.error });
    onMsg({ tom: "ok", texto: `${k.numero}: enviado para aprovação.` });
    router.refresh();
  }

  if (coluna === "aprovacao" && podeAprovar)
    return (
      <div className="flex gap-1.5">
        <button type="button" disabled={busy} onClick={() => decidir("aprovado")} className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-emerald-600 px-2 py-1 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
          {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <ThumbsUp className="h-3 w-3" />} Aprovar
        </button>
        <button type="button" disabled={busy} onClick={() => decidir("ajuste")} title="Devolver para ajuste" className="rounded-lg border border-slate-200 px-2 py-1 text-slate-500 hover:text-amber-600 dark:border-ink-600">
          <Undo2 className="h-3 w-3" /><span className="sr-only">Ajuste</span>
        </button>
        <button type="button" disabled={busy} onClick={() => decidir("reprovado")} title="Reprovar" className="rounded-lg border border-slate-200 px-2 py-1 text-slate-500 hover:text-red-600 dark:border-ink-600">
          <ThumbsDown className="h-3 w-3" /><span className="sr-only">Reprovar</span>
        </button>
      </div>
    );
  if (!podeGerenciar) return null;
  if (k.tipo === "pedido" && (k.status === "aberto" || k.status === "reprovado"))
    return (
      <div className="flex flex-wrap gap-x-3 gap-y-1">
        <Link href={k.href.replace(/\/pedidos_compra\?pedido=/, "/compras/pedido/")} className={link}>Ajustar pedido</Link>
        {k.reenviar && <button type="button" disabled={busy} onClick={reenviar} className={link}><RefreshCw className="h-3 w-3" /> Enviar para aprovação</button>}
      </div>
    );
  if (k.tipo === "nota" && coluna === "faturado") return <Link href={k.href} className={link}><ClipboardList className="h-3 w-3" /> Receber</Link>;
  if (k.tipo === "nota" && coluna === "recebido") return <Link href={k.href} className={link}><FileDown className="h-3 w-3" /> Conferir</Link>;
  return null;
}

function CartaoView({ arrasto, ...p }: AcaoProps & { arrasto?: { iniciar: () => void; fim: () => void } }) {
  const { k } = p;
  const meta = [
    k.criadoEm,
    k.itens > 0 && `${k.itens} ${k.itens === 1 ? "item" : "itens"}`,
    k.previsao && `para ${k.previsao}`,
    k.vencimento && `vence ${k.vencimento}`,
    k.condicao,
    k.responsavel && k.responsavel !== k.titulo && k.responsavel,
  ].filter(Boolean);
  return (
    <article
      data-cartao={k.numero}
      draggable={Boolean(arrasto)}
      onDragStart={(e) => {
        if (!arrasto) return;
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", k.numero);
        arrasto.iniciar();
      }}
      onDragEnd={() => arrasto?.fim()}
      className={`space-y-2 rounded-xl border border-slate-200 bg-white p-3 shadow-sm transition hover:border-brand-500/60 hover:shadow dark:border-ink-700 dark:bg-ink-900 ${arrasto ? "cursor-grab active:cursor-grabbing" : ""}`}
    >
      <Link href={k.href} draggable={false} className="block">
        <p className="truncate text-sm font-semibold text-slate-800 dark:text-slate-100" title={k.titulo}>{k.titulo}</p>
        <p className="mt-0.5 flex flex-wrap items-baseline justify-between gap-x-2">
          <span className="text-xs text-slate-500">{k.numero}</span>
          <span className="text-sm font-semibold tabular-nums text-slate-800 dark:text-slate-100">{brl(k.valor)}</span>
        </p>
        {k.documento && <p className="text-[11px] text-slate-400">{k.documento}</p>}
        <p className="mt-1 text-[11px] text-slate-500">{meta.join(" · ")}</p>
      </Link>
      {k.alertas.length > 0 && <Alertas k={k} max={2} />}
      <AcaoCartao {...p} />
    </article>
  );
}
