"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Plus, Search, Trash2, UserPlus, Wrench } from "lucide-react";
import { calcularOrcamento } from "@/lib/endurance/quote-rules";
import {
  buscarClientesAction,
  buscarProdutosAction,
  clienteRapidoAction,
  salvarOrcamentoAction,
  type ClienteOp,
} from "../comercial-actions";
import { brl, btn, btnPri, card, inputCls, labelCls } from "../comercial-ui";

const num = (v: string) => {
  const t = v.trim();
  // "1.234,56" e "1.234" são milhar; "12.5" é ponto decimal digitado.
  const br = t.includes(",") || /^\d{1,3}(\.\d{3})+$/.test(t);
  return Number(br ? t.replace(/\./g, "").replace(",", ".") : t) || 0;
};
const dec = (n: number) => (n ? n.toFixed(2).replace(".", ",") : "");

export interface LinhaEditor {
  k: number;
  productId: string | null;
  name: string;
  code: string;
  unit: string;
  q: string;
  p: string;
  d: string;
}
export interface EditorInicial {
  id: string | null;
  cliente: ClienteOp | null;
  validade: string;
  itens: Omit<LinhaEditor, "k">[];
  discountType: string;
  discountInput: number;
  impostos: number;
  paymentTerm: string;
  deliveryTerm: string;
  note: string;
}

