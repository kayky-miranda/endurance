"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Ban, Check, Copy, Download, Hourglass, Link2, Loader2, Mail, MessageCircle, Pencil, Printer, Send, Share2, ThumbsDown, Undo2 } from "lucide-react";
import type { QuoteAction, QuoteStatus } from "@/lib/endurance/quote-rules";
import { converterOrcamentoAction, duplicarOrcamentoAction, situacaoOrcamentoAction } from "../../comercial-actions";
import { brl, btn, btnPri, diaBr } from "../../comercial-ui";

interface Q {
  id: string;
  number: string;
  status: QuoteStatus;
  acoes: QuoteAction[];
  pedido: { id: string; number: string } | null;
  shareToken: string | null;
  cliente: { nome: string; fone: string; email: string };
  total: number;
  validade: string;
}

export default function AcoesOrcamento({ slug, q }: { slug: string; q: Q }) {
  const router = useRouter();
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null);
  const base = `/espaco/${slug}/m/orcamentos/${q.id}`;
  const pdf = `${base}/pdf`;

  async function rodar<T extends { ok: boolean; error?: string }>(k: string, fn: () => Promise<T>, ok: (r: T) => string | void) {
    setBusy(k);
    setMsg(null);
    try {
      const r = await fn();
      if (!r.ok) return setMsg({ ok: false, texto: r.error ?? "Não foi possível concluir." });
      const t = ok(r);
      if (t) setMsg({ ok: true, texto: t });
      router.refresh();
    } catch {
      setMsg({ ok: false, texto: "Sem resposta do servidor. Recarregue antes de tentar de novo." });
    } finally {
      setBusy("");
    }
  }
  function mudar(a: QuoteAction, feito: string) {
    let motivo = "";
    if (a === "recusar" || a === "cancelar") {
      const m = window.prompt(a === "recusar" ? "Motivo da recusa (opcional):" : "Motivo do cancelamento:");
      if (m === null) return;
      motivo = m;
    }
    if (a === "reabrir" && q.shareToken && !window.confirm("Reabrir tira do ar o link já enviado ao cliente. Continuar?")) return;
    void rodar(a, () => situacaoOrcamentoAction(q.id, a, motivo), () => feito);
  }

  const link = () => `${window.location.origin}/orcamento/${q.shareToken}`;
  const texto = () =>
    `Olá, ${q.cliente.nome}! Segue o orçamento ${q.number}, no valor de ${brl(q.total)}, válido até ${diaBr(q.validade)}:\n${link()}`;
  async function compartilhar() {
    // Celular e navegador com suporte: manda o ARQUIVO. Senão, copia o link.
    try {
      const b = await (await fetch(pdf)).blob();
      const arq = new File([b], `${q.number}.pdf`, { type: "application/pdf" });
      if (navigator.canShare?.({ files: [arq] })) return await navigator.share({ files: [arq], title: `Orçamento ${q.number}` });
    } catch (e) {
      if ((e as Error).name === "AbortError") return; // a pessoa desistiu
    }
    await copiar();
  }
  async function copiar() {
    try {
      await navigator.clipboard.writeText(link());
      setMsg({ ok: true, texto: "Link copiado. Quem tiver o link consegue ver este orçamento." });
    } catch {
      setMsg({ ok: true, texto: `Copie o link: ${link()}` });
    }
  }
  const fone = q.cliente.fone.replace(/\D/g, "");
  const wa = `https://wa.me/${fone ? (fone.length >= 12 ? fone : `55${fone}`) : ""}`;
  const ic = (k: string, I: typeof Send) => (busy === k ? <Loader2 className="h-4 w-4 animate-spin" /> : <I className="h-4 w-4" />);
  const tem = (a: QuoteAction) => q.acoes.includes(a);
  const B = (a: QuoteAction, label: string, I: typeof Send, feito: string, pri = false) =>
    tem(a) && (
      <button type="button" disabled={Boolean(busy)} className={pri ? btnPri : btn} onClick={() => mudar(a, feito)}>
        {ic(a, I)} {label}
      </button>
    );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2" aria-label="Andamento">
        {B("enviar", "Marcar como enviado", Send, "Orçamento enviado. O link para o cliente já está disponível.", true)}
        {B("aprovar", "Cliente aprovou", Check, "Aprovado. Agora dá para gerar o pedido de venda.", true)}
        {q.status === "aprovado" && (
          <button
            type="button"
            disabled={Boolean(busy)}
            className={btnPri}
            onClick={() =>
              rodar("converter", () => converterOrcamentoAction(q.id), (r) => {
                if (r.ok) router.push(`/espaco/${slug}/m/pedidos_venda/${r.orderId}`);
              })
            }
          >
            {ic("converter", ArrowRight)} Converter em pedido de venda
          </button>
        )}
        {q.pedido && (
          <Link href={`/espaco/${slug}/m/pedidos_venda/${q.pedido.id}`} className={btnPri}>
            <ArrowRight className="h-4 w-4" /> Abrir pedido {q.pedido.number}
          </Link>
        )}
        {B("aguardar", "Cliente está avaliando", Hourglass, "Marcado como aguardando aprovação.")}
        {B("recusar", "Cliente recusou", ThumbsDown, "Recusa registrada.")}
        {q.status === "rascunho" && <Link href={`${base}/editar`} className={btn}><Pencil className="h-4 w-4" /> Editar</Link>}
        {B("reabrir", "Reabrir para editar", Undo2, "Voltou a rascunho.")}
        <button type="button" disabled={Boolean(busy)} className={btn} onClick={() => rodar("dup", () => duplicarOrcamentoAction(q.id), (r) => { if (r.ok) router.push(`/espaco/${slug}/m/orcamentos/${r.id}`); })}>
          {ic("dup", Copy)} Duplicar
        </button>
        {B("cancelar", "Cancelar", Ban, "Orçamento cancelado.")}
      </div>
      <div className="flex flex-wrap items-center gap-2" aria-label="Documento">
        <a href={`${pdf}?baixar=1`} className={btn}><Download className="h-4 w-4" /> Baixar PDF</a>
        <a href={pdf} target="_blank" rel="noopener" className={btn}><Printer className="h-4 w-4" /> Abrir para imprimir</a>
        {q.shareToken ? (
          <>
            <button type="button" className={btn} onClick={() => window.open(`${wa}?text=${encodeURIComponent(texto())}`, "_blank", "noopener")}><MessageCircle className="h-4 w-4" /> WhatsApp</button>
            <button type="button" className={btn} onClick={() => { window.location.href = `mailto:${q.cliente.email}?subject=${encodeURIComponent(`Orçamento ${q.number}`)}&body=${encodeURIComponent(texto())}`; }}><Mail className="h-4 w-4" /> E-mail</button>
            <button type="button" className={btn} onClick={compartilhar}><Share2 className="h-4 w-4" /> Compartilhar</button>
            <button type="button" className={btn} onClick={copiar}><Link2 className="h-4 w-4" /> Copiar link</button>
          </>
        ) : (
          q.status === "rascunho" && <span className="text-xs text-slate-400">O link para o cliente aparece depois de marcar como enviado.</span>
        )}
      </div>
      {msg && (
        <p role={msg.ok ? "status" : "alert"} className={`rounded-xl px-4 py-2.5 text-sm ${msg.ok ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "bg-red-500/10 text-red-600 dark:text-red-400"}`}>
          {msg.texto}
        </p>
      )}
    </div>
  );
}
