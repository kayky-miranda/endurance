import { loadEnvConfig } from "@next/env";
import { PrismaClient } from "@prisma/client";
import { E2E_EMAIL_DOMAIN } from "./helpers";
import { prepararBancoDeTeste, chaveAsaasDeSandbox } from "./banco-alvo";

/**
 * Apaga as organizações criadas pelos testes (donos com e-mail no domínio
 * reservado). O delete em Organization cascateia usuários, produtos, vendas,
 * documentos fiscais, caixa e financeiro.
 */
export default async function globalTeardown(): Promise<void> {
  // A trava de novo, aqui: este é o passo que APAGA. Nunca em produção.
  prepararBancoDeTeste();
  loadEnvConfig(process.cwd());
  const prisma = new PrismaClient();
  try {
    const owners = await prisma.user.findMany({
      where: { email: { endsWith: `@${E2E_EMAIL_DOMAIN}` } },
      select: { organizationId: true },
    });
    const ids = Array.from(new Set(owners.map((o) => o.organizationId)));
    if (ids.length > 0) {
      // O cadastro cria assinatura no SANDBOX do Asaas. Cancela antes de
      // apagar a empresa, senão o id se perde e a assinatura fica lá. Só fala
      // com o host de sandbox, e só com chave de sandbox.
      const chave = chaveAsaasDeSandbox();
      if (chave) {
        const subs = await prisma.subscription.findMany({
          where: { organizationId: { in: ids }, asaasSubscriptionId: { not: null } },
          select: { asaasSubscriptionId: true },
        });
        let canceladas = 0;
        for (const s of subs) {
          const r = await fetch(
            `https://api-sandbox.asaas.com/v3/subscriptions/${s.asaasSubscriptionId}`,
            { method: "DELETE", headers: { access_token: chave, "User-Agent": "ENDURANCE-e2e" } },
          ).catch(() => null);
          if (r?.ok) canceladas++;
        }
        if (subs.length)
          console.info(`[e2e:teardown] ${canceladas}/${subs.length} assinatura(s) de sandbox cancelada(s).`);
      }
      const res = await prisma.organization.deleteMany({
        where: { id: { in: ids } },
      });
      console.info(`[e2e:teardown] ${res.count} organização(ões) removida(s).`);
    }
  } finally {
    await prisma.$disconnect();
  }
}
