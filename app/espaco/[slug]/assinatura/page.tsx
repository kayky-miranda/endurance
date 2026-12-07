import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { requireOrgAccess, sessionHasPermission } from "@/lib/auth";
import { loadBilling } from "@/lib/endurance/billing-service";
import { PLAN_CATALOG } from "@/lib/endurance/billing";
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

  const [{ billing, invoices }, seatsUsed] = await Promise.all([
    loadBilling(session.org),
    prisma.user.count({ where: { organizationId: session.org } }),
  ]);

  // Conta sem contratação não chega aqui: o layout do espaço a manda para a
  // etapa que falta antes de renderizar qualquer página interna.
  return (
    <>
      <CyclePreviewCard org={session.org} />
      <BillingClient
      slug={slug}
      plans={PLAN_CATALOG}
      billing={billing}
      invoices={invoices}
        seatsUsed={seatsUsed}
      />
    </>
  );
}
