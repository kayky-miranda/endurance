import "server-only";
import type { Prisma } from "@prisma/client";
import { orgTx, type Tx } from "@/lib/db";

/**
 * Reemissão sem perder a nota cancelada (ABR-02, D59).
 *
 * `FiscalDocument.saleId` é único: uma venda tem UM documento. Cancelar e
 * emitir de novo na mesma venda fazia `upsert` por cima da linha cancelada, e
 * a chave, o XML, o protocolo e a data do cancelamento sumiam — documentos que
 * a empresa precisa guardar por 5 anos, e que o fisco pode pedir.
 *
 * Agora toda gravação de documento passa por `gravarDocumentoFiscal`: dentro
 * de UMA transação, se a linha atual da venda está cancelada, ela é copiada
 * inteira para `FiscalDocumentArchive` antes de a nova emissão ocupar o lugar.
 * Se a cópia falhar, a nova não é gravada — nunca o contrário.
 *
 * Efeito colateral desejado na medição (D6): a nota cancelada e reemitida não
 * desconta o faturamento do ciclo, porque a venda continuou de pé. A medição
 * lê só `FiscalDocument`, e o cancelado passa a viver no arquivo.
 */

/** Copia a linha cancelada da venda para o arquivo. Devolve se arquivou. */
export async function arquivarCanceladoDaVenda(
  tx: Tx,
  saleId: string,
  novaChave: string,
): Promise<boolean> {
  const atual = await tx.fiscalDocument.findUnique({ where: { saleId } });
  if (!atual || atual.status !== "cancelada") return false;
  // A mesma chave voltando (reprocessamento idempotente) não é substituição.
  if (atual.chave === novaChave) return false;

  await tx.fiscalDocumentArchive.create({
    data: {
      organizationId: atual.organizationId,
      originalId: atual.id,
      saleId: atual.saleId,
      modelo: atual.modelo,
      serie: atual.serie,
      numero: atual.numero,
      chave: atual.chave,
      status: atual.status,
      ambiente: atual.ambiente,
      protocolo: atual.protocolo,
      qrCode: atual.qrCode,
      xml: atual.xml,
      valorTotal: atual.valorTotal,
      motivoCancel: atual.motivoCancel,
      provider: atual.provider,
      providerRef: atual.providerRef,
      danfeUrl: atual.danfeUrl,
      xmlUrlProvider: atual.xmlUrlProvider,
      dataEmissao: atual.dataEmissao,
      dataAutorizacao: atual.dataAutorizacao,
      dataCancel: atual.dataCancel,
      substituidoPorChave: novaChave,
    },
  });
  return true;
}

/**
 * Grava a emissão da venda (cria ou substitui a linha), arquivando antes a
 * nota cancelada que estiver lá.
 */
export async function gravarDocumentoFiscal(
  org: string,
  args: {
    where: { saleId: string };
    create: Prisma.FiscalDocumentUncheckedCreateInput;
    update: Prisma.FiscalDocumentUncheckedUpdateInput;
  },
) {
  return orgTx(org, async (tx) => {
    await arquivarCanceladoDaVenda(tx, args.where.saleId, args.create.chave);
    return tx.fiscalDocument.upsert(args);
  });
}
