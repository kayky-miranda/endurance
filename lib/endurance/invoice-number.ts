import "server-only";

/**
 * O número humano da fatura — AAAA-NNNN, sequencial por ano e por empresa.
 *
 * Existe como módulo próprio porque havia DUAS implementações escrevendo na
 * mesma sequência: o fechamento de ciclo derivava do maior número emitido, e
 * `billing-service` usava `count() + 1`. Duas regras para o mesmo campo é
 * como as duas acabam discordando — e aqui discordar significa número
 * duplicado ou emissão que não completa.
 *
 * ── Por que não `count() + 1`
 *
 * O contador só acerta enquanto a sequência não tem buracos. Basta uma fatura
 * apagada, ou uma emitida com número vindo da outra regra, para `count()`
 * ficar permanentemente abaixo do último número usado — e aí TODA tentativa
 * pede um número já tomado. O índice único recusa, o código repete, conta a
 * mesma coisa, pede o mesmo número de novo: cinco tentativas, cinco recusas,
 * exceção. A emissão para de funcionar para aquela empresa, e não volta
 * sozinha.
 *
 * Derivar do MAIOR número emitido converge: a próxima tentativa pede o
 * seguinte, não o mesmo.
 *
 * ── Quem garante a unicidade
 *
 * O índice único `(organizationId, number)`. Duas emissões simultâneas leem o
 * mesmo máximo e pedem o mesmo número; o banco aceita uma e recusa a outra.
 * Esta função só precisa garantir que a repetição AVANCE — por isso o
 * `offset`.
 */

import { prisma } from "@/lib/db";

/**
 * Próximo número livre, ou o seguinte a ele quando `offset` > 0.
 *
 * `offset` é o número da tentativa: quem repete depois de uma colisão passa
 * 1, depois 2, e assim por diante. Sem ele a repetição pede o mesmo número e
 * nunca converge.
 *
 * O ano é UTC, igual à chave de ciclo. Numa virada de ano isso pode numerar
 * como `2027-0001` uma fatura emitida às 21h de 31/12 no horário de Brasília
 * — o preço de ter um só fuso em todo o sistema de cobrança, e preferível a
 * duas funções discordando sobre em que ano estamos.
 */
export async function proximoNumeroDeFatura(
  org: string,
  em: Date = new Date(),
  offset = 0,
): Promise<string> {
  const ano = em.getUTCFullYear();

  // Ordenação lexicográfica serve porque o sufixo tem 4 dígitos com zeros à
  // esquerda. Passando de 9999 numa mesma empresa e ano, "10000" ordenaria
  // antes de "9999" e a sequência recomeçaria — o índice único recusaria e a
  // emissão travaria, de forma visível. Fica registrado em vez de corrigido
  // porque 10 mil faturas de assinatura numa empresa num ano não é o problema
  // deste produto; se um dia for, o conserto é o sufixo com mais dígitos.
  const ultima = await prisma.invoice.findFirst({
    where: { organizationId: org, number: { startsWith: `${ano}-` } },
    orderBy: { number: "desc" },
    select: { number: true },
  });

  const atual = ultima ? Number(ultima.number.slice(5)) : 0;
  const proximo = (Number.isFinite(atual) ? atual : 0) + 1 + offset;
  return `${ano}-${String(proximo).padStart(4, "0")}`;
}
