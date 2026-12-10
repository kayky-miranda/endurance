"use server";

import { revalidatePath } from "next/cache";
import { requirePermission } from "@/lib/auth";
import { logActivity } from "@/lib/endurance/activity-log";
import { cancelarVenda, type CancelResult } from "@/lib/endurance/sale-service";

/**
 * Cancela uma venda concluída (D64). Permissão própria — `pdv.cancel` —
 * porque desfazer venda mexe em estoque, dinheiro e nota: o perfil "Caixa"
 * vende, mas não desfaz sozinho.
 */
export async function cancelarVendaAction(
  saleId: string,
  motivo: string,
): Promise<CancelResult> {
  const gate = await requirePermission("pdv.cancel");
  if (!gate.ok) return gate;
  const s = gate.session;
  const r = await cancelarVenda({ org: s.org, sub: s.sub, name: s.name }, saleId, motivo);
  if (r.ok && !r.jaCancelada) {
    await logActivity(
      s,
      "sale.cancel",
      `Cancelou a venda #${saleId.slice(-6).toUpperCase()} (motivo: ${motivo.trim().slice(0, 80)})`,
      saleId,
    );
    for (const t of ["m/caixa", "m/pdv", "m/estoque", "m/financeiro", "m/nfce", "m/relatorios"])
      revalidatePath(`/espaco/${s.slug}/${t}`);
    revalidatePath(`/espaco/${s.slug}`);
  }
  return r;
}
