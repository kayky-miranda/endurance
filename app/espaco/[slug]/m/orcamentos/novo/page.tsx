import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { sessionHasPermission } from "@/lib/auth";
import { diaBrasilia } from "@/lib/endurance/quote-rules";
import { loadModule, DeniedModule, EmptyCard } from "../../module-kit";
import EditorOrcamento from "../editor";

export default async function NovoOrcamentoPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { mod, session, denied } = await loadModule(slug, "orcamentos");
  if (denied) return <DeniedModule slug={slug} mod={mod} />;
  if (!session) return <EmptyCard>Sessão expirada.</EmptyCard>;
  return (
    <div className="space-y-5">
      <Link href={`/espaco/${slug}/m/orcamentos`} className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-brand-500">
        <ArrowLeft className="h-4 w-4" /> Orçamentos
      </Link>
      <h1 className="text-2xl font-bold tracking-tight">Novo orçamento</h1>
      <EditorOrcamento
        slug={slug}
        hoje={diaBrasilia(new Date())}
        podeCadastrar={sessionHasPermission(session, "customers.manage")}
        inicial={{
          id: null,
          cliente: null,
          validade: diaBrasilia(new Date(Date.now() + 15 * 864e5)),
          itens: [],
          discountType: "valor",
          discountInput: 0,
          impostos: 0,
          paymentTerm: "",
          deliveryTerm: "",
          note: "",
        }}
      />
    </div>
  );
}
