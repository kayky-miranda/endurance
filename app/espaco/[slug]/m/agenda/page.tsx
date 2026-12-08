import {
  AgendaModulo,
  type AgendaSearchParams,
} from "../agenda_consultas/agenda-modulo";

/**
 * Agenda online do salão. Mesmo motor e mesma tela da agenda da clínica, com
 * o vocabulário do salão (ver `lib/endurance/agenda-perfil.ts`).
 */
export default async function AgendaSalaoPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<AgendaSearchParams>;
}) {
  const { slug } = await params;
  return <AgendaModulo slug={slug} sp={await searchParams} moduleId="agenda" />;
}
