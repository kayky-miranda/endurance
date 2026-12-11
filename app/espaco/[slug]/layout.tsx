import { notFound, redirect } from "next/navigation";
import { requireOrgAccess, canManageTeamSession } from "@/lib/auth";
import {
  estadoDoCadastro,
  ROTA_DA_ETAPA,
} from "@/lib/endurance/cadastro-etapas";
import { getWorkspace } from "@/lib/endurance/workspace";
import {
  effectivePermissions,
  modulePermission,
} from "@/lib/endurance/permissions";
import { resolveTheme, themeToCss } from "@/lib/theme";
import { modulePlanFeature, planAllows } from "@/lib/endurance/billing";
import { resolvePlanContext } from "@/lib/endurance/plan-limits";
import Shell from "./shell";
import AiMeter from "./ai-meter";
import SubscriptionBanner from "./subscription-banner";

export default async function EspacoLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  // DESEMPENHO: duas ondas em vez de cinco esperas em fila (D62).
  //
  // A SESSÃO vem antes e sozinha, de propósito: é `getSession` que abre o
  // escopo da empresa (RLS) — e o escopo vale só para a cadeia assíncrona de
  // quem o abriu. Com a empresa no mesmo Promise.all da sessão, a consulta da
  // empresa rodava SEM escopo: com DB_RLS=on o RLS devolvia vazio, o layout
  // dava notFound() e o cadastro terminava num 404 (B7). Depois da sessão,
  // tudo o que depende só dela vai junto, numa onda.
  // `requireOrgAccess` continua decidindo primeiro: se negar, redireciona.
  const session = await requireOrgAccess(slug);
  const [ws, cadastro, theme, planCtx] = await Promise.all([
    getWorkspace(slug),
    estadoDoCadastro(session.org),
    // Tema white-label da org (cacheado por request via React cache()).
    resolveTheme(session.org),
    // O plano é resolvido UMA vez para toda a navegação (o gate por módulo em
    // loadModule repete a checagem na página, mas ali é por request de rota).
    resolvePlanContext(session.org),
  ]);

  // PORTÃO DO CADASTRO — antes de qualquer coisa que custe consulta.
  //
  // Todo o sistema vive sob este layout, então este é o único ponto em que
  // precisa existir: digitar /espaco/x/pdv na barra de endereço passa por
  // aqui igual a clicar no menu. Espalhar a checagem pelas páginas criaria a
  // chance de uma delas ficar de fora.
  //
  // A pergunta é respondida no banco, nunca pela sessão: o JWT foi assinado
  // antes da contratação e continuaria dizendo o que dizia.
  if (cadastro.pendente) redirect(ROTA_DA_ETAPA[cadastro.pendente]);

  if (!ws) notFound();

  const themeCss = themeToCss(theme);

  // Permissões efetivas (OWNER/ADMIN têm tudo). Fonte única do RBAC de
  // navegação: o menu só mostra módulos cuja permissão o usuário tem.
  const perms = new Set(
    effectivePermissions(session.role, session.permissions),
  );
  const canViewDashboard = perms.has("dashboard.view");

  // Módulo sem permissão SOME (o perfil não pode resolver isso sozinho).
  // Módulo sem plano FICA, com cadeado: é vitrine de upgrade — esconder faria o
  // cliente nunca descobrir o que ganharia ao subir de plano.
  const modules = ws.modules
    .filter((m) => {
      const required = modulePermission(m.id);
      return required ? perms.has(required) : true;
    })
    .map((m) => {
      const feature = modulePlanFeature(m.id);
      const locked =
        !!feature &&
        !planAllows(planCtx.plan, feature, {
          legacyFullAccess: planCtx.legacyFullAccess,
        });
      return { id: m.id, label: m.label, core: m.core, locked };
    });

  return (
    <>
      {/* Override das CSS vars do globals.css com a paleta da org. */}
      <style dangerouslySetInnerHTML={{ __html: themeCss }} />
      <Shell
        orgName={ws.name}
        nicheLabel={ws.nicheLabel}
        slug={slug}
        modules={modules}
        aiMeter={<AiMeter slug={slug} orgId={session.org} />}
        banner={
          <SubscriptionBanner
            slug={slug}
            ctx={planCtx}
            canManageBilling={perms.has("subscription.manage")}
          />
        }
        userName={session.name}
        userEmail={session.email}
        emailVerified={session.emailVerified ?? false}
        canManage={canManageTeamSession(session)}
        canManageBilling={perms.has("subscription.manage")}
        canViewDashboard={canViewDashboard}
        logoDataUrl={theme.logoDataUrl}
      >
        {children}
      </Shell>
    </>
  );
}
