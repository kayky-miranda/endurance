/**
 * Geração de iCalendar (.ics) — PURO, sem "server-only": importável de client e
 * server e testável isoladamente. Formato RFC 5545, aceito por Google Agenda,
 * Outlook e Apple Calendário. É um arquivo REAL e padrão (não é integração
 * simulada): o profissional/paciente importa o evento no próprio calendário.
 */

export interface IcsEvent {
  uid: string;
  start: Date;
  durationMin: number;
  summary: string;
  description?: string;
  location?: string;
  /** Momento de geração (default: agora) — vira o DTSTAMP. */
  stamp?: Date;
  /**
   * `start` é HORA DE PAREDE (o que a pessoa digitou na agenda), lida com o
   * relógio do processo — é assim que a agenda grava (`new Date(a, m, d, h)`).
   * Sai como `TZID=America/Sao_Paulo`, e não em UTC.
   *
   * Por que existe: a produção roda em UTC. Um horário de 10:00 era gravado
   * como 10:00Z e o .ics dizia 10:00Z — o calendário do cliente mostrava 07:00.
   * Lendo a hora de parede pelos getters locais, o .ics diz 10:00 em Brasília
   * tanto num servidor em UTC quanto numa máquina em BRT.
   */
  horaDeParede?: boolean;
}

export const TZID_AGENDA = "America/Sao_Paulo";

/** Brasília sem horário de verão (extinto em 2019): -03:00 o ano todo. */
const VTIMEZONE_SAO_PAULO = [
  "BEGIN:VTIMEZONE",
  `TZID:${TZID_AGENDA}`,
  "BEGIN:STANDARD",
  "DTSTART:19700101T000000",
  "TZOFFSETFROM:-0300",
  "TZOFFSETTO:-0300",
  "TZNAME:-03",
  "END:STANDARD",
  "END:VTIMEZONE",
];

/** Escapa texto para um valor de propriedade iCalendar (RFC 5545 §3.3.11). */
function escapeText(v: string): string {
  return (v || "")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r?\n/g, "\\n");
}

/** Data/hora em UTC no formato compacto: YYYYMMDDTHHMMSSZ. */
function toUtcStamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}` +
    `T${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`
  );
}

/** Hora de parede no formato compacto, sem Z: YYYYMMDDTHHMMSS (getters locais). */
function toLocalStamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}` +
    `T${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  );
}

/** Dobra linhas longas em 75 octetos (RFC 5545 §3.1), continuação com espaço. */
function fold(line: string): string {
  if (line.length <= 75) return line;
  const parts: string[] = [];
  let rest = line;
  parts.push(rest.slice(0, 75));
  rest = rest.slice(75);
  while (rest.length > 74) {
    parts.push(" " + rest.slice(0, 74));
    rest = rest.slice(74);
  }
  if (rest.length) parts.push(" " + rest);
  return parts.join("\r\n");
}

export function buildIcs(event: IcsEvent): string {
  const dur = Number.isFinite(event.durationMin)
    ? Math.max(1, event.durationMin)
    : 30;
  const end = new Date(event.start.getTime() + dur * 60_000);
  const stamp = event.stamp ?? new Date();

  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//ENDURANCE//Agenda//PT-BR",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    ...(event.horaDeParede ? VTIMEZONE_SAO_PAULO : []),
    "BEGIN:VEVENT",
    `UID:${escapeText(event.uid)}`,
    `DTSTAMP:${toUtcStamp(stamp)}`,
    ...(event.horaDeParede
      ? [
          `DTSTART;TZID=${TZID_AGENDA}:${toLocalStamp(event.start)}`,
          `DTEND;TZID=${TZID_AGENDA}:${toLocalStamp(end)}`,
        ]
      : [`DTSTART:${toUtcStamp(event.start)}`, `DTEND:${toUtcStamp(end)}`]),
    `SUMMARY:${escapeText(event.summary)}`,
    ...(event.description
      ? [`DESCRIPTION:${escapeText(event.description)}`]
      : []),
    ...(event.location ? [`LOCATION:${escapeText(event.location)}`] : []),
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  // CRLF entre linhas (RFC 5545) + dobra de linhas longas.
  return lines.map(fold).join("\r\n") + "\r\n";
}

/** Nome de arquivo seguro para o .ics a partir de um rótulo livre. */
export function icsFilename(label: string): string {
  const slug =
    (label || "atendimento")
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "atendimento";
  return `${slug}.ics`;
}
