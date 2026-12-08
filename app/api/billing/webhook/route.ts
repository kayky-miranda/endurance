import { prisma } from "@/lib/db";
import { comEscopo } from "@/lib/db-rls";
import { logger } from "@/lib/logger";
import { hit, clientIp } from "@/lib/rate-limit";
import { sendPaymentOverdueEmail } from "@/lib/email";
import { applyGatewayEvent } from "@/lib/endurance/billing-service";
import { aplicarEventoDeFatura } from "@/lib/endurance/invoice-charge";
import { invoiceIdFromReference } from "@/lib/endurance/invoice-charge-ref";
import {
  verifyAsaasWebhook,
  mapAsaasEvent,
} from "@/lib/endurance/billing-providers/asaas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Webhook do gateway de cobrança (Asaas). Mantém o status da assinatura
 * sincronizado com os eventos de pagamento. A org é resolvida pelo
 * `externalReference` (= organizationId) que enviamos ao criar a assinatura.
 */
export async function POST(request: Request) {
  const ip = await clientIp();
  if (!(await hit(`webhook:billing:${ip}`, 120, 60_000)).ok) {
    logger.warn("Webhook billing rate-limited", { ip });
    return Response.json({ ok: false, error: "rate_limited" }, { status: 429 });
  }

  const verify = verifyAsaasWebhook(request.headers.get("asaas-access-token"));
  if (!verify.ok) {
    logger.warn("Webhook billing — token inválido");
    return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  let body: {
    event?: string;
    payment?: { externalReference?: string };
    subscription?: { externalReference?: string };
  };
  try {
    body = await request.json();
  } catch {
    return Response.json({ ok: false, error: "bad_json" }, { status: 400 });
  }

  const event = String(body?.event ?? "");
  const ref = String(
    body?.payment?.externalReference ??
      body?.subscription?.externalReference ??
      "",
  );

  // Cobrança AVULSA de fatura (1.9): a referência é "invoice:<id>", não o
  // orgId. Tem de sair por aqui ANTES de qualquer coisa tocar a assinatura —
  // "active" renova o período, e pagar a participação do mês não pode girar o
  // ciclo do cliente.
  const invoiceId = invoiceIdFromReference(ref);
  if (invoiceId) {
    try {
      const r = await aplicarEventoDeFatura(invoiceId, event);
      logger.info("Webhook billing — evento de fatura", {
        event,
        ...r,
        verified: verify.verified,
      });
    } catch (e) {
      logger.exception("Webhook billing — falha no evento de fatura", e, {
        event,
        invoiceId,
      });
      // 500 faz o Asaas reentregar; a aplicação é idempotente.
      return Response.json({ ok: false }, { status: 500 });
    }
    return Response.json({ ok: true });
  }

  const orgId = ref;
  const status = mapAsaasEvent(event);

  if (status && orgId) {
    // Escopo do RLS pela empresa que o payload aponta. O orgId vem de fora,
    // mas o token do Asaas já foi conferido acima — e escopar por ele só
    // ESTREITA o que o webhook alcança: o banco passa a recusar qualquer
    // linha que não seja dessa empresa, inclusive se o payload mentisse.
    const resultado = await comEscopo(orgId, async () => {
      // Toda a decisão (promover pendingPlan, renovar ciclo, inadimplência)
      // vive no serviço — o webhook só valida, traduz o evento e delega.
      let result;
      try {
        result = await applyGatewayEvent(orgId, status);
      } catch (e) {
        // Falha aqui significa assinatura parada silenciosamente — precisa
        // chegar ao Sentry com contexto, e o 500 faz o Asaas reentregar.
        logger.exception("Webhook billing — falha ao aplicar evento", e, {
          event,
          orgId,
          status,
        });
        // Sai do callback devolvendo a resposta; o handler a repassa. Um `return`
        // solto aqui pararia só o callback e o webhook responderia 200 — o Asaas
        // não reentregaria, e a assinatura ficaria parada em silêncio.
        return Response.json({ ok: false }, { status: 500 });
      }
      logger.info("Webhook billing aplicado", {
        event,
        orgId,
        status,
        rows: result.rows,
        activatedPlan: result.activatedPlan,
        verified: verify.verified,
      });

      // Dunning: cobrança atrasada → avisa o dono por e-mail (best-effort;
      // falha de e-mail não pode falhar o webhook, senão o gateway reentrega).
      if (result.becamePastDue) {
        try {
          const [owner, org] = await Promise.all([
            prisma.user.findFirst({
              where: { organizationId: orgId, role: "OWNER" },
              select: { name: true, email: true },
            }),
            prisma.organization.findUnique({
              where: { id: orgId },
              select: { name: true },
            }),
          ]);
          if (owner)
            await sendPaymentOverdueEmail({
              to: owner.email,
              name: owner.name,
              orgName: org?.name ?? "seu espaço",
            });
        } catch (e) {
          logger.exception("Dunning — falha ao enviar e-mail de atraso", e);
        }
      }
      return null;
    });
    if (resultado) return resultado;
  } else {
    logger.info("Webhook billing sem ação", { event, hasOrg: Boolean(orgId) });
  }

  // O Asaas reentrega se não receber 200.
  return Response.json({ ok: true });
}
