import type { Config } from "tailwindcss";
import typography from "@tailwindcss/typography";

/**
 * Cor vinda de variável CSS (white-label). Só com a string "var(--x)", o
 * Tailwind não sabe aplicar transparência e `bg-brand-500/10` não gerava regra
 * nenhuma. Sem transparência, continua sendo a variável pura.
 */
const corVar = (nome: string) =>
  (({ opacityValue }: { opacityValue?: string | number }) =>
    opacityValue === undefined || String(opacityValue).startsWith("var(")
      ? `var(${nome})`
      : `color-mix(in srgb, var(${nome}) calc(${opacityValue} * 100%), transparent)`) as unknown as string;

const config: Config = {
  // Tema por classe `.dark` num ancestral — o app (shell) controla o tema
  // localmente, sem afetar a landing (que é sempre escura).
  darkMode: "class",
  content: [
    "./app/**/*.{ts,tsx}",
    "./components/**/*.{ts,tsx}",
    "./lib/**/*.{ts,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        // White-label: a paleta `brand` agora vem de CSS variables. Cada org
        // pode sobrescrever via <style> injetado pelo shell. Defaults em
        // globals.css.
        brand: {
          50: corVar("--color-brand-50"),
          200: corVar("--color-brand-200"),
          300: corVar("--color-brand-300"),
          400: corVar("--color-brand-400"),
          500: corVar("--color-brand-500"),
          600: corVar("--color-brand-600"),
        },
        // Sidebar/header — também via vars pra permitir custom de chrome.
        ink: {
          950: corVar("--color-ink-950"),
          900: corVar("--color-ink-900"),
          800: corVar("--color-ink-800"),
          700: corVar("--color-ink-700"),
          600: corVar("--color-ink-600"),
        },
        // farol (âmbar quente) — usado com parcimônia, sem white-label.
        beacon: {
          300: "#fcd34d",
          400: "#fbbf24",
          500: "#f59e0b",
        },
      },
      fontFamily: {
        sans: [
          "ui-sans-serif",
          "system-ui",
          "Segoe UI",
          "Roboto",
          "Helvetica Neue",
          "Arial",
          "sans-serif",
        ],
      },
    },
  },
  plugins: [typography],
};

export default config;
