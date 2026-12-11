"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2, Paperclip, Trash2 } from "lucide-react";
import { anexarAction, listarAnexosAction, removerAnexoAction } from "./compras-actions";

type Anexo = { id: string; nome: string; mime: string; tamanho: number; autor: string; createdAt: string };
const kb = (n: number) => (n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`);

/** Anexos/evidências de um documento de compras (D65). */
export default function Anexos({
  slug,
  entidade,
  entidadeId,
  titulo = "Anexos",
  podeRemover = false,
}: {
  slug: string;
  entidade: "requisicao" | "documento_entrada";
  entidadeId: string;
  titulo?: string;
  podeRemover?: boolean;
}) {
  const [lista, setLista] = useState<Anexo[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [erro, setErro] = useState("");
  const input = useRef<HTMLInputElement>(null);

  async function carregar() {
    const r = await listarAnexosAction(entidade, entidadeId);
    if (r.ok) setLista(r.anexos);
  }
  useEffect(() => {
    void carregar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entidade, entidadeId]);

  async function enviar(files: FileList | null) {
    if (!files?.length) return;
    setBusy(true);
    setErro("");
    for (const f of Array.from(files)) {
      const fd = new FormData();
      fd.set("entidade", entidade);
      fd.set("entidadeId", entidadeId);
      fd.set("arquivo", f);
      const r = await anexarAction(fd).catch(() => ({ ok: false as const, error: "Falha no envio." }));
      if (!r.ok) setErro(`${f.name}: ${r.error}`);
    }
    if (input.current) input.current.value = "";
    setBusy(false);
    await carregar();
  }

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-ink-700 dark:bg-ink-900">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-1.5 text-sm font-semibold text-slate-800 dark:text-slate-100">
          <Paperclip className="h-4 w-4 text-brand-500" /> {titulo}
        </h2>
        <button type="button" onClick={() => input.current?.click()} disabled={busy} className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs text-slate-600 hover:border-brand-500 disabled:opacity-50 dark:border-ink-600 dark:text-slate-300">
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Anexar arquivo
        </button>
        <input ref={input} type="file" multiple hidden aria-label={`Arquivo para ${titulo}`} accept=".pdf,.jpg,.jpeg,.png,.webp,.heic,.xml,.txt,.csv,.xls,.xlsx" onChange={(e) => enviar(e.target.files)} />
      </div>
      {erro && <p role="alert" className="mt-2 text-xs text-red-500">{erro}</p>}
      {lista === null ? (
        <p className="mt-2 text-xs text-slate-400">Carregando…</p>
      ) : lista.length === 0 ? (
        <p className="mt-2 text-xs text-slate-400">Nenhum arquivo. PDF, foto, XML ou planilha — até 10 MB.</p>
      ) : (
        <ul className="mt-2 space-y-1" data-anexos={lista.length}>
          {lista.map((a) => (
            <li key={a.id} className="flex items-center justify-between gap-2 text-sm">
              <a href={`/espaco/${slug}/anexos/${a.id}`} target="_blank" rel="noopener noreferrer" className="truncate text-brand-600 hover:underline">{a.nome}</a>
              <span className="flex shrink-0 items-center gap-2 text-[11px] text-slate-400">
                {kb(a.tamanho)} · {a.autor}
                {podeRemover && (
                  <button type="button" aria-label={`Remover ${a.nome}`} onClick={async () => { if (window.confirm(`Remover ${a.nome}?`)) { await removerAnexoAction(a.id); await carregar(); } }} className="text-slate-400 hover:text-red-500">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
