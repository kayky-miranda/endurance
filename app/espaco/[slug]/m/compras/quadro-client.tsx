"use client";

import { useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  CheckCircle2,
  ClipboardList,
  FileDown,
  KanbanSquare,
  LayoutDashboard,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Table2,
  ThumbsDown,
  ThumbsUp,
  Undo2,
  Upload,
} from "lucide-react";
import type { Cartao, Coluna } from "@/lib/endurance/purchasing-board";
import {
  aprovarEmLoteAction,
  decidirPedidoAction,
  importarXmlEntradaAction,
  reenviarAprovacaoAction,
  sincronizarDfeAction,
} from "../compras-actions";

const brl = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

const COR: Record<string, string> = {
  requisicao: "border-t-slate-400",
  pedido: "border-t-brand-500",
  aprovacao: "border-t-violet-500",
  faturado: "border-t-amber-500",
  recebido: "border-t-sky-500",
  conferido: "border-t-emerald-500",
};
const TOM: Record<string, string> = {
  erro: "bg-red-500/10 text-red-600 dark:text-red-400",
  aviso: "bg-amber-500/10 text-amber-700 dark:text-amber-300",
  info: "bg-sky-500/10 text-sky-700 dark:text-sky-300",
};

interface Props {
  slug: string;
  vista: "quadro" | "tabela" | "painel";
  colunas: Coluna[];
  fornecedores: { id: string; name: string }[];
  centros: { id: string; name: string }[];
  produtos: { id: string; name: string }[];
  filtros: { q: string; fornecedor: string; de: string; ate: string; centro: string; produto: string };
  etapa: string;
  pagina: number;
  dfe: { disponivel: boolean; motivo: string; ultimaConsulta: string | null; ultimoErro: string; ambiente: string | null };
  podeGerenciar: boolean;
  podeAprovar: boolean;
  podeConfigurar: boolean;
}

