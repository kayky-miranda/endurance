import "server-only";
import { prisma } from "@/lib/db";
import { getPatient, type PatientDetail } from "./pacientes";
import { getPatientExams, type LabExamRow } from "./lab-exams";
import { getPatientBriefing, type MetricTrend } from "./patient-briefing";
import { getPatientPlansFull, type MealPlanFull } from "./planos";
import { getPatientWorkoutsFull, type WorkoutFull } from "./treinos";
import type { DocumentType } from "./document-catalog";
import { valorPorExtenso } from "./valor-por-extenso";
import { decimalParaCents } from "./usage-metering";

/**
 * Dados de cada documento imprimível. Uma função por tipo, todas devolvendo um
 * payload discriminado por `type` — assim o renderizador é uma troca exaustiva
 * e o compilador cobra quando um documento novo entra no catálogo.
 *
 * Só carrega o que o documento imprime: nada de reaproveitar uma consulta
 * pesada "porque já existe".
 */

export interface PatientLite {
  name: string;
  birthDate: string | null;
  cpf: string;
  insuranceName: string;
}

export type DocumentPayload =
  | {
      type: "declaracao-comparecimento";
      patient: PatientLite;
      visit: {
        startsAt: string;
        startTime: string;
        endTime: string;
        professional: string;
      } | null;
    }
  | {
      type: "solicitacao-exames";
      patient: PatientLite;
      hypothesis: string;
    }
  | {
      type: "anamnese";
      patient: PatientLite;
      status: string;
      items: { question: string; answer: string }[];
    }
  | {
      type: "prontuario";
      patient: PatientLite;
      notes: {
        createdAt: string;
        title: string;
        content: string;
        cid: string;
        cidDescription: string;
        authorName: string;
      }[];
    }
  | { type: "evolucao"; patient: PatientLite; trends: MetricTrend[] }
  | { type: "resultados-exames"; patient: PatientLite; exams: LabExamRow[] }
  | {
      type: "historico-consultas";
      patient: PatientLite;
      appointments: {
        startsAt: string;
        service: string;
        professional: string;
        status: string;
      }[];
    }
  | {
      type: "plano-alimentar";
      patient: PatientLite;
      plan: MealPlanFull | null;
    }
  | {
      type: "prescricao-treino";
      patient: PatientLite;
      workout: WorkoutFull | null;
    }
  | { type: "ficha-cadastral"; detail: PatientDetail }
  | {
      type: "recibo-atendimento";
      patient: PatientLite;
      recibo: ReciboAtendimento;
    };

/** O que o recibo de um atendimento afirma. Valor em CENTAVOS. */
export interface ReciboAtendimento {
  appointmentId: string;
  valorCents: number;
  valorPorExtenso: string;
  servico: string;
  /** Data e hora do atendimento (ISO). */
  realizadoEm: string;
  profissional: string;
  /** Quem assina: o profissional do atendimento, não quem está logado. */
  profissionalId: string | null;
}

const hhmm = (d: Date) =>
  d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

async function patientLite(
  org: string,
  customerId: string,
): Promise<PatientLite | null> {
  const [customer, profile] = await Promise.all([
    prisma.customer.findFirst({
      where: { id: customerId, organizationId: org },
      select: { name: true, document: true },
    }),
    prisma.patientProfile.findFirst({
      where: { organizationId: org, customerId },
      select: { birthDate: true, insuranceName: true },
    }),
  ]);
  if (!customer) return null;
  return {
    name: customer.name,
    cpf: customer.document ?? "",
    birthDate: profile?.birthDate ? profile.birthDate.toISOString() : null,
    insuranceName: profile?.insuranceName ?? "",
  };
}

/**
 * Monta o payload do documento. Devolve `null` quando o paciente não existe na
 * organização — o chamador transforma em 404, sem vazar existência entre orgs.
 */
