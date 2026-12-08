import { describe, it, expect } from "vitest";
import {
  agoraNaAgenda,
  hojeNaAgenda,
  dataDeHojeNaAgenda,
  inicioDoDiaReal,
  inicioDoMesReal,
  toDateInput,
  dataHoraEmBrasilia,
} from "@/lib/endurance/scheduling";

/**
 * Relógio da agenda (T5). Tem de dar o MESMO resultado em qualquer fuso do
 * processo — a suíte roda em BRT na máquina e em UTC na Vercel/CI. Rode também
 * com `TZ=UTC npx vitest run tests/unit/relogio-da-agenda.test.ts`.
 */

// 08/12/2026 22:30 em Brasília = 09/12/2026 01:30 UTC.
const NOITE_EM_BRASILIA = new Date(Date.UTC(2026, 11, 9, 1, 30, 0));

describe("relógio da agenda", () => {
  it("às 22h30 de Brasília, 'hoje' ainda é dia 08 (em UTC já é 09)", () => {
    expect(dataDeHojeNaAgenda(NOITE_EM_BRASILIA)).toBe("2026-12-08");
  });

  it("'agora' sai como hora de parede 22:30, comparável com startsAt", () => {
    const a = agoraNaAgenda(NOITE_EM_BRASILIA);
    expect([a.getHours(), a.getMinutes()]).toEqual([22, 30]);
    // A consulta das 23:00 gravada pela agenda ainda está no futuro.
    const consultaDas23 = new Date(2026, 11, 8, 23, 0);
    expect(consultaDas23.getTime()).toBeGreaterThan(a.getTime());
  });

  it("meia-noite da agenda é o início do dia 08 na convenção de startsAt", () => {
    const h = hojeNaAgenda(NOITE_EM_BRASILIA);
    expect(toDateInput(h)).toBe("2026-12-08");
    expect([h.getHours(), h.getMinutes()]).toEqual([0, 0]);
  });

  it("para createdAt (instante real), o dia começa às 03:00 UTC", () => {
    expect(inicioDoDiaReal(NOITE_EM_BRASILIA).toISOString()).toBe(
      "2026-12-08T03:00:00.000Z",
    );
    expect(inicioDoMesReal(NOITE_EM_BRASILIA).toISOString()).toBe(
      "2026-12-01T03:00:00.000Z",
    );
  });

  it("de madrugada em UTC mas tarde em Brasília no último dia do mês", () => {
    // 31/12 21:00 Brasília = 01/01 00:00 UTC.
    const virada = new Date(Date.UTC(2027, 0, 1, 0, 0, 0));
    expect(dataDeHojeNaAgenda(virada)).toBe("2026-12-31");
    expect(inicioDoMesReal(virada).toISOString()).toBe(
      "2026-12-01T03:00:00.000Z",
    );
  });

  it("instante real formatado para exportação: venda às 14:00 sai 14:00, não 17:00", () => {
    const venda = new Date(Date.UTC(2026, 11, 8, 17, 0, 0)); // 14:00 em Brasília
    expect(dataHoraEmBrasilia(venda)).toEqual({ data: "2026-12-08", hora: "14:00" });
    // E perto da meia-noite, a data é a de Brasília.
    expect(dataHoraEmBrasilia(NOITE_EM_BRASILIA)).toEqual({ data: "2026-12-08", hora: "22:30" });
  });
});
