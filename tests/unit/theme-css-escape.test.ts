import { describe, it, expect } from "vitest";
import { themeToCss } from "@/lib/theme";

/**
 * O CSS do tema vai para um <style dangerouslySetInnerHTML> no layout de
 * todas as páginas do espaço. A validação na gravação já barra o que não é
 * hexadecimal, mas essa é uma defesa só — e fica longe daqui.
 */
const tema = (over: Record<string, string>) =>
  ({
    primary: "#0ea5e9",
    primaryDark: "#0369a1",
    primaryLight: "#38bdf8",
    primaryLighter: "#7dd3fc",
    primarySoft: "#bae6fd",
    primaryFaint: "#e0f2fe",
    chrome950: "#020617",
    chrome900: "#0f172a",
    chrome800: "#1e293b",
    chrome700: "#334155",
    chrome600: "#475569",
    buttonText: "#ffffff",
    ...over,
  }) as Parameters<typeof themeToCss>[0];

describe("themeToCss", () => {
  it("deixa passar cor hexadecimal normal", () => {
    expect(themeToCss(tema({}))).toContain("--color-brand-500:#0ea5e9;");
  });

  it("não deixa fechar a tag <style> pela cor", () => {
    const css = themeToCss(
      tema({ primary: "</style><script>alert(1)</script>" }),
    );
    expect(css).not.toContain("<script");
    expect(css).not.toContain("</style");
    expect(css).toContain("--color-brand-500:inherit;");
  });

  it("não deixa injetar regra extra nem expressão", () => {
    const css = themeToCss(tema({ chrome900: "#000;} body{display:none" }));
    expect(css).not.toContain("display:none");
  });

  it("aceita rgb() e nome de cor, que são válidos em CSS", () => {
    const css = themeToCss(
      tema({ primary: "rgb(14 165 233 / 80%)", buttonText: "white" }),
    );
    expect(css).toContain("--color-brand-500:rgb(14 165 233 / 80%);");
    expect(css).toContain("--color-button-text:white;");
  });
});
