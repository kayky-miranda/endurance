"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Loader2, Search, SlidersHorizontal, X } from "lucide-react";

export interface FilterField {
  name: string;
  label: string;
  type: "select" | "date";
  options?: { value: string; label: string }[];
}

const campo =
  "mt-1 block w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm text-slate-700 dark:border-ink-600 dark:bg-ink-950 dark:text-slate-100";
const diaBr = (s: string) => s.split("-").reverse().join("/");

/**
 * Barra de filtros compacta: busca sempre à vista, o resto num painel, e o que
 * está aplicado aparece como etiqueta removível. Tudo na URL — o servidor
 * filtra, o link é compartilhável e os filtros se somam.
 */
export default function FilterBar({
  placeholder,
  fields,
  children,
}: {
  placeholder: string;
  fields: FilterField[];
  /** Ações à direita (botões da tela). */
  children?: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const [aberto, setAberto] = useState(false);
  const [q, setQ] = useState(sp.get("q") ?? "");
  const [pend, start] = useTransition();
  const caixa = useRef<HTMLDivElement>(null);
  const botao = useRef<HTMLButtonElement>(null);
  const naUrl = sp.get("q") ?? "";
  useEffect(() => setQ(naUrl), [naUrl]);

  useEffect(() => {
    if (!aberto) return;
    const fora = (e: MouseEvent) => {
      if (!caixa.current?.contains(e.target as Node)) setAberto(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setAberto(false);
      botao.current?.focus();
    };
    document.addEventListener("mousedown", fora);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", fora);
      document.removeEventListener("keydown", esc);
    };
  }, [aberto]);

  function aplicar(muda: Record<string, string>) {
    const n = new URLSearchParams(sp.toString());
    for (const [k, v] of Object.entries(muda)) if (v) n.set(k, v); else n.delete(k);
    n.delete("pagina"); // filtro novo recomeça na primeira página
    start(() => router.replace(`${pathname}${n.size ? `?${n}` : ""}`, { scroll: false }));
  }

  const ativos = fields
    .map((f) => ({ f, v: sp.get(f.name) ?? "" }))
    .filter((x) => x.v)
    .map(({ f, v }) => ({
      name: f.name,
      texto: `${f.label}: ${f.type === "date" ? diaBr(v) : (f.options?.find((o) => o.value === v)?.label ?? v)}`,
    }));
  const limpar = () => aplicar(Object.fromEntries(["q", ...fields.map((f) => f.name)].map((k) => [k, ""])));

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <form
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            aplicar({ q: q.trim() });
          }}
          className="relative min-w-0 flex-1 basis-60 sm:max-w-md"
        >
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              if (!e.target.value && naUrl) aplicar({ q: "" });
            }}
            placeholder={placeholder}
            aria-label="Pesquisar"
            className="w-full rounded-xl border border-slate-200 bg-white py-2 pl-9 pr-9 text-sm text-slate-700 outline-none focus:border-brand-500 dark:border-ink-600 dark:bg-ink-950 dark:text-slate-100"
          />
          {pend && <Loader2 className="absolute right-3 top-2.5 h-4 w-4 animate-spin text-brand-500" />}
        </form>

        <div ref={caixa} className="relative">
          <button
            ref={botao}
            type="button"
            aria-expanded={aberto}
            onClick={() => setAberto((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-sm transition ${ativos.length ? "border-brand-500/50 bg-brand-500/10 text-brand-700 dark:text-brand-300" : "border-slate-200 bg-white text-slate-600 hover:border-brand-500 dark:border-ink-600 dark:bg-ink-900 dark:text-slate-300"}`}
          >
            <SlidersHorizontal className="h-4 w-4" /> Filtros
            {ativos.length > 0 && (
              <span className="rounded-full bg-brand-500 px-1.5 text-[11px] font-semibold text-ink-950">{ativos.length}</span>
            )}
          </button>
          {aberto && (
            <div
              role="dialog"
              aria-label="Filtros"
              className="absolute left-0 z-20 mt-2 grid w-[min(34rem,calc(100vw-2rem))] gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-xl max-sm:-left-24 sm:grid-cols-2 dark:border-ink-700 dark:bg-ink-900"
            >
              {fields.map((f) => (
                <label key={f.name} className="text-xs font-medium text-slate-500">
                  {f.label}
                  {f.type === "date" ? (
                    <input type="date" aria-label={f.label} value={sp.get(f.name) ?? ""} onChange={(e) => aplicar({ [f.name]: e.target.value })} className={campo} />
                  ) : (
                    <select aria-label={f.label} value={sp.get(f.name) ?? ""} onChange={(e) => aplicar({ [f.name]: e.target.value })} className={campo}>
                      <option value="">Todos</option>
                      {f.options?.map((o) => (
                        <option key={o.value} value={o.value}>{o.label}</option>
                      ))}
                    </select>
                  )}
                </label>
              ))}
            </div>
          )}
        </div>
        {children && <div className="ml-auto flex flex-wrap items-center gap-2">{children}</div>}
      </div>

      {ativos.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {ativos.map((a) => (
            <button
              key={a.name}
              type="button"
              onClick={() => aplicar({ [a.name]: "" })}
              className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white py-0.5 pl-2.5 pr-1.5 text-xs text-slate-600 hover:border-red-300 hover:text-red-600 dark:border-ink-600 dark:bg-ink-900 dark:text-slate-300"
            >
              {a.texto}
              <X className="h-3 w-3" />
              <span className="sr-only">Remover filtro</span>
            </button>
          ))}
          <button type="button" onClick={limpar} className="px-1.5 text-xs text-slate-500 underline hover:text-brand-600">
            Limpar tudo
          </button>
        </div>
      )}
    </div>
  );
}
