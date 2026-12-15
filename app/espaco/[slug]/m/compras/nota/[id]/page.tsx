import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { hasPermission } from "@/lib/endurance/permissions";
import { getDocumentoDetalhe } from "@/lib/endurance/purchase-docs";
import { loadModule, DeniedModule, EmptyCard } from "../../../module-kit";
import NotaClient from "./nota-client";
import Anexos from "../../../anexos";

/** Documento de entrada: receber, conferir e concluir (D65). */
export default async function NotaPage({
  params,
}: {
  params: Promise<{ slug: string; id: string }>;
}) {
  const { slug, id } = await params;
  const { mod, session, denied } = await loadModule(slug, "compras");
  if (denied) return <DeniedModule slug={slug} mod={mod} />;
  if (!session) return <EmptyCard>Sessão expirada.</EmptyCard>;
  const doc = await getDocumentoDetalhe(session.org, id);
  if (!doc) notFound();
  const pode = (p: Parameters<typeof hasPermission>[2]) => hasPermission(session.role, session.permissions, p);
  return (
    <div className="space-y-5">
      <Link href={`/espaco/${slug}/m/compras`} className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-brand-500">
        <ArrowLeft className="h-4 w-4" /> Quadro de compras
      </Link>
      <NotaClient
        slug={slug}
        doc={doc}
        podeGerenciar={pode("purchasing.manage")}
        podeManifestar={pode("fiscal.manage")}
        podeAprovar={pode("purchasing.approve")}
        podeCadastrarFornecedor={pode("suppliers.manage")}
      />
      <Anexos
        slug={slug}
        entidade="documento_entrada"
        entidadeId={doc.id}
        titulo="Evidências do recebimento (fotos, canhoto, avarias)"
        podeRemover={pode("purchasing.manage")}
      />
    </div>
  );
}
