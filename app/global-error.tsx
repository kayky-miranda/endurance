"use client";

import { useEffect } from "react";
import { AlertTriangle, RotateCw } from "lucide-react";
import { reportarErro } from "@/lib/report-error";

/**
 * Último boundary: erro que quebrou o próprio layout raiz.
 *
 * `app/error.tsx` roda DENTRO do layout. Quando o que falha é o layout — ou o
 * provider, ou a fonte, ou qualquer coisa acima dele — o React não tem onde
 * pendurar aquele boundary, e sem este arquivo o cliente recebe a tela de erro
 * crua do Next, sem marca e sem caminho de volta.
 *
 * Por isso ele traz `<html>` e `<body>` próprios: não há layout para herdar.
 * E por isso o estilo é inline — se o que quebrou foi o CSS, classes do
 * Tailwind não ajudariam.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    reportarErro("error-boundary:global", error);
  }, [error]);

  return (
    <html lang="pt-BR">
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "grid",
          placeItems: "center",
          background: "#0b0f17",
          color: "#e2e8f0",
          fontFamily:
            "system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
          padding: "1.5rem",
          textAlign: "center",
        }}
      >
        <div style={{ maxWidth: "28rem" }}>
          <div
            style={{
              margin: "0 auto",
              display: "grid",
              placeItems: "center",
              height: "3.5rem",
              width: "3.5rem",
              borderRadius: "1rem",
              background: "rgba(239,68,68,0.1)",
            }}
          >
            <AlertTriangle style={{ height: "1.75rem", width: "1.75rem", color: "#f87171" }} />
          </div>
          <h1 style={{ marginTop: "1.25rem", fontSize: "1.25rem", fontWeight: 600 }}>
            Algo deu errado
          </h1>
          <p style={{ marginTop: "0.5rem", fontSize: "0.875rem", color: "#94a3b8" }}>
            Encontramos um erro inesperado ao carregar a página. Tente
            novamente — se persistir, fale com o suporte.
            {error.digest && (
              <span
                style={{
                  marginTop: "0.25rem",
                  display: "block",
                  fontSize: "0.75rem",
                  color: "#475569",
                }}
              >
                Código: {error.digest}
              </span>
            )}
          </p>
          <div
            style={{
              marginTop: "1.5rem",
              display: "flex",
              justifyContent: "center",
              gap: "0.75rem",
            }}
          >
            <button
              onClick={reset}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "0.5rem",
                borderRadius: "0.75rem",
                border: "none",
                background: "#4f46e5",
                padding: "0.625rem 1rem",
                fontSize: "0.875rem",
                fontWeight: 500,
                color: "#fff",
                cursor: "pointer",
              }}
            >
              <RotateCw style={{ height: "1rem", width: "1rem" }} />
              Tentar novamente
            </button>
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages --
                aqui o <a> é a escolha certa, não um descuido. Este boundary só
                aparece quando o LAYOUT RAIZ quebrou, e <Link> depende do router
                que vive dentro dessa árvore. Uma navegação do cliente tentaria
                remontar justamente o que acabou de falhar; o <a> força recarga
                completa, que é a única coisa capaz de sair do estado ruim. */}
            <a
              href="/"
              style={{
                display: "inline-flex",
                alignItems: "center",
                borderRadius: "0.75rem",
                border: "1px solid #334155",
                padding: "0.625rem 1rem",
                fontSize: "0.875rem",
                fontWeight: 500,
                color: "#cbd5e1",
                textDecoration: "none",
              }}
            >
              Voltar ao início
            </a>
          </div>
        </div>
      </body>
    </html>
  );
}