export default function QuadroCompras(p: Props) {
  const router = useRouter();
  const [msg, setMsg] = useState<{ tom: "ok" | "erro"; texto: string } | null>(null);
  const [sync, startSync] = useTransition();
  const [importando, setImportando] = useState(false);
  const arquivo = useRef<HTMLInputElement>(null);

  const url = (vista: string, etapa = "", pagina = 1) => {
    const q = new URLSearchParams();
    if (vista !== "quadro") q.set("vista", vista);
    if (etapa) q.set("etapa", etapa);
    if (pagina > 1) q.set("pagina", String(pagina));
    for (const [k, v] of Object.entries(p.filtros)) if (v) q.set(k, v);
    const s = q.toString();
    return `/espaco/${p.slug}/m/compras${s ? `?${s}` : ""}`;
  };

  function sincronizar() {
    setMsg(null);
    startSync(async () => {
      const r = await sincronizarDfeAction();
      if ("pulou" in r && r.pulou) setMsg({ tom: "ok", texto: r.pulou });
      else if (!r.ok) setMsg({ tom: "erro", texto: r.error ?? "Falha na captura." });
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
    const lidos = await Promise.all(
      Array.from(files).map(async (f) => ({ name: f.name, text: await f.text() })),
    );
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

  const [lote, setLote] = useState(false);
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
      ]
        .filter(Boolean)
        .join(" · "),
    });
    router.refresh();
  }

  const naTabela = p.etapa ? p.colunas.filter((c) => c.id === p.etapa) : p.colunas;
  const total = naTabela.reduce((a, c) => a + c.cartoes.length, 0);
  const paginas = p.etapa ? Math.max(1, Math.ceil((naTabela[0]?.total ?? 0) / 30)) : 1;
  const base = `/espaco/${p.slug}/m`;
  const rodape: Record<string, { href: string; texto: string }> = p.podeGerenciar
    ? {
        requisicao: { href: `${base}/solicitacoes`, texto: "Nova requisição" },
        pedido: { href: `${base}/pedidos_compra`, texto: "Novo pedido" },
        faturado: { href: `${base}/compras/novo-recebimento`, texto: "Novo recebimento" },
      }
    : {};

  return (
    <div className="space-y-4">
      {/* Barra: vistas + ações */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1 dark:border-ink-700 dark:bg-ink-900" role="tablist">
          {([
            ["quadro", "Quadro", KanbanSquare],
            ["tabela", "Tabela", Table2],
            ["painel", "Painel", LayoutDashboard],
          ] as const).map(([v, label, Icon]) => (
            <Link
              key={v}
              href={url(v)}
              role="tab"
              aria-selected={p.vista === v}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm transition ${p.vista === v ? "bg-brand-500 text-white" : "text-slate-600 hover:text-brand-500 dark:text-slate-300"}`}
            >
              <Icon className="h-4 w-4" />
              {label}
            </Link>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {p.podeGerenciar && (
            <>
              <button
                type="button"
                onClick={sincronizar}
                disabled={sync || !p.dfe.disponivel}
                title={p.dfe.disponivel ? "Buscar notas e CT-e emitidos contra o CNPJ da empresa" : p.dfe.motivo}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-700 transition hover:border-brand-500 hover:text-brand-500 disabled:opacity-50 dark:border-ink-600 dark:bg-ink-900 dark:text-slate-200"
              >
                {sync ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                Buscar notas (DF-e)
              </button>
              <button
                type="button"
                onClick={() => arquivo.current?.click()}
                disabled={importando}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-700 transition hover:border-brand-500 hover:text-brand-500 disabled:opacity-50 dark:border-ink-600 dark:bg-ink-900 dark:text-slate-200"
              >
                {importando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                Importar XML
              </button>
              <input
                ref={arquivo}
                type="file"
                accept=".xml,text/xml,application/xml"
                multiple
                hidden
                aria-label="Arquivos XML de notas de entrada"
                onChange={(e) => importar(e.target.files)}
              />
              <Link href={`/espaco/${p.slug}/m/solicitacoes`} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-700 hover:border-brand-500 hover:text-brand-500 dark:border-ink-600 dark:bg-ink-900 dark:text-slate-200">
                <Plus className="h-4 w-4" />
                Requisição
              </Link>
              <Link href={`/espaco/${p.slug}/m/pedidos_compra`} className="inline-flex items-center gap-1.5 rounded-lg bg-brand-500 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-600">
                <Plus className="h-4 w-4" />
                Pedido de compra
              </Link>
            </>
          )}
          {p.podeConfigurar && (
            <Link href={`/espaco/${p.slug}/m/compras/configuracoes`} title="Regras de aprovação e conferência" className="inline-flex items-center rounded-lg border border-slate-200 bg-white p-2 text-slate-500 hover:border-brand-500 hover:text-brand-500 dark:border-ink-600 dark:bg-ink-900">
              <Settings className="h-4 w-4" />
              <span className="sr-only">Configurações de compras</span>
            </Link>
          )}
        </div>
      </div>

      {/* Situação da captura de notas */}
      <p className="text-xs text-slate-500 dark:text-slate-400">
        {p.dfe.disponivel ? (
          <>
            Captura de notas ativa ({p.dfe.ambiente === "producao" ? "produção" : "homologação"})
            {p.dfe.ultimaConsulta && ` · última consulta ${new Date(p.dfe.ultimaConsulta).toLocaleString("pt-BR")}`}
            {p.dfe.ultimoErro && <span className="text-red-500"> · {p.dfe.ultimoErro}</span>}
          </>
        ) : (
          <>Captura automática de notas desligada: {p.dfe.motivo}</>
        )}
      </p>

      {msg && (
        <div role={msg.tom === "erro" ? "alert" : "status"} className={`flex items-start gap-2 rounded-xl px-4 py-3 text-sm ${msg.tom === "erro" ? "bg-red-500/10 text-red-600 dark:text-red-400" : "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"}`}>
          {msg.tom === "erro" ? <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /> : <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />}
          {msg.texto}
        </div>
      )}

      {/* Filtros (na URL — o servidor filtra e conta) */}
      <form method="get" className="flex flex-wrap items-center gap-2">
        {p.vista !== "quadro" && <input type="hidden" name="vista" value={p.vista} />}
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input name="q" defaultValue={p.filtros.q} placeholder="Número, fornecedor, CNPJ, chave…" aria-label="Pesquisar" className="w-64 rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-3 text-sm outline-none focus:border-brand-500 dark:border-ink-600 dark:bg-ink-950 dark:text-slate-100" />
        </div>
        <select name="fornecedor" defaultValue={p.filtros.fornecedor} aria-label="Fornecedor" className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm dark:border-ink-600 dark:bg-ink-950 dark:text-slate-100">
          <option value="">Todos os fornecedores</option>
          {p.fornecedores.map((f) => (
            <option key={f.id} value={f.id}>{f.name}</option>
          ))}
        </select>
        {p.centros.length > 0 && (
          <select name="centro" defaultValue={p.filtros.centro} aria-label="Centro de custo" className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm dark:border-ink-600 dark:bg-ink-950 dark:text-slate-100">
            <option value="">Todos os centros de custo</option>
            {p.centros.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        )}
        <select name="produto" defaultValue={p.filtros.produto} aria-label="Produto" className="w-44 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm dark:border-ink-600 dark:bg-ink-950 dark:text-slate-100">
          <option value="">Todos os produtos</option>
          {p.produtos.map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </select>
        {p.vista === "tabela" && (
          <select name="etapa" defaultValue={p.etapa} aria-label="Etapa" className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm dark:border-ink-600 dark:bg-ink-950 dark:text-slate-100">
            <option value="">Todas as etapas</option>
            {p.colunas.map((c) => (
              <option key={c.id} value={c.id}>{c.titulo}</option>
            ))}
          </select>
        )}
        <input type="date" name="de" defaultValue={p.filtros.de} aria-label="De" className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm dark:border-ink-600 dark:bg-ink-950 dark:text-slate-100" />
        <input type="date" name="ate" defaultValue={p.filtros.ate} aria-label="Até" className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm dark:border-ink-600 dark:bg-ink-950 dark:text-slate-100" />
        <button type="submit" className="rounded-lg bg-slate-800 px-3 py-1.5 text-sm text-white hover:bg-slate-700 dark:bg-ink-700">Filtrar</button>
        {Object.values(p.filtros).some(Boolean) && (
          <Link href={`/espaco/${p.slug}/m/compras${p.vista !== "quadro" ? `?vista=${p.vista}` : ""}`} className="text-xs text-slate-500 underline">limpar</Link>
        )}
      </form>

      {p.vista === "quadro" && (
        <div className="-mx-1 flex snap-x gap-3 overflow-x-auto px-1 pb-3">
          {p.colunas.map((c) => (
            <section key={c.id} aria-label={c.titulo} data-coluna={c.id} className={`flex min-w-60 flex-1 snap-start flex-col rounded-2xl border border-t-4 border-slate-200 bg-slate-50 dark:border-ink-700 dark:bg-ink-950/40 ${COR[c.id]}`}>
              <header className="px-3 py-2.5">
                <h2 className="flex items-center justify-between text-sm font-semibold text-slate-800 dark:text-slate-100">
                  {c.titulo}
                  <span className="rounded-full bg-white px-2 py-0.5 text-xs font-medium text-slate-500 dark:bg-ink-800" data-contador>{c.total}</span>
                </h2>
                <p className="text-[11px] text-slate-500">{brl(c.valor)}</p>
              </header>
              <div className="flex max-h-[65vh] flex-col gap-2 overflow-y-auto px-2 pb-2">
                {c.cartoes.length === 0 && (
                  <p className="px-2 py-6 text-center text-xs text-slate-400">Nada nesta etapa.</p>
                )}
                {c.cartoes.map((k) => (
                  <CartaoView key={k.id} k={k} coluna={c.id} podeAprovar={p.podeAprovar} podeGerenciar={p.podeGerenciar} onMsg={setMsg} />
                ))}
                {c.total > c.cartoes.length && (
                  <Link href={url("tabela", c.id)} className="px-2 py-1 text-center text-xs text-brand-600 underline">
                    + {c.total - c.cartoes.length} na vista em tabela
                  </Link>
                )}
              </div>
              {rodape[c.id] && (
                <Link href={rodape[c.id].href} className="m-2 mt-auto inline-flex items-center justify-center gap-1.5 rounded-lg border border-brand-500/40 px-3 py-1.5 text-xs font-semibold text-brand-600 hover:bg-brand-500/10 dark:text-brand-300">
                  <Plus className="h-3.5 w-3.5" /> {rodape[c.id].texto}
                </Link>
              )}
              {c.id === "aprovacao" && p.podeAprovar && c.cartoes.length > 1 && (
                <button type="button" disabled={lote} onClick={() => aprovarTodos(c.cartoes)} className="m-2 mt-auto inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">
                  {lote ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ThumbsUp className="h-3.5 w-3.5" />}
                  Aprovar todos ({c.cartoes.length})
                </button>
              )}
            </section>
          ))}
        </div>
      )}

      {p.vista === "tabela" && (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-ink-700 dark:bg-ink-900">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-100 text-left text-xs uppercase tracking-wider text-slate-400 dark:border-ink-800">
                  <th className="px-4 py-2.5 font-medium">Etapa</th>
                  <th className="px-4 py-2.5 font-medium">Documento</th>
                  <th className="px-4 py-2.5 font-medium">Fornecedor / solicitante</th>
                  <th className="px-4 py-2.5 font-medium">Data</th>
                  <th className="px-4 py-2.5 font-medium">Itens</th>
                  <th className="px-4 py-2.5 text-right font-medium">Valor</th>
                  <th className="px-4 py-2.5 font-medium">Alertas</th>
                </tr>
              </thead>
              <tbody>
                {total === 0 && (
                  <tr><td colSpan={7} className="px-4 py-10 text-center text-slate-400">Nada encontrado.</td></tr>
                )}
                {naTabela.flatMap((c) =>
                  c.cartoes.map((k) => (
                    <tr key={`${c.id}-${k.id}`} className="border-b border-slate-100 last:border-0 dark:border-ink-800">
                      <td className="px-4 py-2.5 text-xs font-medium text-slate-500">{c.titulo}</td>
                      <td className="px-4 py-2.5"><Link href={k.href} className="font-medium text-slate-700 hover:text-brand-500 dark:text-slate-200">{k.numero}</Link></td>
                      <td className="px-4 py-2.5 text-slate-600 dark:text-slate-300">{k.titulo}<span className="block text-[11px] text-slate-400">{k.documento}</span></td>
                      <td className="px-4 py-2.5 text-slate-500">{k.criadoEm}</td>
                      <td className="px-4 py-2.5 text-slate-500">{k.itens}</td>
                      <td className="px-4 py-2.5 text-right font-medium text-slate-700 dark:text-slate-200">{brl(k.valor)}</td>
                      <td className="px-4 py-2.5">
                        <div className="flex flex-wrap gap-1">{k.alertas.map((a, i) => <span key={i} className={`rounded px-1.5 py-0.5 text-[10px] ${TOM[a.tom]}`}>{a.texto}</span>)}</div>
                      </td>
                    </tr>
                  )),
                )}
              </tbody>
            </table>
          </div>
          {p.etapa ? (
            <nav aria-label="Páginas" className="flex items-center justify-between px-4 py-2 text-xs text-slate-500">
              <span>{naTabela[0]?.total ?? 0} documento(s) · página {p.pagina} de {paginas}</span>
              <span className="flex gap-3">
                {p.pagina > 1 && <Link href={url("tabela", p.etapa, p.pagina - 1)} className="text-brand-600 underline">Anterior</Link>}
                {p.pagina < paginas && <Link href={url("tabela", p.etapa, p.pagina + 1)} className="text-brand-600 underline">Próxima</Link>}
              </span>
            </nav>
          ) : (
            <p className="px-4 py-2 text-[11px] text-slate-400">
              Os 30 mais recentes de cada etapa. Escolha uma etapa no filtro para ver todos, com páginas.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function CartaoView({
  k,
  coluna,
  podeAprovar,
  podeGerenciar,
  onMsg,
}: {
  k: Cartao;
  coluna: string;
  podeAprovar: boolean;
  podeGerenciar: boolean;
  onMsg: (m: { tom: "ok" | "erro"; texto: string }) => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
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
  return (
    <article data-cartao={k.numero} className="rounded-xl border border-slate-200 bg-white p-3 text-xs shadow-sm transition hover:border-brand-500 dark:border-ink-700 dark:bg-ink-900">
      <Link href={k.href} className="block">
        <p className="flex items-center justify-between gap-2">
          <span className="font-semibold text-slate-800 dark:text-slate-100">{k.numero}</span>
          <span className="font-medium text-slate-700 dark:text-slate-200">{brl(k.valor)}</span>
        </p>
        <p className="mt-0.5 truncate text-[13px] font-medium text-slate-700 dark:text-slate-200">{k.titulo}</p>
        {k.documento && <p className="text-[11px] text-slate-400">{k.documento}</p>}
        <p className="mt-1 flex flex-wrap gap-x-2 text-[11px] text-slate-500">
          <span>{k.criadoEm}</span>
          {k.itens > 0 && <span>{k.itens} {k.itens === 1 ? "item" : "itens"}</span>}
          {k.previsao && <span>entrega {k.previsao}</span>}
          {k.condicao && <span>{k.condicao}</span>}
          {k.vencimento && <span>vence {k.vencimento}</span>}
          {k.responsavel && <span>· {k.responsavel}</span>}
        </p>
      </Link>
      {k.alertas.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {k.alertas.map((a, i) => (
            <span key={i} className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${TOM[a.tom]}`}>{a.texto}</span>
          ))}
        </div>
      )}
      {k.tipo === "pedido" && (k.status === "aberto" || k.status === "reprovado") && podeGerenciar && (
        <Link href={k.href.replace(/\/pedidos_compra\?pedido=/, "/compras/pedido/")} className="mr-3 mt-2 inline-flex items-center gap-1 text-[11px] font-medium text-brand-600 hover:underline">
          Ajustar pedido
        </Link>
      )}
      {k.reenviar && podeGerenciar && (
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            const r = await reenviarAprovacaoAction(k.id);
            setBusy(false);
            if (!r.ok) return onMsg({ tom: "erro", texto: r.error });
            onMsg({ tom: "ok", texto: `${k.numero}: enviado para aprovação.` });
            router.refresh();
          }}
          className="mt-2 inline-flex items-center gap-1 text-[11px] font-medium text-brand-600 hover:underline disabled:opacity-50"
        >
          <RefreshCw className="h-3 w-3" /> Enviar para aprovação
        </button>
      )}
      {coluna === "aprovacao" && podeAprovar && (
        <div className="mt-2 flex gap-1.5 border-t border-slate-100 pt-2 dark:border-ink-800">
          <button type="button" disabled={busy} onClick={() => decidir("aprovado")} className="inline-flex flex-1 items-center justify-center gap-1 rounded-md bg-emerald-500 px-2 py-1 text-[11px] font-semibold text-white hover:bg-emerald-600 disabled:opacity-50">
            {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <ThumbsUp className="h-3 w-3" />} Aprovar
          </button>
          <button type="button" disabled={busy} onClick={() => decidir("ajuste")} title="Devolver para ajuste" className="rounded-md border border-slate-200 px-2 py-1 text-slate-500 hover:text-amber-600 dark:border-ink-600">
            <Undo2 className="h-3 w-3" /><span className="sr-only">Ajuste</span>
          </button>
          <button type="button" disabled={busy} onClick={() => decidir("reprovado")} title="Reprovar" className="rounded-md border border-slate-200 px-2 py-1 text-slate-500 hover:text-red-600 dark:border-ink-600">
            <ThumbsDown className="h-3 w-3" /><span className="sr-only">Reprovar</span>
          </button>
        </div>
      )}
      {k.tipo === "nota" && coluna === "faturado" && (
        <Link href={k.href} className="mt-2 inline-flex items-center gap-1 text-[11px] font-medium text-brand-600 hover:underline">
          <ClipboardList className="h-3 w-3" /> Receber mercadoria
        </Link>
      )}
      {k.tipo === "nota" && coluna === "recebido" && (
        <Link href={k.href} className="mt-2 inline-flex items-center gap-1 text-[11px] font-medium text-brand-600 hover:underline">
          <FileDown className="h-3 w-3" /> Conferir
        </Link>
      )}
    </article>
  );
}
