import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { prepararBancoDeTeste } from "../e2e/banco-alvo";

/**
 * A trava da suíte E2E. Ela cria e apaga organizações; o `.env` deste projeto
 * é PRODUÇÃO. O que não pode acontecer: a suíte rodar com o banco do `.env`.
 */
const PROD = 'DATABASE_URL="postgresql://u:p@ep-producao.neon.tech/db"\n';
const STG = 'DATABASE_URL="postgresql://u:p@ep-staging.neon.tech/db"\n';

let dir: string;
let salvo: string | undefined;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "e2e-alvo-"));
  salvo = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  if (salvo === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = salvo;
});

describe("prepararBancoDeTeste", () => {
  it("com .env.staging.local, aponta para o staging", () => {
    writeFileSync(path.join(dir, ".env"), PROD);
    writeFileSync(path.join(dir, ".env.staging.local"), STG);
    expect(prepararBancoDeTeste(dir)).toBe("ep-staging.neon.tech");
  });

  it("recusa quando o banco do processo é o do .env (produção)", () => {
    writeFileSync(path.join(dir, ".env"), PROD);
    process.env.DATABASE_URL = "postgresql://u:p@ep-producao.neon.tech/db";
    expect(() => prepararBancoDeTeste(dir)).toThrow(/PRODUÇÃO/);
  });

  it("o processo manda: DATABASE_URL explícita de teste não é sobrescrita", () => {
    writeFileSync(path.join(dir, ".env"), PROD);
    writeFileSync(path.join(dir, ".env.staging.local"), STG);
    process.env.DATABASE_URL = "postgresql://u:p@ep-outro-teste.neon.tech/db";
    expect(prepararBancoDeTeste(dir)).toBe("ep-outro-teste.neon.tech");
  });

  it("sem banco nenhum, recusa em vez de cair no .env", () => {
    expect(() => prepararBancoDeTeste(dir)).toThrow(/sem banco/);
  });
});
