/**
 * Shim para rodar verificadores que importam lib/auth.ts fora do Next.
 *
 * `lib/auth.ts` importa `next/navigation` (redirect) e `next/headers`
 * (cookies). Fora do servidor do Next, com `--conditions=react-server`, o
 * `next/navigation` carrega o contexto do roteador do NAVEGADOR e quebra com
 * "createContext is not a function" — foi assim que check-auth e
 * check-ataques pararam de rodar sem ninguém perceber (auditoria, S3).
 *
 * O tsx carrega os imports via require (CommonJS), então a troca é feita na
 * resolução do CommonJS.
 *
 * Uso: npx tsx --conditions=react-server --import ./scripts/_next-shim/register.mjs ...
 * Só os scripts usam; o app nunca carrega este arquivo.
 */
import Module from "node:module";
import { fileURLToPath } from "node:url";

const STUBS = {
  "next/navigation": fileURLToPath(new URL("./navigation.cjs", import.meta.url)),
  "next/headers": fileURLToPath(new URL("./headers.cjs", import.meta.url)),
};
const original = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  return STUBS[request] ?? original.call(this, request, ...rest);
};
