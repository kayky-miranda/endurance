import { after } from "next/server";
import { prisma } from "@/lib/db";
import { comEscopo } from "@/lib/db-rls";
import {
  retomarPendentesDaEmpresa,
  situacaoFiscal,
} from "@/lib/endurance/fiscal-emission";
import { logger } from "@/lib/logger";
import { money } from "@/lib/endurance/money";
import { getPixConfigView } from "@/lib/endurance/pix-service";
import { getOpenSession } from "@/lib/endurance/cash";
import { hasPermission } from "@/lib/endurance/permissions";
import PdvClient from "../pdv-client";
import { type Product } from "../products-client";
import { loadModule, DeniedModule } from "../module-kit";

// PDV (frente de caixa) — tela cheia, sem o header padrão dos módulos.
export default async function PdvPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const { mod, session, denied } = await loadModule(slug, "pdv");
  if (denied) return <DeniedModule slug={slug} mod={mod} />;

  const [rows, pixConfig, fiscalSit, caixa] = session
    ? await Promise.all([
        prisma.product.findMany({
          where: { organizationId: session.org },
          orderBy: { createdAt: "desc" },
        }),
        getPixConfigView(session.org),
        situacaoFiscal(session.org),
        getOpenSession(session.org, session.sub),
      ])
    : [[], null, { automatica: false, pendencias: ["sessão"] }, null];

  // Notas que ficaram para trás (SEFAZ fora, navegador fechado no meio):
  // retomadas DEPOIS de a página ser entregue — abrir o caixa não espera.
  if (session) {
    const org = session.org;
    after(() =>
      comEscopo(org, () => retomarPendentesDaEmpresa(org, 5)).catch((e) =>
        logger.error("Retomada fiscal no PDV falhou", { org, err: String(e) }),
      ),
    );
  }
  const products: Product[] = rows.map((p) => ({
    id: p.id,
    name: p.name,
    barcode: p.barcode,
    category: p.category,
    price: money(p.price),
    stock: p.stock,
  }));

  return (
    <PdvClient
      products={products}
      slug={slug}
      pixHasDevice={pixConfig?.hasDevice ?? false}
      caixaAberto={Boolean(caixa)}
      fiscal={{
        automatica: fiscalSit.automatica,
        pronto: fiscalSit.pendencias.length === 0,
      }}
      canManageProducts={
        !!session &&
        hasPermission(session.role, session.permissions, "products.manage")
      }
    />
  );
}
