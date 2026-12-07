"use client";

import { AlertTriangle, CheckCircle2, XCircle } from "lucide-react";
import type { EstadoDaAction } from "./actions";

/**
 * Retorno de uma action na tela.
 *
 * Avisos aparecem JUNTO do sucesso, não em vez dele: "versão criada" e "0
 * usuários inclusos significa ILIMITADO" são as duas coisas verdadeiras, e
 * engolir a segunda é como o painel passaria a permitir configurar um plano
 * ilimitado por engano.
 */
export default function Estado({ estado }: { estado: EstadoDaAction }) {
  if (!estado.erro && !estado.ok) return null;
  return (
    <div className="space-y-2">
      {estado.erro && (
        <p className="flex items-start gap-2 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800">
          <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
          {estado.erro}
        </p>
      )}
      {estado.ok && (
        <p className="flex items-start gap-2 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          {estado.ok}
        </p>
      )}
      {estado.avisos?.map((a) => (
        <p
          key={a}
          className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          {a}
        </p>
      ))}
    </div>
  );
}