/** Busca no servidor enquanto digita; teclado e leitor de tela incluídos. */
function Busca<T extends { id: string }>({
  label,
  placeholder,
  buscar,
  linha,
  onEscolher,
}: {
  label: string;
  placeholder: string;
  buscar: (q: string) => Promise<T[]>;
  linha: (x: T) => React.ReactNode;
  onEscolher: (x: T) => void;
}) {
  const id = useId();
  const [q, setQ] = useState("");
  const [l, setL] = useState<T[] | null>(null);
  const [foco, setFoco] = useState(0);
  const [aberto, setAberto] = useState(false);
  const vez = useRef(0);
  const buscarRef = useRef(buscar);
  buscarRef.current = buscar;

  useEffect(() => {
    if (!aberto) return;
    const n = ++vez.current;
    const t = setTimeout(async () => {
      const r = await buscarRef.current(q).catch(() => [] as T[]);
      if (n !== vez.current) return; // resposta de uma busca antiga
      setL(r);
      setFoco(0);
    }, 200);
    return () => clearTimeout(t);
  }, [q, aberto]);

  const pegar = (x: T) => {
    onEscolher(x);
    setQ("");
    setAberto(false);
    setL(null);
  };
  return (
    <div className="relative">
      <Search className="pointer-events-none absolute left-3 top-3.5 h-4 w-4 text-slate-400" />
      <input
        role="combobox"
        aria-label={label}
        aria-expanded={aberto}
        aria-controls={id}
        aria-activedescendant={aberto && l?.length ? `${id}-${foco}` : undefined}
        autoComplete="off"
        value={q}
        placeholder={placeholder}
        onFocus={() => setAberto(true)}
        onBlur={() => setTimeout(() => setAberto(false), 150)}
        onChange={(e) => {
          setQ(e.target.value);
          setAberto(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") return setAberto(false);
          if (!l?.length) return e.key === "Enter" ? e.preventDefault() : undefined;
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setFoco((f) => (f + (e.key === "ArrowDown" ? 1 : l.length - 1)) % l.length);
          } else if (e.key === "Enter") {
            e.preventDefault();
            pegar(l[foco]);
          }
        }}
        className={`${inputCls} pl-9`}
      />
      {aberto && l && (
        <ul id={id} role="listbox" aria-label={label} className="absolute z-20 mt-1 max-h-72 w-full overflow-y-auto rounded-xl border border-slate-200 bg-white p-1 shadow-xl dark:border-ink-700 dark:bg-ink-900">
          {l.length === 0 && <li className="px-3 py-2 text-sm text-slate-400">Nada encontrado.</li>}
          {l.map((x, i) => (
            <li
              key={x.id}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === foco}
              onMouseDown={(e) => {
                e.preventDefault();
                pegar(x);
              }}
              onMouseEnter={() => setFoco(i)}
              className={`cursor-pointer rounded-lg px-3 py-2 text-sm text-slate-700 dark:text-slate-200 ${i === foco ? "bg-brand-500/10" : ""}`}
            >
              {linha(x)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function EditorOrcamento({
  slug,
  inicial,
  hoje,
  podeCadastrar,
}: {
  slug: string;
  inicial: EditorInicial;
  hoje: string;
  podeCadastrar: boolean;
}) {
  const router = useRouter();
  const seq = useRef(0);
  const [cliente, setCliente] = useState(inicial.cliente);
  const [novo, setNovo] = useState<null | { name: string; document: string; phone: string; email: string }>(null);
  const [itens, setItens] = useState<LinhaEditor[]>(() => inicial.itens.map((i) => ({ ...i, k: seq.current++ })));
  const [f, setF] = useState({
    validade: inicial.validade,
    tipo: inicial.discountType,
    desconto: inicial.discountInput ? String(inicial.discountInput).replace(".", ",") : "",
    impostos: dec(inicial.impostos),
    paymentTerm: inicial.paymentTerm,
    deliveryTerm: inicial.deliveryTerm,
    note: inicial.note,
  });
  const [busy, setBusy] = useState("");
  const [erro, setErro] = useState("");
  const [aviso, setAviso] = useState("");
  const set = (k: keyof typeof f, v: string) => setF((x) => ({ ...x, [k]: v }));
  const muda = (k: number, v: Partial<LinhaEditor>) => setItens((l) => l.map((x) => (x.k === k ? { ...x, ...v } : x)));

  // A MESMA conta do servidor — a prévia não pode mostrar outro total.
  const t = calcularOrcamento(
    itens.map((i) => ({ quantity: num(i.q), unitPrice: num(i.p), discount: num(i.d) })),
    { tipo: f.tipo, valor: num(f.desconto) },
  );

  async function cadastrar() {
    if (!novo) return;
    setBusy("cliente");
    setErro("");
    const r = await clienteRapidoAction(novo).catch(() => ({ ok: false as const, error: "Sem resposta do servidor." }));
    setBusy("");
    if (!r.ok) return setErro(r.error);
    setCliente(r.cliente);
    setNovo(null);
    setAviso(r.jaExistia ? `Este documento já era de ${r.cliente.name}: usei o cadastro existente.` : "Cliente cadastrado.");
  }

  async function salvar() {
    setErro("");
    if (!cliente) return setErro("Escolha o cliente.");
    if (!itens.length) return setErro("Adicione ao menos um item.");
    setBusy("salvar");
    const r = await salvarOrcamentoAction(inicial.id, {
      customerId: cliente.id,
      validUntil: f.validade,
      discountType: f.tipo,
      discountInput: num(f.desconto),
      taxesIncluded: num(f.impostos),
      paymentTerm: f.paymentTerm,
      deliveryTerm: f.deliveryTerm,
      note: f.note,
      itens: itens.map((i) => ({
        productId: i.productId,
        name: i.name,
        unit: i.unit,
        quantity: num(i.q),
        unitPrice: num(i.p),
        discount: num(i.d),
      })),
    }).catch(() => ({ ok: false as const, error: "Sem resposta do servidor. Confira a lista antes de salvar de novo." }));
    if (!r.ok) {
      setBusy("");
      return setErro(r.error);
    }
    router.push(`/espaco/${slug}/m/orcamentos/${r.id}`);
    router.refresh();
  }

  return (
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="min-w-0 space-y-5">
        {/* Cliente */}
        <section className={`${card} p-5`}>
          <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">Cliente</h2>
          {cliente ? (
            <div className="mt-2 flex flex-wrap items-start justify-between gap-2" data-cliente>
              <p className="text-sm text-slate-700 dark:text-slate-200">
                <strong>{cliente.name}</strong>
                <span className="block text-xs text-slate-500">
                  {[cliente.document, cliente.phone, cliente.email].filter(Boolean).join(" · ") || "Sem documento ou contato no cadastro"}
                </span>
              </p>
              <button type="button" className="text-xs font-medium text-brand-600 underline" onClick={() => { setCliente(null); setAviso(""); }}>
                Trocar
              </button>
            </div>
          ) : novo ? (
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              {([["name", "Nome ou razão social"], ["document", "CPF ou CNPJ"], ["phone", "Telefone"], ["email", "E-mail"]] as const).map(([k, l]) => (
                <label key={k} className={labelCls}>{l}
                  <input className={inputCls} value={novo[k]} onChange={(e) => setNovo({ ...novo, [k]: e.target.value })} />
                </label>
              ))}
              <div className="flex gap-2 sm:col-span-2">
                <button type="button" className={btnPri} disabled={busy === "cliente" || !novo.name.trim()} onClick={cadastrar}>
                  {busy === "cliente" && <Loader2 className="h-4 w-4 animate-spin" />} Cadastrar e usar
                </button>
                <button type="button" className={btn} onClick={() => setNovo(null)}>Voltar</button>
              </div>
            </div>
          ) : (
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <div className="min-w-60 flex-1">
                <Busca
                  label="Buscar cliente"
                  placeholder="Nome, CPF/CNPJ ou telefone"
                  buscar={buscarClientesAction}
                  onEscolher={setCliente}
                  linha={(c) => (
                    <>
                      {c.name}
                      <span className="block text-xs text-slate-400">{[c.document, c.phone].filter(Boolean).join(" · ")}</span>
                    </>
                  )}
                />
              </div>
              {podeCadastrar && (
                <button type="button" className={btn} onClick={() => setNovo({ name: "", document: "", phone: "", email: "" })}>
                  <UserPlus className="h-4 w-4" /> Novo cliente
                </button>
              )}
            </div>
          )}
          {aviso && <p role="status" className="mt-2 text-xs text-emerald-600">{aviso}</p>}
        </section>

        {/* Itens */}
        <section className={`${card} p-5`}>
          <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">Produtos e serviços</h2>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <div className="min-w-60 flex-1">
              <Busca
                label="Adicionar produto"
                placeholder="Nome, código ou código de barras"
                buscar={buscarProdutosAction}
                onEscolher={(p) =>
                  setItens((l) => {
                    const ja = l.find((x) => x.productId === p.id);
                    return ja
                      ? l.map((x) => (x === ja ? { ...x, q: String(num(x.q) + 1) } : x))
                      : [...l, { k: seq.current++, productId: p.id, name: p.name, code: p.sku, unit: "UN", q: "1", p: dec(p.price), d: "" }];
                  })
                }
                linha={(p) => (
                  <span className="flex justify-between gap-3">
                    <span>{p.name}<span className="block text-xs text-slate-400">{p.sku ? `cód. ${p.sku} · ` : ""}estoque {p.stock}</span></span>
                    <span className="whitespace-nowrap font-medium">{brl(p.price)}</span>
                  </span>
                )}
              />
            </div>
            <button type="button" className={btn} onClick={() => setItens((l) => [...l, { k: seq.current++, productId: null, name: "", code: "", unit: "SV", q: "1", p: "", d: "" }])}>
              <Wrench className="h-4 w-4" /> Serviço
            </button>
          </div>

          {itens.length === 0 ? (
            <p className="mt-4 rounded-xl border border-dashed border-slate-300 py-8 text-center text-sm text-slate-400 dark:border-ink-700">
              Busque um produto do cadastro ou adicione um serviço.
            </p>
          ) : (
            <ul className="mt-4 space-y-3">
              {itens.map((i, n) => {
                const nome = i.name || `Serviço ${n + 1}`;
                const c = (k: "q" | "p" | "d", l: string, w: string) => (
                  <label className={`${labelCls} ${w}`}>{l}
                    <input aria-label={`${l} de ${nome}`} inputMode="decimal" className={`${inputCls} text-right`} value={i[k]} onChange={(e) => muda(i.k, { [k]: e.target.value })} />
                  </label>
                );
                return (
                  <li key={i.k} data-linha={nome} className="flex flex-wrap items-end gap-2 rounded-xl border border-slate-100 p-3 dark:border-ink-800">
                    <div className="min-w-32 flex-1 basis-32 self-center max-sm:basis-full">
                      {i.productId ? (
                        <p className="text-sm font-medium text-slate-700 dark:text-slate-200">{i.name}<span className="block text-xs font-normal text-slate-400">{i.code ? `cód. ${i.code}` : "produto do cadastro"}</span></p>
                      ) : (
                        <label className={labelCls}>Descrição do serviço
                          <input className={inputCls} maxLength={160} value={i.name} onChange={(e) => muda(i.k, { name: e.target.value })} />
                        </label>
                      )}
                    </div>
                    {c("q", "Quantidade", "w-[4.5rem]")}
                    {c("p", "Valor unitário", "w-24")}
                    {c("d", "Desconto (R$)", "w-24")}
                    <p className="ml-auto min-w-20 pb-2 text-right text-sm font-semibold text-slate-800 dark:text-slate-100">{brl(t.linhasC[n] / 100)}</p>
                    <button type="button" onClick={() => setItens((l) => l.filter((x) => x.k !== i.k))} className="pb-2.5 text-slate-400 hover:text-red-500">
                      <Trash2 className="h-4 w-4" /><span className="sr-only">Remover {nome}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* Condições */}
        <section className={`${card} grid gap-4 p-5 sm:grid-cols-2`}>
          <h2 className="text-sm font-semibold text-slate-800 sm:col-span-2 dark:text-slate-100">Condições comerciais</h2>
          <label className={labelCls}>Válido até
            <input type="date" min={hoje} className={inputCls} value={f.validade} onChange={(e) => set("validade", e.target.value)} />
          </label>
          <label className={labelCls}>Condição de pagamento
            <input className={inputCls} maxLength={120} placeholder="Ex.: à vista, 30/60 dias" value={f.paymentTerm} onChange={(e) => set("paymentTerm", e.target.value)} />
          </label>
          <label className={labelCls}>Prazo de entrega
            <input className={inputCls} maxLength={120} placeholder="Ex.: 5 dias úteis" value={f.deliveryTerm} onChange={(e) => set("deliveryTerm", e.target.value)} />
          </label>
          <label className={labelCls}>Impostos já incluídos no preço (R$, opcional)
            <input inputMode="decimal" className={inputCls} value={f.impostos} onChange={(e) => set("impostos", e.target.value)} />
          </label>
          <label className={`${labelCls} sm:col-span-2`}>Observações
            <textarea rows={3} maxLength={1000} className={inputCls} value={f.note} onChange={(e) => set("note", e.target.value)} />
          </label>
        </section>
      </div>

      {/* Resumo */}
      <aside className="xl:sticky xl:top-20 xl:self-start">
        <div className={`${card} space-y-3 p-5`}>
          <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">Resumo</h2>
          <dl className="space-y-1.5 text-sm text-slate-600 dark:text-slate-300">
            <div className="flex justify-between"><dt>Subtotal</dt><dd>{brl(t.subtotalC / 100)}</dd></div>
            {t.itemsDiscountC > 0 && <div className="flex justify-between"><dt>Desconto nos itens</dt><dd>− {brl(t.itemsDiscountC / 100)}</dd></div>}
          </dl>
          <div>
            <span className={labelCls}>Desconto geral</span>
            <div className="flex gap-2">
              <input aria-label="Desconto geral" inputMode="decimal" className={`${inputCls} text-right`} value={f.desconto} onChange={(e) => set("desconto", e.target.value)} />
              <select aria-label="Tipo do desconto geral" className={`${inputCls} w-20`} value={f.tipo} onChange={(e) => set("tipo", e.target.value)}>
                <option value="valor">R$</option>
                <option value="percentual">%</option>
              </select>
            </div>
            {t.discountC > 0 && <p className="mt-1 text-right text-xs text-slate-500">− {brl(t.discountC / 100)}</p>}
          </div>
          <div className="flex items-baseline justify-between border-t border-slate-100 pt-3 dark:border-ink-800">
            <span className="text-sm font-semibold text-slate-700 dark:text-slate-200">Total</span>
            <span data-total className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">{brl(t.totalC / 100)}</span>
          </div>
          {erro && <p role="alert" className="rounded-lg bg-red-500/10 px-3 py-2 text-sm text-red-600 dark:text-red-400">{erro}</p>}
          <button type="button" className={`${btnPri} w-full`} disabled={Boolean(busy)} onClick={salvar}>
            {busy === "salvar" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            {inicial.id ? "Salvar alterações" : "Salvar rascunho"}
          </button>
          <p className="text-xs text-slate-400">Não mexe em estoque nem em financeiro. Você revisa e envia na próxima tela.</p>
        </div>
      </aside>
    </div>
  );
}