export async function buildDocument(
  org: string,
  type: DocumentType,
  customerId: string,
): Promise<DocumentPayload | null> {
  if (type === "recibo-atendimento")
    return buildReciboAtendimento(org, customerId);

  if (type === "ficha-cadastral") {
    const detail = await getPatient(org, customerId);
    return detail ? { type, detail } : null;
  }

  const patient = await patientLite(org, customerId);
  if (!patient) return null;

  switch (type) {
    case "declaracao-comparecimento": {
      // O atendimento mais recente já concluído é o que se declara.
      const a = await prisma.appointment.findFirst({
        where: { organizationId: org, customerId, status: "atendido" },
        orderBy: { startsAt: "desc" },
        select: { startsAt: true, durationMin: true, professional: true },
      });
      return {
        type,
        patient,
        visit: a
          ? {
              startsAt: a.startsAt.toISOString(),
              startTime: hhmm(a.startsAt),
              endTime: hhmm(
                new Date(a.startsAt.getTime() + a.durationMin * 60_000),
              ),
              professional: a.professional,
            }
          : null,
      };
    }

    case "solicitacao-exames": {
      // Indicação sugerida: o CID da anotação mais recente, quando houver.
      const note = await prisma.clinicalNote.findFirst({
        where: { organizationId: org, customerId, cid: { not: "" } },
        orderBy: { createdAt: "desc" },
        select: { cid: true, cidDescription: true },
      });
      return {
        type,
        patient,
        hypothesis: note
          ? `${note.cid}${note.cidDescription ? ` — ${note.cidDescription}` : ""}`
          : "",
      };
    }

    case "anamnese": {
      const a = await prisma.anamnese.findFirst({
        where: { organizationId: org, customerId },
        select: {
          status: true,
          items: {
            orderBy: { position: "asc" },
            select: { question: true, answer: true },
          },
        },
      });
      return {
        type,
        patient,
        status: a?.status === "concluida" ? "concluída" : a ? "rascunho" : "",
        items: a?.items ?? [],
      };
    }

    case "prontuario": {
      const notes = await prisma.clinicalNote.findMany({
        where: { organizationId: org, customerId },
        orderBy: { createdAt: "desc" },
        take: 50,
        select: {
          createdAt: true,
          title: true,
          content: true,
          cid: true,
          cidDescription: true,
          authorName: true,
        },
      });
      return {
        type,
        patient,
        notes: notes.map((n) => ({
          ...n,
          createdAt: n.createdAt.toISOString(),
        })),
      };
    }

    case "evolucao": {
      const b = await getPatientBriefing(org, customerId);
      return { type, patient, trends: b?.trends ?? [] };
    }

    case "resultados-exames": {
      const v = await getPatientExams(org, customerId, 80);
      return { type, patient, exams: v.exams };
    }

    case "plano-alimentar": {
      // O plano ATIVO é o que se entrega. `getPatientPlansFull` já ordena
      // ativo primeiro, então o primeiro da lista é o vigente; se nenhum estiver
      // ativo, o documento diz isso em vez de imprimir um plano revogado como
      // se valesse.
      const { plans } = await getPatientPlansFull(org, customerId);
      return { type, patient, plan: plans.find((p) => p.active) ?? null };
    }

    case "prescricao-treino": {
      const { workouts } = await getPatientWorkoutsFull(org, customerId);
      return { type, patient, workout: workouts.find((w) => w.active) ?? null };
    }

    case "historico-consultas": {
      const rows = await prisma.appointment.findMany({
        where: { organizationId: org, customerId },
        orderBy: { startsAt: "desc" },
        take: 100,
        select: {
          startsAt: true,
          service: true,
          professional: true,
          status: true,
        },
      });
      return {
        type,
        patient,
        appointments: rows.map((a) => ({
          ...a,
          startsAt: a.startsAt.toISOString(),
        })),
      };
    }
  }
}

/**
 * Recibo de UM atendimento. O id é o do atendimento, não o do paciente.
 *
 * Só sai de atendimento CONCLUÍDO e com valor: recibo afirma que um valor foi
 * pago por um serviço prestado. Agendado, faltou ou sem preço devolve null
 * (404) — um recibo de atendimento que não aconteceu é documento falso.
 */
async function buildReciboAtendimento(
  org: string,
  appointmentId: string,
): Promise<DocumentPayload | null> {
  const a = await prisma.appointment.findFirst({
    where: { id: appointmentId, organizationId: org },
    select: {
      id: true,
      status: true,
      price: true,
      service: true,
      startsAt: true,
      professional: true,
      professionalId: true,
      customerId: true,
      customerName: true,
    },
  });
  if (!a || a.status !== "atendido") return null;
  const valorCents = decimalParaCents(a.price);
  if (valorCents <= 0) return null;

  const cadastro = a.customerId ? await patientLite(org, a.customerId) : null;
  const patient: PatientLite = cadastro ?? {
    name: a.customerName || "—",
    cpf: "",
    birthDate: null,
    insuranceName: "",
  };

  return {
    type: "recibo-atendimento",
    patient,
    recibo: {
      appointmentId: a.id,
      valorCents,
      valorPorExtenso: valorPorExtenso(valorCents),
      servico: a.service,
      realizadoEm: a.startsAt.toISOString(),
      profissional: a.professional,
      profissionalId: a.professionalId,
    },
  };
}
