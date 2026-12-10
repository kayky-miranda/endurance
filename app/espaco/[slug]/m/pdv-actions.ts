"use server";

import { revalidatePath } from "next/cache";
import { withAiCredit } from "@/lib/endurance/ai-credits";
import { prisma, orgTx } from "@/lib/db";
import { getSession, requirePermission } from "@/lib/auth";
import { CustomerSchema, ProductSchema, firstError } from "@/lib/validation";
import {
  registrarVenda,
  type FinalizeInput,
  type FinalizeResult,
} from "@/lib/endurance/sale-service";
import { sugerirComOrigem, type Suggestion } from "@/lib/endurance/crosssell";
import { resolveUserLocation } from "@/lib/endurance/locations";
import { logActivity } from "@/lib/endurance/activity-log";
import { money } from "@/lib/endurance/money";
import { applyStockMovement } from "@/lib/endurance/stock-ledger";


/**
 * Fecha a venda do PDV. A regra mora em `registrarVenda` (sale-service.ts);
 * aqui fica a autorização e a revalidação das telas afetadas.
 */
export async function finalizeSaleAction(
  input: FinalizeInput,
): Promise<FinalizeResult> {
  const gate = await requirePermission("pdv.sell");
  if (!gate.ok) return gate;
  const s = gate.session;
  const res = await registrarVenda(
    { org: s.org, sub: s.sub, name: s.name },
    input,
  );
  if (res.ok) {
    for (const t of ["m/pdv", "m/produtos", "m/estoque", "m/caixa", "m/financeiro"])
      revalidatePath(`/espaco/${s.slug}/${t}`);
    revalidatePath(`/espaco/${s.slug}`);
  }
  return res;
}

export interface CustomerInput {
  name: string;
  phone?: string;
  email?: string;
  document?: string;
}

export type CustomerData = {
  id: string;
  name: string;
  phone: string;
  email: string;
  /** CPF/CNPJ — o PDV precisa dele para avisar que CNPJ não vai em NFC-e. */
  document: string;
};

export type CustomerResult =
  { ok: true; customer: CustomerData } | { ok: false; error: string };

/** Cadastra um cliente do espaço (usado no PDV durante a venda). */
export async function createCustomerAction(
  input: CustomerInput,
): Promise<CustomerResult> {
  const gate = await requirePermission("customers.manage");
  if (!gate.ok) return gate;
  const s = gate.session;

  const v = CustomerSchema.safeParse(input);
  if (!v.success) return { ok: false, error: firstError(v.error) };
  const { name, phone, email, document } = v.data;

  const c = await prisma.customer.create({
    data: { organizationId: s.org, name, phone, email, document },
  });
  revalidatePath(`/espaco/${s.slug}/m/pdv`);
  return {
    ok: true,
    customer: {
      id: c.id,
      name: c.name,
      phone: c.phone,
      email: c.email,
      document: c.document ?? "",
    },
  };
}

/** IA: sugestões de produtos complementares para a venda atual. */
export async function suggestCrossSellAction(
  cartProductIds: string[],
): Promise<{ ok: true; suggestions: Suggestion[] } | { ok: false }> {
  const s = await getSession();
  if (!s) return { ok: false };
  const ids = (cartProductIds ?? []).filter((x) => typeof x === "string");
  const out = await withAiCredit(s.org, "crosssell", async () => {
    const r = await sugerirComOrigem(s.org, ids);
    // Só cobra o que a IA entregou. A heurística por categoria é conta local:
    // antes, se a IA falhava e a heurística respondia, o crédito era cobrado.
    return {
      value: r.suggestions,
      delivered: r.source === "ai" && r.suggestions.length > 0,
      fallback: r.source !== "ai",
    };
  });
  // Sem crédito, o caixa segue funcionando sem sugestão — nunca trava a venda.
  const suggestions = out.ok ? out.value : [];
  return { ok: true, suggestions };
}

/** Produto no formato que o PDV consome no carrinho. */
export type QuickProduct = {
  id: string;
  name: string;
  barcode: string;
  category: string;
  price: number;
  stock: number;
};

/**
 * Cadastro RÁPIDO de produto durante a venda: o operador topou com um item
 * que não estava no catálogo e não pode largar o carrinho para cadastrá-lo.
 * Cria o produto (com estoque inicial no local do operador, pelo razão) e
 * devolve o item pronto para entrar no carrinho — sem recarregar a página.
 *
 * Exige a permissão de cadastro de produtos: quem só vende não cria item.
 */
export async function quickCreateProductAction(input: {
  name: string;
  price: number;
  stock: number;
  barcode?: string;
  category?: string;
}): Promise<
  { ok: true; product: QuickProduct } | { ok: false; error: string }
> {
  const gate = await requirePermission("products.manage");
  if (!gate.ok) return { ok: false, error: gate.error };
  const s = gate.session;

  const parsed = ProductSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: firstError(parsed.error) };
  const { name, barcode, category, price, stock: initial } = parsed.data;

  if (barcode) {
    const dup = await prisma.product.findFirst({
      where: { organizationId: s.org, barcode },
      select: { id: true },
    });
    if (dup)
      return {
        ok: false,
        error: "Já existe um produto com esse código de barras.",
      };
  }

  const locationId = await resolveUserLocation(s.org, s.sub);
  const created = await orgTx(s.org, async (tx) => {
    const p = await tx.product.create({
      data: { organizationId: s.org, name, barcode, category, price, stock: 0 },
    });
    if (initial > 0)
      await applyStockMovement(tx, {
        organizationId: s.org,
        productId: p.id,
        delta: initial,
        reason: "saldo_inicial",
        refType: "initial",
        actor: { id: s.sub, name: s.name },
        locationId,
      });
    return p;
  });

  await logActivity(
    s,
    "product.create",
    `Cadastrou o produto ${name} (rápido, no PDV)`,
    created.id,
  );
  revalidatePath(`/espaco/${s.slug}/m/produtos`);
  revalidatePath(`/espaco/${s.slug}/m/estoque`);
  return {
    ok: true,
    product: {
      id: created.id,
      name: created.name,
      barcode: created.barcode,
      category: created.category,
      price: money(created.price),
      stock: initial,
    },
  };
}
