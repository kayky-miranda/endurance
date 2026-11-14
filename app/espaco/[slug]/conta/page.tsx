import { requireOrgAccess } from "@/lib/auth";
import { prisma } from "@/lib/db";
import ContaClient from "./conta-client";
import SecuritySection from "./security-section";

export default async function MinhaContaPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const session = await requireOrgAccess(slug);

  const user = await prisma.user.findUnique({
    where: { id: session.sub },
    select: {
      totpEnabledAt: true,
      totpBackupCodes: true,
      phone: true,
      jobTitle: true,
      profile: true,
      createdAt: true,
      lastLoginAt: true,
      organization: { select: { name: true } },
    },
  });

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <header>
        <h1 className="text-xl font-bold text-slate-900 dark:text-white">
          Minha conta
        </h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Seus dados pessoais, segurança e privacidade.
        </p>
      </header>

      <ContaClient
        name={session.name}
        email={session.email}
        role={session.role}
        emailVerified={session.emailVerified ?? false}
        phone={user?.phone ?? ""}
        jobTitle={user?.jobTitle ?? ""}
        profile={user?.profile ?? ""}
        orgName={user?.organization?.name ?? "—"}
        createdAt={user?.createdAt?.toISOString() ?? null}
        lastLoginAt={user?.lastLoginAt?.toISOString() ?? null}
      />

      <SecuritySection
        totpEnabled={!!user?.totpEnabledAt}
        backupCodesRemaining={user?.totpBackupCodes.length ?? 0}
      />
    </div>
  );
}
