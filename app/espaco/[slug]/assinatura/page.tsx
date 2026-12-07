import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { requireOrgAccess, sessionHasPermission } from "@/lib/auth";
import { loadBilling } from "@/lib/endurance/billing-service";
import { vitrineDePlanos } from "@/lib/endurance/plan-showcase";
import BillingClient from "./billing-client";
import CyclePreviewCard from "./cycle-preview-card";

export default async function AssinaturaPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const session = await requireOrgAccess(slug);
  if (!sessionHasPermission(session, "subscription.manage"))
    redirect(`/espaco/${slug}`);

  const [{ billing, invoices }, seatsUsed, planos] = await Promise.all([
    loadBilling(session.org),
    prisma.user.count({ where: { organizationId: session.org } }),
    // Mesma vitrine de /precos e do onboarding. Antes era `PLAN_CATALOG`, e
    // um cliente no Flex via Teste/Professional/Business/Enterprise como
    // opções de troca — quatro planos que não estão mais à venda.
    vitrineDePlanos(),
  ]);

  // Conta sem contratação não chega aqui: o layout do espaço a manda para a
  // etapa que falta antes de renderizar qualquer página interna.
  return (
    <BillingClient
      slug={slug}
      plans={planos}
      billing={billing}
      invoices={invoices}
      seatsUsed={seatsUsed}
      previa={<CyclePreviewCard org={session.org} />}
    />
  );
}
