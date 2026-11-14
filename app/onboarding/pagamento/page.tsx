import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { TRIAL_DAYS, planById } from "@/lib/endurance/billing";
import {
  estadoDoCadastro,
  ROTA_DA_ETAPA,
} from "@/lib/endurance/cadastro-etapas";
import PagamentoClient from "./pagamento-client";

export const metadata = { title: "ENDURANCE — confirme a contratação" };

export default async function PagamentoPage() {
  const session = await getSession();
  if (!session) redirect("/entrar");

  const estado = await estadoDoCadastro(session.org);
  if (estado.pendente === null) redirect(`/espaco/${session.slug}`);
  // Sem plano escolhido não há preço para mostrar nem o que contratar.
  if (estado.pendente === "plano") redirect(ROTA_DA_ETAPA.plano);

  const plano = planById(estado.planoEscolhido!)!;

  // O documento pode já ter sido informado no cadastro fiscal; quando existe,
  // o campo vem preenchido em vez de pedir de novo.
  const [sub, fiscal] = await Promise.all([
    prisma.subscription.findUnique({
      where: { organizationId: session.org },
      select: { billingDocument: true },
    }),
    prisma.fiscalConfig.findUnique({
      where: { organizationId: session.org },
      select: { cnpj: true },
    }),
  ]);

  return (
    <PagamentoClient
      plano={{
        id: plano.id,
        name: plano.name,
        priceMonthly: plano.priceMonthly as number,
      }}
      diasDeTeste={TRIAL_DAYS}
      emailDoTitular={session.email}
      documento={sub?.billingDocument || fiscal?.cnpj || ""}
    />
  );
}
