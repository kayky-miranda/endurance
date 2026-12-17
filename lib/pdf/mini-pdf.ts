import { inflateSync, deflateSync } from "node:zlib";

/**
 * Gerador de PDF mínimo, sem dependência externa: texto (Helvetica, acentos do
 * português), linhas, retângulos e uma imagem JPEG/PNG. Cobre documento
 * comercial; não é um motor de layout. Coordenadas em pontos, a partir do canto
 * SUPERIOR esquerdo (o PDF conta de baixo; a conversão fica aqui dentro).
 */

export const A4 = { w: 595.28, h: 841.89 };

// Larguras oficiais (AFM) da Helvetica para 0x20–0x7E, em milésimos.
const REG = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556,
  556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556,
  556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];
const NEG = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556,
  556, 556, 333, 333, 584, 584, 584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611,
  611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];
// Fora do Latin-1, mas dentro do WinAnsi (o que aparece em texto comercial).
const WIN: Record<string, number> = { "€": 0x80, "…": 0x85, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "•": 0x95, "–": 0x96, "—": 0x97, "™": 0x99 };

function winAnsi(s: string): number[] {
  const out: number[] = [];
  for (const ch of s.normalize("NFC").replace(/[\t\r\n]+/g, " ")) {
    const c = ch.codePointAt(0)!;
    if ((c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff)) out.push(c);
    else if (WIN[ch]) out.push(WIN[ch]);
    else if (c === 0x202f || c === 0x2009) out.push(0x20); // espaço fino do Intl
    else out.push(0x3f); // "?": sem glifo na fonte padrão
  }
  return out;
}

export function larguraTexto(s: string, size: number, bold = false): number {
  const t = bold ? NEG : REG;
  let w = 0;
  for (const c of winAnsi(s)) {
    if (c >= 0x20 && c <= 0x7e) w += t[c - 0x20];
    else {
      // Letra acentuada tem a largura da letra base.
      const base = String.fromCharCode(c).normalize("NFD").charCodeAt(0);
      w += c === 0xa0 ? 278 : c === 0x97 ? 1000 : base >= 0x20 && base <= 0x7e ? t[base - 0x20] : 556;
    }
  }
  return (w * size) / 1000;
}

/** Quebra em linhas; palavra maior que a linha é cortada. Respeita "\n". */
export function quebrar(s: string, largura: number, size: number, bold = false): string[] {
  const out: string[] = [];
  for (const par of s.split(/\r?\n/)) {
    let linha = "";
    for (let palavra of par.split(/\s+/).filter(Boolean)) {
      const tenta = linha ? `${linha} ${palavra}` : palavra;
      if (larguraTexto(tenta, size, bold) <= largura) {
        linha = tenta;
        continue;
      }
      if (linha) out.push(linha);
      while (larguraTexto(palavra, size, bold) > largura && palavra.length > 1) {
        let k = palavra.length - 1;
        while (k > 1 && larguraTexto(palavra.slice(0, k), size, bold) > largura) k--;
        out.push(palavra.slice(0, k));
        palavra = palavra.slice(k);
      }
      linha = palavra;
    }
    out.push(linha);
  }
  return out;
}

interface Imagem {
  w: number;
  h: number;
  dados: Buffer;
  filtro: "DCTDecode" | "FlateDecode";
  cor: "DeviceRGB" | "DeviceGray" | "DeviceCMYK";
}

/** Tamanho máximo aceito: imagem malformada não pode estourar a memória. */
const MAX_PIXELS = 4_000_000;

function lerJpeg(b: Buffer): Imagem | null {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1];
    const n = b.readUInt16BE(i + 2);
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      const h = b.readUInt16BE(i + 5);
      const w = b.readUInt16BE(i + 7);
      const comp = b[i + 9];
      if (b[i + 4] !== 8 || !w || !h || (comp !== 1 && comp !== 3)) return null;
      return { w, h, dados: b, filtro: "DCTDecode", cor: comp === 1 ? "DeviceGray" : "DeviceRGB" };
    }
    i += 2 + n;
  }
  return null;
}

