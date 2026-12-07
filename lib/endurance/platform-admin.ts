import "server-only";

/**
 * Quem pode mexer no catálogo comercial.
 *
 * O painel administrativo precifica TODOS os clientes: quem edita ali decide
 * quanto cada organização paga no próximo fechamento. Isso não é um papel
 * dentro de um tenant — é um papel da plataforma, acima de qualquer
 * organização.
 *
 * Por isso NÃO se usa `role: "OWNER"`: o dono de um mercado é OWNER no espaço
 * dele, e se OWNER bastasse, qualquer cliente poderia abrir `/admin`, baixar o
 * preço do próprio plano e mandar a si mesmo uma fatura de R$ 0. O modelo de
 * dados não tem usuário sem organização, então a autoridade de plataforma vem
 * de FORA do banco: uma lista de e-mails no ambiente.
 *
 * Consequências, assumidas:
 *
 * - Promover alguém exige mexer na variável de ambiente (e, na Vercel, um
 *   redeploy). É lento de propósito: a lista deve mudar raramente.
 * - Um operador comprometido no provedor de ambiente é operador da
 *   plataforma. Mas quem edita variáveis de ambiente já podia trocar a chave
 *   do banco — não se está abrindo porta nova.
 * - A sessão continua sendo exigida: o e-mail estar na lista não autentica
 *   ninguém. É autorização sobre uma identidade já provada pelo cookie.
 */

import { redirect } from "next/navigation";
import { getSession, type SessionPayload } from "@/lib/auth";

/**
 * Lê a lista do ambiente. Separador vírgula; espaços e caixa ignorados.
 *
 * Lista vazia = ninguém é administrador de plataforma, e o painel fica
 * inacessível. É o padrão certo: um ambiente que esqueceu de configurar não
 * deve liberar o catálogo comercial para o primeiro usuário que aparecer.
 */
export function administradoresConfigurados(): string[] {
  return (process.env.PLATFORM_ADMIN_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

/** `true` se este e-mail está na lista de administradores de plataforma. */
export function eAdministradorDePlataforma(email: string): boolean {
  const lista = administradoresConfigurados();
  if (lista.length === 0) return false;
  return lista.includes(email.trim().toLowerCase());
}

export type AdminCheck =
  | { ok: true; session: SessionPayload }
  | { ok: false; error: string };

/**
 * Guarda das server actions do painel. Exige sessão válida, e-mail verificado
 * e e-mail na lista.
 *
 * E-mail verificado é exigido porque o endereço é a credencial aqui: sem a
 * confirmação, alguém que cadastrasse uma conta com o e-mail de um
 * administrador herdaria o painel sem nunca ter acesso à caixa dele.
 */
export async function requirePlatformAdmin(): Promise<AdminCheck> {
  const session = await getSession();
  if (!session) return { ok: false, error: "Sessão expirada." };
  if (!session.emailVerified)
    return { ok: false, error: "Confirme seu e-mail para usar o painel." };
  if (!eAdministradorDePlataforma(session.email))
    return { ok: false, error: "Acesso restrito à administração da plataforma." };
  return { ok: true, session };
}

/**
 * Versão para Server Components: redireciona em vez de devolver erro.
 *
 * Manda para `/entrar` quem não tem sessão e para a raiz quem tem sessão sem
 * autorização — não para uma tela de "acesso negado". Uma página que confirma
 * "o painel existe, você não entra" diz a um cliente curioso onde atacar; um
 * redirecionamento para a home não diz nada.
 */
export async function requirePlatformAdminPage(): Promise<SessionPayload> {
  const session = await getSession();
  if (!session) redirect("/entrar?next=/admin");
  if (!session.emailVerified || !eAdministradorDePlataforma(session.email))
    redirect("/");
  return session;
}
