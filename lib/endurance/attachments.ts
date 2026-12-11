import "server-only";
import { randomBytes } from "node:crypto";
import { prisma } from "@/lib/db";
import { deletePrivado, getPrivado, putPrivado } from "@/lib/storage";

// ---------------------------------------------------------------------------
// Anexos de compras (D65): "observações e anexos" da solicitação e
// "observações e evidências" do recebimento. Arquivo no storage PRIVADO;
// leitura só pela rota que confere a empresa.
// ---------------------------------------------------------------------------

export type Entidade = "requisicao" | "documento_entrada";
export const ENTIDADES: Entidade[] = ["requisicao", "documento_entrada"];

export const TAMANHO_MAXIMO = 10 * 1024 * 1024; // 10 MB
const TIPOS = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "application/xml",
  "text/xml",
  "text/plain",
  "text/csv",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
]);

/** Nome seguro para a chave (o nome original fica na linha, para exibir). */
const seguro = (n: string) =>
  n.normalize("NFD").replace(/[^\w.-]+/g, "_").replace(/_+/g, "_").slice(-80) || "arquivo";

/** A entidade existe e é da empresa? (anexo nunca vira porta para outra empresa) */
async function entidadeDaEmpresa(org: string, entidade: Entidade, id: string): Promise<boolean> {
  if (entidade === "requisicao")
    return Boolean(await prisma.purchaseRequisition.findFirst({ where: { id, organizationId: org }, select: { id: true } }));
  return Boolean(await prisma.importedInvoice.findFirst({ where: { id, organizationId: org }, select: { id: true } }));
}

export async function anexar(
  org: string,
  input: { entidade: string; entidadeId: string; nome: string; mime: string; dados: Buffer },
  autor: string,
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const entidade = input.entidade as Entidade;
  if (!ENTIDADES.includes(entidade)) return { ok: false, error: "Tipo de documento inválido." };
  if (!input.dados.length) return { ok: false, error: "Arquivo vazio." };
  if (input.dados.length > TAMANHO_MAXIMO) return { ok: false, error: "Arquivo acima de 10 MB." };
  const mime = (input.mime || "").toLowerCase();
  if (!TIPOS.has(mime)) return { ok: false, error: "Tipo de arquivo não aceito (use PDF, imagem, XML ou planilha)." };
  if (!(await entidadeDaEmpresa(org, entidade, input.entidadeId)))
    return { ok: false, error: "Documento não encontrado." };
  const quantos = await prisma.attachment.count({ where: { organizationId: org, entidade, entidadeId: input.entidadeId } });
  if (quantos >= 20) return { ok: false, error: "Limite de 20 anexos por documento." };

  const key = `anexos/${org}/${entidade}/${input.entidadeId}/${randomBytes(8).toString("hex")}-${seguro(input.nome)}`;
  await putPrivado(key, input.dados, mime);
  const a = await prisma.attachment.create({
    data: {
      organizationId: org,
      entidade,
      entidadeId: input.entidadeId,
      nome: (input.nome || "arquivo").slice(0, 160),
      mime,
      tamanho: input.dados.length,
      key,
      autor: autor.slice(0, 120),
    },
  });
  return { ok: true, id: a.id };
}

export async function listarAnexos(org: string, entidade: Entidade, entidadeId: string) {
  const rows = await prisma.attachment.findMany({
    where: { organizationId: org, entidade, entidadeId },
    orderBy: { createdAt: "asc" },
    select: { id: true, nome: true, mime: true, tamanho: true, autor: true, createdAt: true },
  });
  return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
}

export async function lerAnexo(org: string, id: string) {
  const a = await prisma.attachment.findUnique({ where: { id } });
  if (!a || a.organizationId !== org) return null;
  const dados = await getPrivado(a.key);
  if (!dados) return null;
  return { nome: a.nome, mime: a.mime, dados };
}

export async function removerAnexo(org: string, id: string): Promise<{ ok: boolean; error?: string }> {
  const a = await prisma.attachment.findUnique({ where: { id } });
  if (!a || a.organizationId !== org) return { ok: false, error: "Anexo não encontrado." };
  await prisma.attachment.delete({ where: { id } });
  await deletePrivado(a.key);
  return { ok: true };
}