/** PNG de 8 bits sem entrelaçamento → RGB sobre fundo branco. */
function lerPng(b: Buffer): Imagem | null {
  const w = b.readUInt32BE(16);
  const h = b.readUInt32BE(20);
  const tipo = b[25];
  const canais = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[tipo];
  if (b[24] !== 8 || b[28] !== 0 || !canais || !w || !h || w * h > MAX_PIXELS) return null;
  const idat: Buffer[] = [];
  let paleta: Buffer | null = null;
  let alfa: Buffer | null = null;
  for (let i = 8; i + 8 <= b.length; ) {
    const n = b.readUInt32BE(i);
    const t = b.toString("latin1", i + 4, i + 8);
    const d = b.subarray(i + 8, i + 8 + n);
    if (t === "IDAT") idat.push(d);
    else if (t === "PLTE") paleta = d;
    else if (t === "tRNS") alfa = d;
    else if (t === "IEND") break;
    i += 12 + n;
  }
  const passo = w * canais;
  const bruto = inflateSync(Buffer.concat(idat), { maxOutputLength: (passo + 1) * h + 1024 });
  if (bruto.length < (passo + 1) * h || (tipo === 3 && !paleta)) return null;
  const px = Buffer.alloc(passo * h);
  for (let y = 0; y < h; y++) {
    const f = bruto[y * (passo + 1)];
    for (let x = 0; x < passo; x++) {
      const v = bruto[y * (passo + 1) + 1 + x];
      const a = x >= canais ? px[y * passo + x - canais] : 0;
      const c = y ? px[(y - 1) * passo + x] : 0;
      const e = y && x >= canais ? px[(y - 1) * passo + x - canais] : 0;
      let p = 0;
      if (f === 1) p = a;
      else if (f === 2) p = c;
      else if (f === 3) p = (a + c) >> 1;
      else if (f === 4) {
        const q = a + c - e;
        const [pa, pb, pc] = [Math.abs(q - a), Math.abs(q - c), Math.abs(q - e)];
        p = pa <= pb && pa <= pc ? a : pb <= pc ? c : e;
      }
      px[y * passo + x] = (v + p) & 255;
    }
  }
  const rgb = Buffer.alloc(w * h * 3);
  for (let k = 0; k < w * h; k++) {
    const o = k * canais;
    let c: number[];
    let al = 255;
    if (tipo === 3) {
      const idx = px[o];
      c = [paleta![idx * 3] ?? 255, paleta![idx * 3 + 1] ?? 255, paleta![idx * 3 + 2] ?? 255];
      al = alfa?.[idx] ?? 255;
    } else if (canais <= 2) {
      c = [px[o], px[o], px[o]];
      if (canais === 2) al = px[o + 1];
    } else {
      c = [px[o], px[o + 1], px[o + 2]];
      if (canais === 4) al = px[o + 3];
    }
    for (let j = 0; j < 3; j++) rgb[k * 3 + j] = Math.round((c[j] * al + 255 * (255 - al)) / 255);
  }
  return { w, h, dados: deflateSync(rgb), filtro: "FlateDecode", cor: "DeviceRGB" };
}

/** Logo em data URL → imagem do PDF. Formato sem suporte (SVG, WebP) → null. */
export function lerImagem(dataUrl: string | null | undefined): Imagem | null {
  const m = /^data:image\/[a-z+.-]+;base64,(.+)$/i.exec(dataUrl ?? "");
  if (!m) return null;
  try {
    const b = Buffer.from(m[1], "base64");
    if (b.length > 32 && b[0] === 0xff && b[1] === 0xd8) return lerJpeg(b);
    if (b.length > 32 && b.readUInt32BE(0) === 0x89504e47) return lerPng(b);
  } catch {
    /* imagem corrompida: o documento sai sem logo */
  }
  return null;
}

const n2 = (n: number) => (Math.round(n * 100) / 100).toString();

