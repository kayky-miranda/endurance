import "server-only";
import { prisma } from "@/lib/db";
import { A4, MiniPdf, larguraTexto, lerImagem, quebrar } from "@/lib/pdf/mini-pdf";
import { money } from "./money";
import { QUOTE_LABEL, situacaoOrcamento } from "./quote-rules";
import { vendorFooter } from "./white-label";

// PDF do orçamento: marca, emissor, cliente, itens, descontos, condições.
// Usado pela tela (com sessão) e pelo link público (por token) — quem chama
// decide o acesso; aqui a empresa já vem definida.

const brl = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const dia = (d: Date) => d.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
const fmtDoc = (s: string) => {
  const d = s.replace(/\D/g, "");
  if (d.length === 14) return d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5");
  if (d.length === 11) return d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, "$1.$2.$3-$4");
  return s;
};

const M = 40; // margem
const DIR = A4.w - M;
const FIM = A4.h - 60; // abaixo disso só o rodapé

export async function gerarPdfOrcamento(
  org: string,
  quoteId: string,
): Promise<{ pdf: Buffer; nome: string } | null> {
  const q = await prisma.salesQuote.findFirst({
    where: { id: quoteId, organizationId: org },
    include: { items: { orderBy: { position: "asc" } } },
  });
  if (!q) return null;
  const [emp, fiscal, tema, rodape] = await Promise.all([
    prisma.organization.findUnique({ where: { id: org }, select: { name: true, city: true, state: true } }),
    prisma.fiscalConfig.findUnique({ where: { organizationId: org } }),
    prisma.themeSettings.findUnique({ where: { organizationId: org }, select: { logoDataUrl: true, primaryColor: true } }),
    vendorFooter(org, "Gerado por ENDURANCE"),
  ]);
  const marca = /^#[0-9a-f]{6}$/i.test(tema?.primaryColor ?? "") ? tema!.primaryColor! : "#0891b2";
  const situacao = situacaoOrcamento(q.status, q.validUntil);
  const d = new MiniPdf(`Orçamento ${q.number}`);

  // ---- Cabeçalho: marca e emissor à esquerda, número e datas à direita ----
  d.ret(0, 0, A4.w, 6, marca);
  let x = M;
  const logo = lerImagem(tema?.logoDataUrl);
  if (logo) x += d.imagem(logo, M, 28, 110, 52) + 14;
  const nome = fiscal?.nomeFantasia || fiscal?.razaoSocial || emp?.name || "";
  const largEmp = DIR - 150 - x;
  let y = 40;
  for (const l of quebrar(nome, largEmp, 14, true).slice(0, 2)) {
    d.texto(l, x, y, { size: 14, bold: true });
    y += 16;
  }
  const endereco = [
    [fiscal?.logradouro, fiscal?.numeroEnd].filter(Boolean).join(", "),
    fiscal?.bairro,
    [fiscal?.municipio || emp?.city, (fiscal?.municipio ? fiscal.uf : emp?.state) || ""].filter(Boolean).join("/"),
    fiscal?.cep ? `CEP ${fiscal.cep}` : "",
  ].filter(Boolean).join(" · ");
  const linhasEmp = [
    fiscal?.razaoSocial && fiscal.razaoSocial !== nome ? fiscal.razaoSocial : "",
    [fiscal?.cnpj ? `CNPJ ${fmtDoc(fiscal.cnpj)}` : "", fiscal?.ie ? `IE ${fiscal.ie}` : ""].filter(Boolean).join(" · "),
    endereco,
    [fiscal?.telefone, fiscal?.email, fiscal?.site].filter(Boolean).join(" · "),
  ].filter(Boolean);
  for (const l of linhasEmp.flatMap((t) => quebrar(t, largEmp, 8)).slice(0, 6)) {
    d.texto(l, x, y, { size: 8, cor: "#64748b" });
    y += 11;
  }
  d.texto("ORÇAMENTO", DIR, 38, { size: 9, bold: true, cor: marca, alinhar: "dir" });
  d.texto(q.number, DIR, 56, { size: 16, bold: true, alinhar: "dir" });
  d.texto(`Emissão: ${dia(q.issuedAt)}`, DIR, 72, { size: 8, cor: "#64748b", alinhar: "dir" });
  d.texto(`Válido até: ${dia(q.validUntil)}`, DIR, 84, { size: 8, bold: true, alinhar: "dir" });
  if (["rascunho", "expirado", "recusado", "cancelado"].includes(situacao))
    d.texto(QUOTE_LABEL[situacao].toUpperCase(), DIR, 98, { size: 9, bold: true, cor: "#dc2626", alinhar: "dir" });
  y = Math.max(y, 104) + 6;
  d.linha(M, y, DIR);

  // ---- Cliente ----
  y += 18;
  d.texto("CLIENTE", M, y, { size: 7.5, bold: true, cor: "#94a3b8" });
  if (q.sellerName) d.texto("RESPONSÁVEL", DIR - 150, y, { size: 7.5, bold: true, cor: "#94a3b8" });
  y += 13;
  if (q.sellerName) d.texto(quebrar(q.sellerName, 150, 9)[0], DIR - 150, y);
  for (const l of quebrar(q.customerName, DIR - M - 170, 11, true).slice(0, 2)) {
    d.texto(l, M, y, { size: 11, bold: true });
    y += 13;
  }
  const docN = q.customerDoc.replace(/\D/g, "").length;
  const contato = [
    q.customerDoc ? `${docN === 14 ? "CNPJ" : docN === 11 ? "CPF" : "Documento"} ${fmtDoc(q.customerDoc)}` : "",
    q.customerPhone,
    q.customerEmail,
  ].filter(Boolean).join(" · ");
  for (const l of contato ? quebrar(contato, DIR - M - 170, 8.5) : []) {
    d.texto(l, M, y, { size: 8.5, cor: "#64748b" });
    y += 11;
  }

  // ---- Itens ----
  const C = { cod: M + 6, desc: M + 78, qtd: 338, unit: 412, desconto: 478, total: DIR - 6 };
  const cabecalho = () => {
    d.ret(M, y, DIR - M, 18, marca);
    const t = { size: 8, bold: true, cor: "#ffffff" } as const;
    d.texto("Código", C.cod, y + 12, t);
    d.texto("Descrição", C.desc, y + 12, t);
    for (const [s, px] of [["Qtd.", C.qtd], ["Unitário", C.unit], ["Desconto", C.desconto], ["Total", C.total]] as const)
      d.texto(s, px, y + 12, { ...t, alinhar: "dir" });
    y += 18;
  };
  const quebraPagina = (altura: number, comTabela = false) => {
    if (y + altura <= FIM) return;
    d.novaPagina();
    d.ret(0, 0, A4.w, 6, marca);
    d.texto(`${nome} · Orçamento ${q.number}`.slice(0, 110), M, 30, { size: 8, cor: "#64748b" });
    y = 42;
    if (comTabela) cabecalho();
  };
  y += 10;
  cabecalho();
  for (const i of q.items) {
    const desc = quebrar(i.name, C.qtd - 50 - C.desc, 8.5);
    const cod = quebrar(i.code || "—", C.desc - C.cod - 6, 8).slice(0, 2);
    const alt = Math.max(desc.length, cod.length) * 11 + 8;
    quebraPagina(alt, true);
    const base = y + 13;
    cod.forEach((l, k) => d.texto(l, C.cod, base + k * 11, { size: 8, cor: "#64748b" }));
    desc.forEach((l, k) => d.texto(l, C.desc, base + k * 11, { size: 8.5 }));
    const n = { size: 8.5, alinhar: "dir" } as const;
    d.texto(`${i.quantity.toLocaleString("pt-BR")} ${i.unit}`, C.qtd, base, n);
    d.texto(brl(money(i.unitPrice)), C.unit, base, n);
    d.texto(money(i.discount) > 0 ? `- ${brl(money(i.discount))}` : "—", C.desconto, base, n);
    d.texto(brl(money(i.total)), C.total, base, { ...n, bold: true });
    y += alt;
    d.linha(M, y, DIR);
  }

  // ---- Totais ----
  const tot: [string, string][] = [["Subtotal", brl(money(q.subtotal))]];
  if (money(q.itemsDiscount) > 0) tot.push(["Desconto nos itens", `- ${brl(money(q.itemsDiscount))}`]);
  if (money(q.discount) > 0)
    tot.push([
      q.discountType === "percentual" ? `Desconto geral (${Number(q.discountInput).toLocaleString("pt-BR")}%)` : "Desconto geral",
      `- ${brl(money(q.discount))}`,
    ]);
  quebraPagina(tot.length * 14 + 46);
  y += 16;
  for (const [a, b] of tot) {
    d.texto(a, DIR - 130, y, { size: 9, cor: "#64748b", alinhar: "dir" });
    d.texto(b, C.total, y, { size: 9, alinhar: "dir" });
    y += 14;
  }
  d.ret(DIR - 230, y - 6, 230, 24, "#f1f5f9");
  d.texto("TOTAL", DIR - 130, y + 10, { size: 10, bold: true, alinhar: "dir" });
  d.texto(brl(money(q.total)), C.total, y + 10, { size: 12, bold: true, cor: marca, alinhar: "dir" });
  y += 30;
  if (money(q.taxesIncluded) > 0) {
    d.texto(`Tributos aproximados já incluídos no preço: ${brl(money(q.taxesIncluded))}`, C.total, y, { size: 7.5, cor: "#64748b", alinhar: "dir" });
    y += 12;
  }

  // ---- Condições ----
  const blocos = [
    ["Condições de pagamento", q.paymentTerm],
    ["Prazo de entrega", q.deliveryTerm],
    ["Validade", `Proposta válida até ${dia(q.validUntil)}.`],
    ["Observações", q.note],
  ].filter((b) => b[1]);
  y += 10;
  for (const [t, v] of blocos) {
    const ls = quebrar(v, DIR - M, 9);
    quebraPagina(26 + Math.min(ls.length, 4) * 12);
    d.texto(t.toUpperCase(), M, y, { size: 7.5, bold: true, cor: "#94a3b8" });
    y += 13;
    for (const l of ls) {
      quebraPagina(12);
      d.texto(l, M, y, { size: 9 });
      y += 12;
    }
    y += 8;
  }

  // ---- Rodapé em todas as páginas ----
  for (let p = 0; p < d.totalPaginas; p++) {
    const t = `Página ${p + 1} de ${d.totalPaginas}`;
    d.texto(t, DIR, A4.h - 28, { size: 7.5, cor: "#94a3b8", alinhar: "dir", pagina: p });
    if (rodape && larguraTexto(rodape, 7.5) < 300) d.texto(rodape, M, A4.h - 28, { size: 7.5, cor: "#94a3b8", pagina: p });
  }
  return { pdf: d.gerar(), nome: `${q.number}.pdf` };
}
