import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { TRIAL_DAYS } from "@/lib/endurance/billing";
import {
  estadoDoCadastro,
  planosContrataveis,
  ROTA_DA_ETAPA,
} from "@/lib/endurance/cadastro-etapas";
import PlanoClient from "./plano-client";

export const metadata = { title: "ENDURANCE — escolha seu plano" };

export default async function PlanoPage() {
  const session = await getSession();
  if (!session) redirect("/entrar");

  // Quem já concluiu não volta para cá: a tela de troca de plano é outra, e
  // cobra a diferença. Quem já escolheu segue para o pagamento.
  const estado = await estadoDoCadastro(session.org);
  if (estado.pendente === null) redirect(`/espaco/${session.slug}`);
  if (estado.pendente === "pagamento") redirect(ROTA_DA_ETAPA.pagamento);

  const planos = planosContrataveis().map((p) => ({
    id: p.id,
    name: p.name,
    priceMonthly: p.priceMonthly as number,
    description: p.description,
    features: p.features,
    seats: p.seats,
    featured: p.featured,
  }));

  return <PlanoClient planos={planos} diasDeTeste={TRIAL_DAYS} />;
}
