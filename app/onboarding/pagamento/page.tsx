import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { getSession } from "@/lib/auth";
import { TRIAL_DAYS } from "@/lib/endurance/billing";
import { termosParaContratarComRecuo } from "@/lib/endurance/plan-contract";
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

  // Pelos termos contratados, não por `planById`: o catálogo TypeScript não
  // conhece "flex", e o `!` escondia isso — a tela quebrava com "Algo deu
  // errado" logo depois de o cliente escolher o plano. Pego na verificação
  // no navegador.
  const contrato = await termosParaContratarComRecuo(estado.planoEscolhido!);
  if (!contrato) redirect(ROTA_DA_ETAPA.plano);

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
        id: contrato.termos.planId,
        name: contrato.termos.planName,
        mensalidadeCents: contrato.recorrenteCents,
        // A última tela antes do cartão é onde o percentual MAIS precisa
        // aparecer: depois dela o cliente já contratou.
        percentualBps: contrato.termos.condicoes.percentualBps,
        tetoCents: contrato.termos.condicoes.tetoCents,
      }}
      diasDeTeste={TRIAL_DAYS}
      emailDoTitular={session.email}
      documento={sub?.billingDocument || fiscal?.cnpj || ""}
    />
  );
}
