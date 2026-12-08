/**
 * Corrige as três versões LEGADAS do catálogo no banco.
 *
 * ──────────────────────────────────────────────────────────────────────────
 * POR QUE ESTE SCRIPT EXISTE, E POR QUE ELE É A EXCEÇÃO
 * ──────────────────────────────────────────────────────────────────────────
 *
 * A regra do projeto é dura e certa: VERSÃO VIGENTE NÃO SE EDITA. Reajuste se
 * faz criando a versão seguinte, porque editar a vigente muda o preço de quem
 * já assinou — é exatamente o que o versionamento existe para impedir. O
 * painel não oferece esse botão, e o seed se recusa a tocar em versão que já
 * existe.
 *
 * O que aconteceu aqui não é reajuste, é ERRO DE TRANSCRIÇÃO. As três entradas
 * legadas se declaram "espelho do catálogo TypeScript" e foram semeadas com
 * números que o catálogo nunca disse:
 *
 *     Professional   assento  R$ 39,00  →  contrato diz R$ 45,00
 *     Business       assento  R$ 39,00  →  contrato diz R$ 35,00
 *                    perdeu `api.access`, que é bullet anunciado
 *     Enterprise     assento  nulo      →  contrato diz R$ 25,00
 *                    `contactSales` true, e o catálogo diz false
 *                    ganhou `api.access`, que no catálogo é do Business
 *
 * Ninguém foi cobrado errado: essas assinaturas ainda resolvem pelo catálogo
 * TypeScript, porque nenhuma está fixada em versão. Mas enquanto o banco
 * contradiz o contrato publicado, FIXAR é impossível — fixar gravaria o número
 * errado e repreciaria um contrato existente pelas costas do cliente.
 *
 * Então a correção não altera contrato nenhum: ela faz a versão dizer o que o
 * contrato sempre disse. Para que isso seja verdade e não promessa, o script
 * se RECUSA a escrever se a versão já tiver precificado qualquer coisa:
 *
 *   1. nenhuma Subscription aponta para ela (nada fixado);
 *   2. nenhuma Invoice aponta para ela (nada faturado);
 *   3. o valor novo vem de `PLAN_CATALOG`, não digitado aqui;
 *   4. só mexe em versão VIGENTE de plano `legacy`.
 *
 * Qualquer uma dessas falhando, aquele plano é PULADO e o script diz por quê.
 * Nesse caso a saída certa é a outra: criar a versão seguinte.
 *
 * Uso:
 *   npx tsx --conditions=react-server --env-file=.env.staging.local scripts/corrigir-espelho-legado.mts
 *   npx tsx --conditions=react-server --env-file=.env.staging.local scripts/corrigir-espelho-legado.mts --aplicar --ator=voce@dominio
 *
 * Sem `--aplicar` não escreve nada.
 */

import { PrismaClient } from "@prisma/client";
import { PLAN_CATALOG } from "../lib/endurance/billing.ts";
import { CATALOGO } from "./catalogo-comercial.data.mjs";

const prisma = new PrismaClient();

const aplicar = process.argv.includes("--aplicar");
const ator =
  process.argv.find((a) => a.startsWith("--ator="))?.slice("--ator=".length) ??
  "";

const LEGADOS = ["professional", "business", "enterprise"] as const;

const brl = (c: number | null) =>
  c == null ? "não vende avulso" : `R$ ${(c / 100).toFixed(2).replace(".", ",")}`;

/** Termos corretos, derivados do catálogo TypeScript — a fonte do contrato. */
function corretoPara(id: string) {
  const ts = PLAN_CATALOG.find((p) => p.id === id);
  if (!ts) throw new Error(`${id} não existe em PLAN_CATALOG`);
  const seed = (CATALOGO as { id: string; fiscalOverageCents: number }[]).find(
    (p) => p.id === id,
  );
  if (!seed) throw new Error(`${id} não existe no catálogo do seed`);
  return {
    mensalidadeCents: (ts.priceMonthly ?? 0) * 100,
    seats: ts.seats,
    extraSeatCents: ts.extraSeatPrice == null ? null : ts.extraSeatPrice * 100,
    aiCredits: ts.aiCredits,
    fiscalDocs: ts.fiscalDocs,
    fiscalOverageCents: seed.fiscalOverageCents,
    adds: ts.adds as string[],
    contactSales: ts.contactSales,
  };
}

type Divergencia = { campo: string; banco: string; correto: string };

