"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  AlertTriangle,
  Ban,
  CheckCircle2,
  Link2,
  Loader2,
  PackageCheck,
  ShieldCheck,
  Truck,
  UserPlus,
} from "lucide-react";
import type { DocumentoDetalhe } from "@/lib/endurance/purchase-docs";
import {
  cadastrarFornecedorAction,
  concluirConferenciaAction,
  definirCentroDaNotaAction,
  descartarDocumentoAction,
  liberarPagamentoAction,
  manifestarAction,
  mapearItemAction,
  registrarRecebimentoAction,
  vincularPedidoAction,
} from "../../../compras-actions";

const brl = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const qtd = (n: number) => n.toLocaleString("pt-BR", { maximumFractionDigits: 4 });
const dataBr = (iso: string) => new Date(iso).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });

const ETAPA: Record<string, string> = {
  faturado: "Faturado pelo fornecedor",
  recebido: "Recebido — aguardando conferência",
  conferido: "Conferido",
  descartado: "Descartado",
};
const MANIF: Record<string, string> = {
  "": "sem manifestação",
  ciencia: "ciência da emissão",
  confirmacao: "operação confirmada",
  desconhecimento: "operação desconhecida",
  nao_realizada: "operação não realizada",
};

export default function NotaClient({
  slug,
  doc,
  podeGerenciar,
  podeManifestar,
  podeAprovar,
  podeCadastrarFornecedor,
}: {
  slug: string;
  doc: DocumentoDetalhe;
  podeGerenciar: boolean;
  podeManifestar: boolean;
  podeAprovar: boolean;
  podeCadastrarFornecedor: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ tom: "ok" | "erro"; texto: string } | null>(null);
  const aberto = doc.etapa === "faturado" || doc.etapa === "recebido";
  const docLabel = doc.origem === "manual" ? "Nota manual" : doc.modelo === "57" ? "CT-e" : doc.modelo === "65" ? "NFC-e" : "NF-e";

  // Recebimento: começa pelo que a nota diz (o operador corrige o que faltou).
  const [linhas, setLinhas] = useState(() =>
    Object.fromEntries(
      doc.itens.map((i) => [
        i.id,
        {
          qty: String(doc.etapa === "recebido" ? i.qtyReceived : i.qty),
          avaria: String(i.avaria || ""),
          lote: i.lote,
          validade: i.validade,
        },
      ]),
    ),
  );
  const [nota, setNota] = useState("");

  async function rodar<T extends { ok: boolean; error?: string }>(
    chave: string,
    fn: () => Promise<T>,
    ok: (r: T) => string,
  ) {
    setBusy(chave);
    setMsg(null);
    try {
      const r = await fn();
      if (!r.ok) setMsg({ tom: "erro", texto: r.error ?? "Não foi possível concluir." });
      else {
        setMsg({ tom: "ok", texto: ok(r) });
        router.refresh();
      }
    } catch {
      setMsg({ tom: "erro", texto: "Sem resposta do servidor. Tente de novo." });
    } finally {
      setBusy("");
    }
  }

  const [escolherCarga, setEscolherCarga] = useState(false);
  function concluir(opts: { cargaJaRecebida?: boolean; frete?: boolean } = {}) {
    setEscolherCarga(false);
    void rodar(
      "conc",
      async () => {
        const r = await concluirConferenciaAction(doc.id, opts);
        if (!r.ok && "code" in r && r.code === "ESCOLHER_CARGA") setEscolherCarga(true);
        return r;
      },
      (r) => {
        const x = r as unknown as { entradas: number; titulos: number; avisos: string[]; jaConcluido: boolean };
        return x.jaConcluido ? "Esta conferência já tinha sido concluída." : [`Conferência concluída: ${x.entradas} entrada(s) no estoque, ${x.titulos} título(s) a pagar.`, ...x.avisos].join("\n");
      },
    );
  }

  const semVinculo = doc.itens.filter((i) => !i.productId).length;
  const bloqueantes = doc.divergencias.filter((d) => d.bloqueia);
  const pedidoPorProduto = useMemo(
    () => new Map((doc.pedido?.itens ?? []).filter((i) => i.productId).map((i) => [i.productId!, i])),
    [doc.pedido],
  );

  return (
    <div className="space-y-5">
      {/* Cabeçalho */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-ink-700 dark:bg-ink-900">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-xs uppercase tracking-wider text-slate-400">{docLabel} · série {doc.serie}</p>
            <h1 className="text-lg font-semibold text-slate-800 dark:text-slate-100">
              nº {doc.numero} — {doc.emitNome || "Emitente"}
            </h1>
            <p className="text-xs text-slate-500">
              CNPJ {doc.emitCnpj || "—"} · emitida em {dataBr(doc.dhEmi)} ·{" "}
              {doc.origem === "dfe" ? "capturada pelo DF-e" : doc.origem === "xml" ? "XML importado" : doc.origem === "manual" ? "lançada à mão" : "pela chave"}
            </p>
            {doc.origem !== "manual" && (
              <p className="mt-1 break-all font-mono text-[11px] text-slate-400">{doc.chave}</p>
            )}
          </div>
          <div className="text-right">
            <p className="text-2xl font-semibold text-slate-800 dark:text-slate-100">{brl(doc.total)}</p>
            <p className="text-xs text-slate-500">
              frete {brl(doc.frete)} · desconto {brl(doc.desconto)} · IPI/ST {brl(doc.impostos)}
            </p>
            <span className="mt-1 inline-block rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600 dark:bg-ink-800 dark:text-slate-300" data-etapa={doc.etapa}>
              {ETAPA[doc.etapa] ?? doc.etapa}
            </span>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap gap-2 text-xs">
          {doc.situacao !== "autorizada" && (
            <span className="rounded bg-red-500/10 px-2 py-1 font-semibold text-red-600">Nota {doc.situacao} na SEFAZ</span>
          )}
          {doc.bloqueada && <span className="rounded bg-red-500/10 px-2 py-1 text-red-600">Bloqueada — revisar</span>}
          {doc.modelo === "55" && doc.origem !== "manual" && (
            <span className="rounded bg-slate-100 px-2 py-1 text-slate-600 dark:bg-ink-800 dark:text-slate-300">
              Manifestação: {MANIF[doc.manifestacao] ?? doc.manifestacao}
            </span>
          )}
          {!doc.completa && (
            <span className="rounded bg-sky-500/10 px-2 py-1 text-sky-700 dark:text-sky-300">
              Só o resumo chegou — dê ciência da emissão para baixar o XML com os itens.
            </span>
          )}
          {doc.temXml && (
            <a href={`/espaco/${slug}/m/compras/nota/${doc.id}/xml`} className="rounded border border-slate-200 px-2 py-1 text-slate-600 hover:border-brand-500 dark:border-ink-600 dark:text-slate-300">
              Baixar XML
            </a>
          )}
        </div>

        {/* Manifestação do destinatário — evento fiscal, sempre por clique */}
        {podeManifestar && doc.modelo === "55" && doc.origem === "dfe" && doc.situacao === "autorizada" && doc.etapa !== "descartado" && (
          <div className="mt-3 flex flex-wrap gap-2 border-t border-slate-100 pt-3 dark:border-ink-800">
            {(["ciencia", "confirmacao", "desconhecimento", "nao_realizada"] as const).map((t) => (
              <button
                key={t}
                type="button"
                disabled={Boolean(busy) || doc.manifestacao === t}
                onClick={() => {
                  let j = "";
                  if (t === "nao_realizada") {
                    const r = window.prompt("Por que a operação não foi realizada? (mínimo 15 caracteres)");
                    if (r === null) return;
                    j = r;
                  } else if (t !== "ciencia" && !window.confirm(`Registrar "${MANIF[t]}" na SEFAZ? É um evento fiscal.`)) return;
                  void rodar(`m-${t}`, () => manifestarAction(doc.id, t, j), () => `Manifestação registrada: ${MANIF[t]}.`);
                }}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs transition disabled:opacity-40 ${t === "desconhecimento" || t === "nao_realizada" ? "border-red-200 text-red-600 hover:bg-red-500/10" : "border-slate-200 text-slate-600 hover:border-brand-500 dark:border-ink-600 dark:text-slate-300"}`}
              >
                {busy === `m-${t}` ? <Loader2 className="h-3 w-3 animate-spin" /> : <ShieldCheck className="h-3 w-3" />}
                {MANIF[t].replace(/^./, (c) => c.toUpperCase())}
              </button>
            ))}
          </div>
        )}
      </div>

      {msg && (
        <div role={msg.tom === "erro" ? "alert" : "status"} className={`flex items-start gap-2 rounded-xl px-4 py-3 text-sm ${msg.tom === "erro" ? "bg-red-500/10 text-red-600 dark:text-red-400" : "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"}`}>
          {msg.tom === "erro" ? <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /> : <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />}
          <span className="whitespace-pre-line">{msg.texto}</span>
        </div>
      )}

      {escolherCarga && (
        <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm text-amber-800 dark:text-amber-200">
          <p className="font-semibold">Esta nota é da mercadoria que já foi recebida neste pedido?</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" disabled={Boolean(busy)} onClick={() => concluir({ cargaJaRecebida: true })} className="rounded-lg border border-amber-500/50 px-3 py-1.5 font-medium">Sim, é a mesma carga (não lança de novo)</button>
            <button type="button" disabled={Boolean(busy)} onClick={() => concluir({ cargaJaRecebida: false })} className="rounded-lg border border-amber-500/50 px-3 py-1.5 font-medium">Não, é outra entrega (lança estoque e contas)</button>
          </div>
        </div>
      )}

      {aberto && doc.modelo === "57" && podeGerenciar && doc.situacao === "autorizada" && (
        <button type="button" disabled={Boolean(busy)} onClick={() => window.confirm("Lançar este frete em contas a pagar? Só confirme se a sua empresa é quem paga o frete.") && concluir({ frete: true })} className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-40">
          <CheckCircle2 className="h-4 w-4" /> Lançar frete a pagar
        </button>
      )}

      {/* Fornecedor e pedido */}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-ink-700 dark:bg-ink-900">
          <h2 className="mb-2 text-sm font-semibold text-slate-800 dark:text-slate-100">Fornecedor</h2>
          {doc.supplier ? (
            <p className="text-sm text-slate-700 dark:text-slate-200">
              {doc.supplier.name}
              <span className="block text-xs text-slate-400">CNPJ {doc.supplier.cnpj}</span>
            </p>
          ) : (
            <div className="text-sm text-amber-700 dark:text-amber-300">
              <p className="flex items-center gap-1.5"><AlertTriangle className="h-4 w-4" /> CNPJ {doc.emitCnpj} não está cadastrado.</p>
              {podeCadastrarFornecedor && (
                <button type="button" disabled={Boolean(busy)} onClick={() => rodar("forn", () => cadastrarFornecedorAction(doc.id), () => "Fornecedor cadastrado com os dados da nota.")} className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-brand-500 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-600 disabled:opacity-50">
                  {busy === "forn" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UserPlus className="h-3.5 w-3.5" />}
                  Cadastrar {doc.emitNome || "fornecedor"}
                </button>
              )}
            </div>
          )}
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-ink-700 dark:bg-ink-900">
          <h2 className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-slate-800 dark:text-slate-100"><Link2 className="h-4 w-4 text-brand-500" /> Pedido de compra</h2>
          {doc.pedido ? (
            <p className="text-sm text-slate-700 dark:text-slate-200">
              {doc.pedido.codigo} · {brl(doc.pedido.total)} · {doc.pedido.status}
            </p>
          ) : (
            <p className="text-sm text-slate-500">Nota sem pedido — pode ser recebida e conferida assim mesmo.</p>
          )}
          {doc.centros.length > 0 && (
            <label className="mt-2 block text-xs text-slate-500">
              Centro de custo
              <select
                aria-label="Centro de custo"
                value={doc.costCenterId ?? ""}
                disabled={Boolean(busy) || !aberto || !podeGerenciar}
                onChange={(e) => rodar("cc", () => definirCentroDaNotaAction(doc.id, e.target.value || null), () => "Centro de custo gravado.")}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm dark:border-ink-600 dark:bg-ink-950 dark:text-slate-100"
              >
                <option value="">Sem centro de custo</option>
                {doc.centros.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </label>
          )}
          {doc.sugestao && !doc.pedido && (
            <p className="mt-1 text-xs text-sky-700 dark:text-sky-300">
              Sugestão: {doc.candidatos.find((c) => c.id === doc.sugestao!.id)?.codigo} ({doc.sugestao.score}% compatível)
            </p>
          )}
          {podeGerenciar && aberto && doc.candidatos.length > 0 && (
            <select
              aria-label="Vincular pedido"
              value={doc.pedido?.id ?? ""}
              disabled={Boolean(busy)}
              onChange={(e) => rodar("ped", () => vincularPedidoAction(doc.id, e.target.value || null), () => (e.target.value ? "Pedido vinculado." : "Vínculo removido."))}
              className="mt-2 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm dark:border-ink-600 dark:bg-ink-950 dark:text-slate-100"
            >
              <option value="">Sem pedido</option>
              {doc.candidatos.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.codigo} · {brl(c.total)} · {c.criado} · {c.status}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* Itens: vínculo, recebimento e conferência */}
      {doc.itens.length > 0 && (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-ink-700 dark:bg-ink-900">
          <p className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm font-semibold text-slate-800 dark:text-slate-100">
            <span className="flex items-center gap-1.5"><Truck className="h-4 w-4 text-brand-500" /> Itens da nota</span>
            {semVinculo > 0 && <span className="text-xs font-normal text-amber-600">{semVinculo} sem produto do cadastro</span>}
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-y border-slate-100 text-left text-xs uppercase tracking-wider text-slate-400 dark:border-ink-800">
                  <th className="px-4 py-2 font-medium">Item da nota</th>
                  <th className="px-4 py-2 font-medium">Produto no ENDURANCE</th>
                  <th className="px-4 py-2 text-right font-medium">Nota</th>
                  <th className="px-4 py-2 text-right font-medium">Pedido</th>
                  <th className="px-4 py-2 text-right font-medium">Recebido</th>
                  <th className="px-4 py-2 text-right font-medium">Avaria</th>
                  <th className="px-4 py-2 font-medium">Lote / validade</th>
                </tr>
              </thead>
              <tbody>
                {doc.itens.map((i) => {
                  const p = i.productId ? pedidoPorProduto.get(i.productId) : undefined;
                  const l = linhas[i.id];
                  return (
                    <tr key={i.id} data-item={i.cProd || i.name} className="border-b border-slate-100 align-top last:border-0 dark:border-ink-800">
                      <td className="px-4 py-2.5">
                        <span className="font-medium text-slate-700 dark:text-slate-200">{i.name}</span>
                        <span className="block text-[11px] text-slate-400">
                          cód. {i.cProd || "—"}{i.ean ? ` · GTIN ${i.ean}` : ""}{i.ncm ? ` · NCM ${i.ncm}` : ""} · {qtd(i.qty)} {i.unit} × {brl(i.unitCost)}
                        </span>
                      </td>
                      <td className="px-4 py-2.5">
                        {podeGerenciar && aberto ? (
                          <select
                            aria-label={`Produto para ${i.name}`}
                            value={i.productId ?? ""}
                            disabled={Boolean(busy)}
                            onChange={(e) => e.target.value && rodar(`map-${i.id}`, () => mapearItemAction(i.id, e.target.value), () => "Produto vinculado — o código do fornecedor fica gravado para as próximas notas.")}
                            className={`w-56 rounded-lg border px-2 py-1 text-xs dark:bg-ink-950 dark:text-slate-100 ${i.productId ? "border-slate-200 dark:border-ink-600" : "border-amber-400"}`}
                          >
                            <option value="">— vincular produto —</option>
                            {doc.produtos.map((pr) => (
                              <option key={pr.id} value={pr.id}>{pr.label}</option>
                            ))}
                          </select>
                        ) : (
                          <span className="text-xs text-slate-600 dark:text-slate-300">{i.productName || "—"}</span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right text-slate-600 dark:text-slate-300">{qtd(i.qty)}</td>
                      <td className="px-4 py-2.5 text-right text-slate-500">{p ? `${p.quantity - p.receivedQty} × ${brl(p.unitCost)}` : "—"}</td>
                      <td className="px-4 py-2.5 text-right">
                        {podeGerenciar && aberto ? (
                          <input
                            aria-label={`Recebido de ${i.name}`}
                            inputMode="decimal"
                            value={l?.qty ?? ""}
                            onChange={(e) => setLinhas((s) => ({ ...s, [i.id]: { ...s[i.id], qty: e.target.value } }))}
                            className="w-20 rounded-lg border border-slate-200 px-2 py-1 text-right text-xs dark:border-ink-600 dark:bg-ink-950 dark:text-slate-100"
                          />
                        ) : (
                          qtd(i.qtyReceived)
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        {podeGerenciar && aberto ? (
                          <input
                            aria-label={`Avaria de ${i.name}`}
                            inputMode="decimal"
                            value={l?.avaria ?? ""}
                            placeholder="0"
                            onChange={(e) => setLinhas((s) => ({ ...s, [i.id]: { ...s[i.id], avaria: e.target.value } }))}
                            className="w-16 rounded-lg border border-slate-200 px-2 py-1 text-right text-xs dark:border-ink-600 dark:bg-ink-950 dark:text-slate-100"
                          />
                        ) : (
                          qtd(i.avaria)
                        )}
                      </td>
                      <td className="px-4 py-2.5">
                        {podeGerenciar && aberto ? (
                          <div className="flex gap-1">
                            <input
                              aria-label={`Lote de ${i.name}`}
                              value={l?.lote ?? ""}
                              placeholder="lote"
                              onChange={(e) => setLinhas((s) => ({ ...s, [i.id]: { ...s[i.id], lote: e.target.value } }))}
                              className="w-20 rounded-lg border border-slate-200 px-2 py-1 text-xs dark:border-ink-600 dark:bg-ink-950 dark:text-slate-100"
                            />
                            <input
                              aria-label={`Validade de ${i.name}`}
                              type="date"
                              value={l?.validade ?? ""}
                              onChange={(e) => setLinhas((s) => ({ ...s, [i.id]: { ...s[i.id], validade: e.target.value } }))}
                              className="w-32 rounded-lg border border-slate-200 px-1.5 py-1 text-xs dark:border-ink-600 dark:bg-ink-950 dark:text-slate-100"
                            />
                          </div>
                        ) : (
                          <span className="text-xs text-slate-500">{i.lote || "—"}{i.validade ? ` · ${new Date(`${i.validade}T12:00:00-03:00`).toLocaleDateString("pt-BR")}` : ""}</span>
                        )}
                        {i.qtyBloqueada > 0 && (
                          <span className="mt-1 block text-[10px] font-medium text-sky-600">{i.qtyBloqueada} no estoque bloqueado</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {podeGerenciar && aberto && (
            <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 px-5 py-3 dark:border-ink-800">
              <input value={nota} onChange={(e) => setNota(e.target.value)} placeholder="Observação do recebimento (opcional)" aria-label="Observação do recebimento" className="min-w-64 flex-1 rounded-lg border border-slate-200 px-3 py-1.5 text-sm dark:border-ink-600 dark:bg-ink-950 dark:text-slate-100" />
              <button
                type="button"
                disabled={Boolean(busy) || doc.situacao !== "autorizada"}
                onClick={() =>
                  rodar(
                    "rec",
                    () =>
                      registrarRecebimentoAction(
                        doc.id,
                        doc.itens.map((i) => ({
                          itemId: i.id,
                          qtyRecebida: parseFloat((linhas[i.id]?.qty ?? "0").replace(",", ".")) || 0,
                          avaria: parseFloat((linhas[i.id]?.avaria ?? "0").replace(",", ".")) || 0,
                          lote: linhas[i.id]?.lote ?? "",
                          validade: linhas[i.id]?.validade || null,
                        })),
                        nota,
                      ),
                    () => "Recebimento registrado. Confira as divergências e conclua.",
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
              >
                {busy === "rec" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Truck className="h-4 w-4" />}
                {doc.etapa === "recebido" ? "Atualizar recebimento" : "Registrar recebimento"}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Conferência */}
      {aberto && doc.itens.length > 0 && (
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-ink-700 dark:bg-ink-900">
          <h2 className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-slate-800 dark:text-slate-100"><PackageCheck className="h-4 w-4 text-brand-500" /> Conferência: pedido × nota × recebido</h2>
          {doc.divergencias.length === 0 ? (
            <p className="text-sm text-emerald-600">Sem divergências.</p>
          ) : (
            <ul className="space-y-1.5" data-divergencias={doc.divergencias.length}>
              {doc.divergencias.map((d, i) => (
                <li key={i} className={`flex items-start gap-2 rounded-lg px-3 py-2 text-sm ${d.bloqueia ? "bg-red-500/10 text-red-700 dark:text-red-300" : "bg-amber-500/10 text-amber-800 dark:text-amber-300"}`}>
                  {d.bloqueia ? <Ban className="mt-0.5 h-4 w-4 shrink-0" /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />}
                  <span>
                    {d.item && <strong>{d.item}: </strong>}
                    {d.detalhe}
                    <span className="ml-1 text-[11px] uppercase">{d.bloqueia ? "bloqueia" : "aviso"}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
          {podeGerenciar && (
            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                disabled={Boolean(busy) || doc.etapa !== "recebido" || bloqueantes.length > 0}
                title={doc.etapa !== "recebido" ? "Registre o recebimento antes" : bloqueantes.length ? "Resolva as divergências que bloqueiam" : undefined}
                onClick={() => concluir()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-40"
              >
                {busy === "conc" ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                Concluir conferência
              </button>
              <button
                type="button"
                disabled={Boolean(busy)}
                onClick={() => window.confirm("Descartar este documento? Nada entra no estoque nem no financeiro.") && rodar("desc", () => descartarDocumentoAction(doc.id), () => "Documento descartado.")}
                className="rounded-lg border border-slate-200 px-3 py-2 text-sm text-slate-500 hover:text-red-600 dark:border-ink-600"
              >
                Descartar
              </button>
            </div>
          )}
        </div>
      )}

      {/* Financeiro */}
      {(doc.titulos.length > 0 || doc.duplicatas.length > 0) && (
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-ink-700 dark:bg-ink-900">
          <h2 className="mb-2 text-sm font-semibold text-slate-800 dark:text-slate-100">Contas a pagar</h2>
          {doc.titulos.length > 0 ? (
            <ul className="space-y-1 text-sm">
              {doc.titulos.map((t) => (
                <li key={t.id} className="flex justify-between text-slate-600 dark:text-slate-300">
                  <span>Parcela {t.parcela || "única"} · vence {dataBr(t.vencimento)}{t.bloqueado && <span className="ml-1 text-red-500">· pagamento bloqueado</span>}
                    {t.bloqueado && podeAprovar && (
                      <button type="button" disabled={Boolean(busy)} onClick={() => window.confirm("Liberar o pagamento mesmo com a divergência de valor?") && rodar("lib", () => liberarPagamentoAction(t.id), () => "Pagamento liberado.")} className="ml-2 text-xs font-medium text-brand-600 underline">Liberar</button>
                    )}</span>
                  <span>{brl(t.valor)} · {t.status}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-slate-500">
              A nota prevê {doc.duplicatas.length} parcela(s): {doc.duplicatas.map((d) => `${brl(d.valor)} em ${new Date(`${d.venc}T12:00:00-03:00`).toLocaleDateString("pt-BR")}`).join(", ")}. Os títulos nascem ao concluir a conferência.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
