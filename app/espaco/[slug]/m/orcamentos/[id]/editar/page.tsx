import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { sessionHasPermission } from "@/lib/auth";
import { diaBrasilia } from "@/lib/endurance/quote-rules";
import { detalheOrcamento } from "@/lib/endurance/sales-quotes";
import { loadModule, DeniedModule, EmptyCard } from "../../../module-kit";
import EditorOrcamento from "../../editor";

export default async function EditarOrcamentoPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const { mod, session, denied } = await loadModule(slug, "orcamentos");
  if (denied) return <DeniedModule slug={slug} mod={mod} />;
  if (!session) return <EmptyCard>Sessão expirada.</EmptyCard>;
  const q = await detalheOrcamento(
    { org: session.org, sub: session.sub, name: session.name, veTudo: sessionHasPermission(session, "sales.view_all") },
    id,
  );
  if (!q) notFound();
  if (q.status !== "rascunho") redirect(`/espaco/${slug}/m/orcamentos/${id}`);
  const s = (n: number) => (n ? n.toFixed(2).replace(".", ",") : "");
  return (
    <div className="space-y-5">
      <Link href={`/espaco/${slug}/m/orcamentos/${id}`} className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-brand-500">
        <ArrowLeft className="h-4 w-4" /> {q.number}
      </Link>
      <h1 className="text-2xl font-bold tracking-tight">Editar {q.number}</h1>
      <EditorOrcamento
        slug={slug}
        hoje={diaBrasilia(new Date())}
        podeCadastrar={sessionHasPermission(session, "customers.manage")}
        inicial={{
          id: q.id,
          cliente: { id: q.cliente.id, name: q.cliente.nome, document: q.cliente.doc, phone: q.cliente.fone, email: q.cliente.email },
          validade: q.validade,
          itens: q.itens.map((i) => ({
            productId: i.productId,
            name: i.name,
            code: i.code,
            unit: i.unit,
            q: String(i.quantity),
            p: s(i.unitPrice),
            d: s(i.discount),
          })),
          discountType: q.discountType,
          discountInput: q.discountInput,
          impostos: q.impostos,
          paymentTerm: q.paymentTerm,
          deliveryTerm: q.deliveryTerm,
          note: q.note,
        }}
      />
    </div>
  );
}