async function main() {
  console.log(aplicar ? "═══ APLICANDO ═══" : "═══ SIMULAÇÃO (nada será escrito) ═══");
  console.log("");

  if (aplicar && !/^[^@\s]+@[^@\s]+$/.test(ator)) {
    console.error("ERRO: --aplicar exige --ator=<e-mail do operador>.");
    console.error("      A trilha de plataforma identifica quem mudou preço pelo e-mail.");
    process.exitCode = 1;
    return;
  }

  const planos = await prisma.plan.findMany({
    where: { id: { in: [...LEGADOS] } },
    include: {
      versions: { where: { effectiveTo: null }, orderBy: { version: "desc" } },
    },
  });

  const aCorrigir: {
    plano: (typeof planos)[number];
    versaoId: string;
    versao: number;
    correto: ReturnType<typeof corretoPara>;
    divs: Divergencia[];
    mudaContactSales: boolean;
  }[] = [];
  let pulados = 0;

  for (const id of LEGADOS) {
    const plano = planos.find((p) => p.id === id);
    if (!plano) {
      console.log(`  PULA  ${id} :: plano não existe no banco`);
      pulados++;
      continue;
    }
    if (plano.status !== "legacy") {
      console.log(`  PULA  ${id} :: status é "${plano.status}", não "legacy"`);
      pulados++;
      continue;
    }
    const v = plano.versions[0];
    if (!v) {
      console.log(`  PULA  ${id} :: nenhuma versão vigente`);
      pulados++;
      continue;
    }

    // ── As duas recusas que importam: a versão já precificou algo?
    const [assinaturas, faturas] = await Promise.all([
      prisma.subscription.count({ where: { planVersionId: v.id } }),
      prisma.invoice.count({ where: { planVersionId: v.id } }),
    ]);
    if (assinaturas > 0 || faturas > 0) {
      console.log(
        `  PULA  ${id} v${v.version} :: JÁ PRECIFICOU — ${assinaturas} assinatura(s), ` +
          `${faturas} fatura(s). Corrigir aqui mudaria contrato; crie a versão seguinte.`,
      );
      pulados++;
      continue;
    }

    const c = corretoPara(id);
    const divs: Divergencia[] = [];
    const cmp = (campo: string, banco: unknown, correto: unknown) => {
      if (JSON.stringify(banco) !== JSON.stringify(correto)) {
        divs.push({ campo, banco: String(banco), correto: String(correto) });
      }
    };
    cmp("mensalidadeCents", v.mensalidadeCents, c.mensalidadeCents);
    cmp("seats", v.seats, c.seats);
    cmp("extraSeatCents", v.extraSeatCents, c.extraSeatCents);
    cmp("aiCredits", v.aiCredits, c.aiCredits);
    cmp("fiscalDocs", v.fiscalDocs, c.fiscalDocs);
    cmp("fiscalOverageCents", v.fiscalOverageCents, c.fiscalOverageCents);
    cmp("adds", v.adds, c.adds);

    const mudaContactSales = plano.contactSales !== c.contactSales;

    if (divs.length === 0 && !mudaContactSales) {
      console.log(`  OK    ${id} v${v.version} :: já espelha o catálogo`);
      continue;
    }

    console.log(`  CORRIGE  ${id} v${v.version}`);
    for (const d of divs) {
      const fmt = /Cents$/.test(d.campo)
        ? (s: string) => `${s} (${brl(s === "null" ? null : Number(s))})`
        : (s: string) => s;
      console.log(`        ${d.campo}: ${fmt(d.banco)}  →  ${fmt(d.correto)}`);
    }
    if (mudaContactSales) {
      console.log(
        `        contactSales (no plano): ${plano.contactSales}  →  ${c.contactSales}`,
      );
    }
    aCorrigir.push({
      plano,
      versaoId: v.id,
      versao: v.version,
      correto: c,
      divs,
      mudaContactSales,
    });
  }

  console.log("");
  console.log(
    `${aCorrigir.length} a corrigir · ${pulados} pulado(s) · ` +
      `${LEGADOS.length - aCorrigir.length - pulados} já corretos`,
  );

  if (!aplicar || aCorrigir.length === 0) {
    if (aCorrigir.length > 0) {
      console.log("");
      console.log("Para escrever: --aplicar --ator=<seu e-mail>");
    }
    return;
  }

  // Tudo ou nada: metade do espelho corrigido é pior que nenhum, porque a
  // conferência passaria a comparar lados diferentes do mesmo contrato.
  await prisma.$transaction(async (tx) => {
    for (const item of aCorrigir) {
      await tx.planVersion.update({
        where: { id: item.versaoId },
        data: {
          mensalidadeCents: item.correto.mensalidadeCents,
          seats: item.correto.seats,
          extraSeatCents: item.correto.extraSeatCents,
          aiCredits: item.correto.aiCredits,
          fiscalDocs: item.correto.fiscalDocs,
          fiscalOverageCents: item.correto.fiscalOverageCents,
          adds: item.correto.adds,
          notes:
            `Espelho do catálogo TypeScript, corrigido em ${new Date()
              .toISOString()
              .slice(0, 10)}: ` +
            item.divs.map((d) => `${d.campo} ${d.banco}→${d.correto}`).join("; ") +
            ". Versão sem contrato e sem fatura no momento da correção.",
        },
      });
      if (item.mudaContactSales) {
        await tx.plan.update({
          where: { id: item.plano.id },
          data: { contactSales: item.correto.contactSales },
        });
      }
      await tx.platformAuditLog.create({
        data: {
          actorId: null,
          actorEmail: ator,
          actorName: "scripts/corrigir-espelho-legado.mts",
          action: "plan.version.fix",
          detail:
            `${item.plano.id} v${item.versao}: ` +
            item.divs.map((d) => `${d.campo} ${d.banco}→${d.correto}`).join("; ") +
            (item.mudaContactSales
              ? `; contactSales ${item.plano.contactSales}→${item.correto.contactSales}`
              : ""),
          targetId: item.versaoId,
        },
      });
    }
  });

  console.log("");
  console.log(`ESCRITO: ${aCorrigir.length} versão(ões) corrigida(s), registradas na trilha.`);
  console.log("Próximo passo: scripts/check-catalogo.mts, depois fixar-assinaturas-na-versao.mts");
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
