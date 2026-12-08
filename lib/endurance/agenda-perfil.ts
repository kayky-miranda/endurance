/**
 * Uma agenda, dois vocabulários.
 *
 * O motor de agendamento (`agenda.ts`, conflitos, bloqueios, lista de espera,
 * comissões) sempre foi genérico — o comentário dele já dizia que servia ao
 * salão. Só a TELA nasceu presa à clínica: a rota `agenda_consultas`, o
 * "Paciente" da lista de espera, o "Consulta, sessão…" do serviço e a
 * declaração de comparecimento. Com isso o módulo "agenda" do salão ficou
 * como "em desenvolvimento" tendo o motor pronto.
 *
 * Este módulo é puro (sem servidor) para ser lido pelos componentes de cliente.
 */

export type AgendaModuloId = "agenda_consultas" | "agenda";

export interface AgendaPerfil {
  moduleId: AgendaModuloId;
  /** Segmento da rota em /espaco/[slug]/m/. */
  rota: AgendaModuloId;
  /** Quem é atendido: "Paciente" na clínica, "Cliente" no salão. */
  pessoa: string;
  /** Exemplo no campo de serviço. */
  servicoExemplo: string;
  /** Declaração de comparecimento: documento de saúde, só na clínica. */
  declaracaoDeComparecimento: boolean;
}

export const PERFIS_DE_AGENDA: Record<AgendaModuloId, AgendaPerfil> = {
  agenda_consultas: {
    moduleId: "agenda_consultas",
    rota: "agenda_consultas",
    pessoa: "Paciente",
    servicoExemplo: "Consulta, sessão…",
    declaracaoDeComparecimento: true,
  },
  agenda: {
    moduleId: "agenda",
    rota: "agenda",
    pessoa: "Cliente",
    servicoExemplo: "Corte, escova, coloração…",
    declaracaoDeComparecimento: false,
  },
};

/** Rota da agenda ativa no espaço — a clínica tem precedência se houver as duas. */
export function rotaDaAgenda(
  modulos: ReadonlySet<string>,
): AgendaModuloId | null {
  if (modulos.has("agenda_consultas")) return "agenda_consultas";
  if (modulos.has("agenda")) return "agenda";
  return null;
}
