"use client";

import { useRouter } from "next/navigation";
import { NewOrder } from "../purchasing-client";
import type { ProductPick, SuggestedItem, SupplierRow } from "@/lib/endurance/purchasing";

/** Pedido direto na tela de Pedidos de compra (D65). */
export default function NovoPedidoDireto(props: {
  suppliers: SupplierRow[];
  products: ProductPick[];
  suggestion: SuggestedItem[];
  locations: { id: string; name: string }[];
  costCenters: { id: string; name: string }[];
}) {
  const router = useRouter();
  return <NewOrder {...props} onSaved={() => router.refresh()} />;
}
