import { describe, it, expect } from "vitest";
import { buildIcs, icsFilename } from "@/lib/endurance/icalendar";

describe("buildIcs", () => {
  const base = {
    uid: "appt-123@endurance",
    start: new Date(Date.UTC(2026, 6, 30, 17, 30, 0)), // 30/07/2026 17:30 UTC
    durationMin: 30,
    summary: "Consulta — Maria",
    stamp: new Date(Date.UTC(2026, 6, 28, 12, 0, 0)),
  };

  it("gera um VCALENDAR/VEVENT válido com DTSTART/DTEND em UTC", () => {
    const ics = buildIcs(base);
    expect(ics).toContain("BEGIN:VCALENDAR");
    expect(ics).toContain("BEGIN:VEVENT");
    expect(ics).toContain("UID:appt-123@endurance");
    expect(ics).toContain("DTSTART:20260730T173000Z");
    expect(ics).toContain("DTEND:20260730T180000Z"); // +30min
    expect(ics).toContain("DTSTAMP:20260728T120000Z");
    expect(ics).toContain("END:VCALENDAR");
    expect(ics.endsWith("\r\n")).toBe(true);
    // Usa CRLF entre linhas.
    expect(ics).toContain("\r\n");
  });

  it("escapa vírgula, ponto-e-vírgula e quebra de linha", () => {
    const ics = buildIcs({
      ...base,
      summary: "Retorno; controle, revisão",
      description: "linha1\nlinha2",
    });
    expect(ics).toContain("SUMMARY:Retorno\\; controle\\, revisão");
    expect(ics).toContain("DESCRIPTION:linha1\\nlinha2");
  });

  it("omite DESCRIPTION/LOCATION quando ausentes", () => {
    const ics = buildIcs(base);
    expect(ics).not.toContain("DESCRIPTION:");
    expect(ics).not.toContain("LOCATION:");
  });

  it("duração inválida cai para 30 min", () => {
    const ics = buildIcs({ ...base, durationMin: NaN as unknown as number });
    expect(ics).toContain("DTEND:20260730T180000Z");
  });
});

describe("icsFilename", () => {
  it("normaliza acentos e caracteres para um slug .ics", () => {
    expect(icsFilename("Consulta — João Coração")).toBe(
      "consulta-joao-coracao.ics",
    );
  });
  it("usa fallback quando vazio", () => {
    expect(icsFilename("")).toBe("atendimento.ics");
  });
});

describe("buildIcs — hora de parede da agenda", () => {
  // Como a agenda grava: hora de parede pelo relógio do processo.
  const dezDaManha = new Date(2026, 11, 15, 10, 0, 0);
  const ics = buildIcs({
    uid: "appt-1@endurance",
    start: dezDaManha,
    durationMin: 45,
    summary: "Corte",
    stamp: new Date(Date.UTC(2026, 11, 8, 12, 0, 0)),
    horaDeParede: true,
  });

  it("sai como 10:00 em Brasília, qualquer que seja o fuso do servidor", () => {
    expect(ics).toContain("DTSTART;TZID=America/Sao_Paulo:20261215T100000");
    expect(ics).toContain("DTEND;TZID=America/Sao_Paulo:20261215T104500");
    expect(ics).not.toMatch(/DTSTART:\d{8}T\d{6}Z/);
  });

  it("declara o fuso (-03:00, sem horário de verão) antes do evento", () => {
    expect(ics).toContain("BEGIN:VTIMEZONE");
    expect(ics).toContain("TZOFFSETTO:-0300");
    expect(ics.indexOf("END:VTIMEZONE")).toBeLessThan(
      ics.indexOf("BEGIN:VEVENT"),
    );
  });

  it("DTSTAMP continua em UTC, como manda a RFC 5545", () => {
    expect(ics).toContain("DTSTAMP:20261208T120000Z");
  });
});
