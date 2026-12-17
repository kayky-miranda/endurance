"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Camera, Loader2, ScanLine, Trash2 } from "lucide-react";
import { registrarNotaManualAction, registrarPorChaveAction } from "../../compras-actions";
import { CameraScanner } from "../../conferencia/camera-scanner";

const brl = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const num = (v: string) => Number(v.replace(",", ".")) || 0;
const box =
  "space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-ink-700 dark:bg-ink-900";
const inp =
  "mt-1 block w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm dark:border-ink-600 dark:bg-ink-950 dark:text-slate-100";
const lab = "text-xs font-medium text-slate-500";

interface Produto {
  id: string;
  name: string;
  sku: string;
  barcode: string;
  cost: number;
}
interface Linha {
  productId: string;
  name: string;
  q: string;
  c: string;
}

export default function NovoRecebimento({
  slug,
  fornecedores,
  produtos,
  centros,
}: {
  slug: string;
  fornecedores: { id: string; name: string }[];
  produtos: Produto[];
  centros: { id: string; name: string }[];
}) {
  const router = useRouter();
  const [chave, setChave] = useState("");
  const [camera, setCamera] = useState(false);
  const [busy, setBusy] = useState("");
  const [erro, setErro] = useState("");
  const [f, setF] = useState({
    supplierId: "",
    numero: "",
    serie: "",
    emissao: "",
    vencimento: "",
    frete: "",
    desconto: "",
    centro: "",
  });
  const [itens, setItens] = useState<Linha[]>([]);
  const [busca, setBusca] = useState("");
  const campo = (k: keyof typeof f) => ({
    value: f[k],
    onChange: (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value })),
  });
  const sub = itens.reduce((a, i) => a + num(i.q) * num(i.c), 0);
  const total = Math.max(0, sub + num(f.frete) - Math.min(sub, num(f.desconto)));

  async function enviar(qual: string, fn: () => Promise<{ ok: boolean; id?: string; error?: string }>) {
    setBusy(qual);
    setErro("");
    const r = await fn().catch(() => ({
      ok: false,
      id: undefined,
      error: "Sem resposta do servidor. Confira no quadro antes de repetir.",
    }));
    setBusy("");
    if (r.ok && r.id) router.push(`/espaco/${slug}/m/compras/nota/${r.id}`);
    else setErro(r.error ?? "Não foi possível registrar.");
  }

  function adicionar(p: Produto | undefined) {
    if (!p) return;
    setBusca("");
    setItens((l) =>
      l.some((i) => i.productId === p.id)
        ? l.map((i) => (i.productId === p.id ? { ...i, q: String(num(i.q) + 1) } : i))
        : [...l, { productId: p.id, name: p.name, q: "1", c: String(p.cost) }],
    );
  }
  function lerCodigo() {
    const c = busca.trim();
    if (!c) return;
    const p = produtos.find((x) => x.barcode === c || x.sku === c);
    if (!p) return setErro(`Nenhum produto com o código ${c}.`);
    setErro("");
    adicionar(p);
  }
  const mudar = (k: number, v: Partial<Linha>) =>
    setItens((l) => l.map((x, n) => (n === k ? { ...x, ...v } : x)));

  return (
    <div className="space-y-5">
      {erro && (
        <p role="alert" className="rounded-xl bg-red-500/10 px-4 py-3 text-sm text-red-600 dark:text-red-400">
          {erro}
        </p>
      )}

      <form
        className={box}
        onSubmit={(e) => {
          e.preventDefault();
          void enviar("chave", () => registrarPorChaveAction(chave));
        }}
      >
        <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">Pela chave de acesso</h2>
        <p className="text-xs text-slate-500">
          Digite os 44 números ou passe o leitor no código de barras do DANFE. Depende da captura de notas (DF-e) ativa.
        </p>
        <div className="flex flex-wrap gap-2">
          <input
            value={chave}
            onChange={(e) => setChave(e.target.value)}
            inputMode="numeric"
            aria-label="Chave de acesso"
            className={`${inp} min-w-64 flex-1 font-mono`}
          />
          <button
            type="button"
            onClick={() => setCamera(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-sm dark:border-ink-600 dark:text-slate-200"
          >
            <Camera className="h-4 w-4" /> Câmera
          </button>
          <button
            type="submit"
            disabled={Boolean(busy) || chave.replace(/\D/g, "").length !== 44}
            className="inline-flex items-center gap-1.5 rounded-lg bg-brand-500 px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-40"
          >
            {busy === "chave" ? <Loader2 className="h-4 w-4 animate-spin" /> : <ScanLine className="h-4 w-4" />} Buscar
            nota
          </button>
        </div>
      </form>

      <section className={box}>
        <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">Lançar à mão</h2>
        <p className="text-xs text-slate-500">
          Para nota sem XML. Entra em “Faturado”; estoque e contas a pagar só mudam ao concluir a conferência.
        </p>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className={`${lab} sm:col-span-2`}>
            Fornecedor
            <select aria-label="Fornecedor" className={inp} {...campo("supplierId")}>
              <option value="">Escolha…</option>
              {fornecedores.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
          </label>
          <label className={lab}>
            Número da nota
            <input className={inp} inputMode="numeric" {...campo("numero")} />
          </label>
          <label className={lab}>
            Série
            <input className={inp} inputMode="numeric" {...campo("serie")} />
          </label>
          <label className={lab}>
            Emissão
            <input type="date" className={inp} {...campo("emissao")} />
          </label>
          <label className={lab}>
            Vencimento (opcional)
            <input type="date" className={inp} {...campo("vencimento")} />
          </label>
          <label className={lab}>
            Frete (R$)
            <input className={inp} inputMode="decimal" {...campo("frete")} />
          </label>
          <label className={lab}>
            Desconto (R$)
            <input className={inp} inputMode="decimal" {...campo("desconto")} />
          </label>
          {centros.length > 0 && (
            <label className={`${lab} sm:col-span-2`}>
              Centro de custo
              <select aria-label="Centro de custo" className={inp} {...campo("centro")}>
                <option value="">Sem centro de custo</option>
                {centros.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          <select
            aria-label="Adicionar produto à nota"
            value=""
            onChange={(e) => adicionar(produtos.find((p) => p.id === e.target.value))}
            className={`${inp} min-w-56 flex-1`}
          >
            <option value="">+ Adicionar produto…</option>
            {produtos.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.sku ? ` · ${p.sku}` : ""}
              </option>
            ))}
          </select>
          <input
            aria-label="Código de barras do produto"
            placeholder="ou leia o código e tecle Enter"
            value={busca}
            onChange={(e) => setBusca(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              lerCodigo();
            }}
            className={`${inp} max-w-64`}
          />
        </div>

        {itens.map((i, k) => (
          <div
            key={i.productId}
            className="flex flex-wrap items-end gap-2 text-sm text-slate-700 dark:text-slate-200"
          >
            <span className="min-w-40 flex-1 pb-1.5">{i.name}</span>
            <label className={`${lab} w-24`}>
              Quantidade
              <input
                aria-label={`Quantidade de ${i.name}`}
                inputMode="numeric"
                className={`${inp} text-right`}
                value={i.q}
                onChange={(e) => mudar(k, { q: e.target.value })}
              />
            </label>
            <label className={`${lab} w-28`}>
              Custo (R$)
              <input
                aria-label={`Custo de ${i.name}`}
                inputMode="decimal"
                className={`${inp} text-right`}
                value={i.c}
                onChange={(e) => mudar(k, { c: e.target.value })}
              />
            </label>
            <button
              type="button"
              onClick={() => setItens((l) => l.filter((_, n) => n !== k))}
              className="pb-2 text-slate-400 hover:text-red-500"
            >
              <Trash2 className="h-4 w-4" />
              <span className="sr-only">Remover {i.name}</span>
            </button>
          </div>
        ))}

        <div className="flex items-center justify-between">
          <strong className="text-sm text-slate-700 dark:text-slate-200">Total {brl(total)}</strong>
          <button
            type="button"
            disabled={Boolean(busy) || !f.supplierId || !f.numero || !f.emissao || !itens.length}
            onClick={() =>
              enviar("manual", () =>
                registrarNotaManualAction({
                  supplierId: f.supplierId,
                  numero: num(f.numero),
                  serie: num(f.serie),
                  emissao: f.emissao,
                  vencimento: f.vencimento || null,
                  frete: num(f.frete),
                  desconto: num(f.desconto),
                  costCenterId: f.centro || null,
                  itens: itens.map((i) => ({ productId: i.productId, qty: num(i.q), unitCost: num(i.c) })),
                }),
              )
            }
            className="inline-flex items-center gap-1.5 rounded-lg bg-brand-500 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-600 disabled:opacity-40"
          >
            {busy === "manual" && <Loader2 className="h-4 w-4 animate-spin" />} Lançar nota
          </button>
        </div>
      </section>

      {camera && (
        <CameraScanner
          playBeep={() => {}}
          onClose={() => setCamera(false)}
          onDetect={async (c) => {
            const d = c.replace(/\D/g, "");
            if (d.length !== 44) return { ok: false, text: "Aponte para o código de barras da chave (44 números)." };
            setChave(d);
            setCamera(false);
            return { ok: true, text: "Chave lida." };
          }}
        />
      )}
    </div>
  );
}
