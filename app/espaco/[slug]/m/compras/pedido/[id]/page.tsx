import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { prisma } from "@/lib/db";
import { money } from "@/lib/endurance/money";
import { hasPermission } from "@/lib/endurance/permissions";
import { historicoAprovacao } from "@/lib/endurance/order-approval";
import { loadModule, DeniedModule, EmptyCard } from "../../../module-kit";
import PedidoClient from "./pedido-client";

/** Ajuste de um pedido que ainda não foi ao fornecedor (D68). */
export default async function PedidoPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const { mod, session, denied } = await loadModule(slug, "compras");
  if (denied) return <DeniedModule slug={slug} mod={mod} />;
  if (!session) return <EmptyCard>Sessão expirada.</EmptyCard>;
  const o = await prisma.purchaseOrder.findUnique({ where: { id }, include: { items: true, supplier: { select: { name: true } } } });
  if (!o || o.organizationId !== session.org) notFound();
  const historico = await historicoAprovacao(session.org, id);
  const editavel = (o.status === "aberto" || o.status === "reprovado") && hasPermission(session.role, session.permissions, "purchasing.manage");
  return (
    <div className="space-y-5">
      <Link href={`/espaco/${slug}/m/compras`} className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-brand-500">
        <ArrowLeft className="h-4 w-4" /> Quadro de compras
      </Link>
      <h1 className="text-lg font-semibold text-slate-800 dark:text-slate-100">Pedido PC-{id.slice(-6).toUpperCase()} — {o.supplier.name}</h1>
      <PedidoClient
        id={id}
        status={o.status}
        editavel={editavel}
        frete={money(o.frete)}
        desconto={money(o.desconto)}
        itens={o.items.map((i) => ({ id: i.id, name: i.name, quantity: i.quantity, unitCost: money(i.unitCost) }))}
      />
      {historico.length > 0 && (
        <ul className="space-y-1 text-sm text-slate-600 dark:text-slate-300">
          {historico.map((h, k) => (
            <li key={k}>{new Date(h.em).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })} · <strong>{h.decisao}</strong> · {h.por}{h.nota && ` — ${h.nota}`}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