export class MiniPdf {
  private paginas: string[][] = [];
  private img: Imagem | null = null;
  constructor(private titulo: string) {
    this.novaPagina();
  }
  get totalPaginas() {
    return this.paginas.length;
  }
  novaPagina() {
    this.paginas.push([]);
  }
  private put(s: string, pagina = this.paginas.length - 1) {
    this.paginas[pagina].push(s);
  }
  private cor(hex: string, op: "rg" | "RG") {
    const h = /^#[0-9a-f]{6}$/i.test(hex) ? hex : "#000000";
    return `${[1, 3, 5].map((i) => n2(parseInt(h.slice(i, i + 2), 16) / 255)).join(" ")} ${op}`;
  }
  texto(
    s: string,
    x: number,
    y: number,
    o: { size?: number; bold?: boolean; cor?: string; alinhar?: "esq" | "dir" | "centro"; pagina?: number } = {},
  ) {
    const { size = 9, bold = false, cor = "#1e293b", alinhar = "esq", pagina } = o;
    const w = alinhar === "esq" ? 0 : larguraTexto(s, size, bold);
    const px = alinhar === "dir" ? x - w : alinhar === "centro" ? x - w / 2 : x;
    const hex = Buffer.from(winAnsi(s)).toString("hex");
    this.put(`BT ${this.cor(cor, "rg")} /${bold ? "F2" : "F1"} ${size} Tf ${n2(px)} ${n2(A4.h - y)} Td <${hex}> Tj ET`, pagina);
  }
  ret(x: number, y: number, w: number, h: number, cor: string) {
    this.put(`${this.cor(cor, "rg")} ${n2(x)} ${n2(A4.h - y - h)} ${n2(w)} ${n2(h)} re f`);
  }
  linha(x1: number, y: number, x2: number, cor = "#e2e8f0", esp = 0.6) {
    this.put(`${this.cor(cor, "RG")} ${esp} w ${n2(x1)} ${n2(A4.h - y)} m ${n2(x2)} ${n2(A4.h - y)} l S`);
  }
  /** Cabe na caixa, mantendo a proporção. Devolve a largura ocupada. */
  imagem(img: Imagem, x: number, y: number, maxW: number, maxH: number): number {
    this.img = img;
    const k = Math.min(maxW / img.w, maxH / img.h);
    const w = img.w * k;
    const h = img.h * k;
    this.put(`q ${n2(w)} 0 0 ${n2(h)} ${n2(x)} ${n2(A4.h - y - h)} cm /Im1 Do Q`);
    return w;
  }
  gerar(): Buffer {
    const objs: Buffer[] = [];
    const add = (s: string | Buffer) => objs.push(Buffer.isBuffer(s) ? s : Buffer.from(s, "latin1"));
    const stream = (dic: string, d: Buffer) =>
      Buffer.concat([Buffer.from(`<< ${dic} /Length ${d.length} >>\nstream\n`, "latin1"), d, Buffer.from("\nendstream", "latin1")]);
    const nPag = this.paginas.length;
    const id = { cat: 1, pags: 2, f1: 3, f2: 4, info: 5, img: 6 };
    const primeira = this.img ? 7 : 6;
    add(`<< /Type /Catalog /Pages ${id.pags} 0 R /Lang (pt-BR) >>`);
    add(`<< /Type /Pages /Count ${nPag} /Kids [${this.paginas.map((_, i) => `${primeira + i * 2} 0 R`).join(" ")}] >>`);
    for (const f of ["Helvetica", "Helvetica-Bold"])
      add(`<< /Type /Font /Subtype /Type1 /BaseFont /${f} /Encoding /WinAnsiEncoding >>`);
    const utf16 = Buffer.from(`﻿${this.titulo}`, "utf16le").swap16().toString("hex");
    add(`<< /Title <${utf16}> /Producer (ENDURANCE) >>`);
    if (this.img)
      add(
        stream(
          `/Type /XObject /Subtype /Image /Width ${this.img.w} /Height ${this.img.h} /ColorSpace /${this.img.cor} /BitsPerComponent 8 /Filter /${this.img.filtro}`,
          this.img.dados,
        ),
      );
    this.paginas.forEach((p, i) => {
      add(
        `<< /Type /Page /Parent ${id.pags} 0 R /MediaBox [0 0 ${A4.w} ${A4.h}] /Contents ${primeira + i * 2 + 1} 0 R /Resources << /Font << /F1 ${id.f1} 0 R /F2 ${id.f2} 0 R >>${this.img ? ` /XObject << /Im1 ${id.img} 0 R >>` : ""} >> >>`,
      );
      add(stream("/Filter /FlateDecode", deflateSync(Buffer.from(p.join("\n"), "latin1"))));
    });
    const partes: Buffer[] = [Buffer.from("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n", "latin1")];
    let pos = partes[0].length;
    const xref: number[] = [];
    objs.forEach((o, i) => {
      const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, "latin1"), o, Buffer.from("\nendobj\n", "latin1")]);
      xref.push(pos);
      pos += b.length;
      partes.push(b);
    });
    partes.push(
      Buffer.from(
        `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${xref.map((x) => `${String(x).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root ${id.cat} 0 R /Info ${id.info} 0 R >>\nstartxref\n${pos}\n%%EOF\n`,
        "latin1",
      ),
    );
    return Buffer.concat(partes);
  }
}
