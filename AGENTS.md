# AGENTS.md — orientação para agentes de IA neste repositório

Documento de passagem de bastão. Se você é um agente entrando agora neste
projeto, leia isto antes de abrir código. O objetivo é que você entenda o que
existe, onde está, quais invariantes não podem ser quebradas, e **qual é o
estado exato do trabalho em andamento** — incluindo o que está pela metade.

Companheiros deste arquivo: [`README.md`](README.md) (visão de produto e o
detalhe do fluxo de cobrança) e [`DEPLOY.md`](DEPLOY.md) (Vercel, envs, ops).

---

## Índice

- [1. O que é o projeto](#1-o-que-é-o-projeto)
- [2. Estado do repositório agora](#2-estado-do-repositório-agora)
- [3. Mapa dos arquivos](#3-mapa-dos-arquivos)
- [4. Invariantes: o que não quebrar](#4-invariantes-o-que-não-quebrar)
- [5. O trabalho desta etapa](#5-o-trabalho-desta-etapa)
- [6. Pendências, por ordem de risco](#6-pendências-por-ordem-de-risco)
- [7. Convenções do código](#7-convenções-do-código)
- [8. Comandos](#8-comandos)
- [9. Armadilhas já pisadas](#9-armadilhas-já-pisadas)

---

## 1. O que é o projeto

ERP em SaaS **multi-nicho** para pequenos negócios brasileiros, multi-tenant.
O cliente descreve o negócio em texto livre, a IA classifica o nicho e
pré-configura os módulos. Nichos: **mercado/varejo** (foco), academia,
cabeleireiro/salão, nutricionista.

Stack: **Next.js 15** (App Router, server actions) + React 19 + TypeScript +
Tailwind + **Prisma 6** + **PostgreSQL** (Neon). Sessão JWT em cookie httpOnly
(`jose`). IA: Claude ou Gemini, com fallback heurístico offline. Cobrança:
**Asaas**. Deploy: **Vercel**, automático a cada push na `main`.

A unidade de tenancy é a **`Organization`**. Quase toda tabela tem
`organizationId`. A URL do app é `/espaco/[slug]/...`.

---

## 2. Estado do repositório agora

Atualizado em 08/12/2026. O estado vivo e a próxima atividade ficam em
[`DEVELOPMENT_PROGRESS.md`](DEVELOPMENT_PROGRESS.md) ("Estado atual"); este
quadro é o resumo para quem chega.

| Item | Valor |
| --- | --- |
| Remoto | `endurance` → `github.com/kayky-miranda/endurance` |
| Branch | `main`. **Push na `main` publica em produção** (Vercel automático) — exige autorização |
| Commits locais não publicados | `git log endurance/main..HEAD` |
| Testes / tipos / build | 1118 testes · `tsc` limpo · `next build` ok |
| Do plano, resta | 1.9 (produção), 1.11 (conferir bucket), 1.13 (rodar restore) — ver `DEVELOPMENT_PLAN.md` |

> ⚠️ **O `.env` local aponta para o banco de PRODUÇÃO** (`ep-delicate-queen`).
> O staging é o `.env.staging.local` (`ep-dark-water`). Leitura com o `.env` é
> leitura de produção; escrita, nunca sem autorização. Scripts de verificação
> que escrevem rodam com `--env-file=.env.staging.local`. O Prisma CLI carrega o
> `.env` sozinho: para migrar o staging, passe `DATABASE_URL=...` no processo e
> confira o host impresso pelo `migrate status` antes do `deploy`.
>
> A chave do Asaas no `.env` está escrita como `\$aact_…` (o Next precisa do
> escape). O `--env-file` do Node **mantém** a barra, então scripts `tsx` com o
> `.env` recebem a chave errada; o `.env.staging.local` tem a forma sem escape
> e é a que funciona no sandbox.

---

## 3. Mapa dos arquivos

### 3.1 Núcleo — leia estes primeiro

| Arquivo | Por que importa |
| --- | --- |
| [`lib/db.ts`](lib/db.ts) | Cliente Prisma. Exporta `prisma` (escopado), `prismaAdmin` (sem escopo, para varreduras cross-tenant), `orgTx(orgId, fn)` (transação com escopo) e o tipo `Tx`. Contém as extensões `softDelete` e `escopoRls`. **Todo acesso a banco passa por aqui.** |
| [`lib/db-rls.ts`](lib/db-rls.ts) | `AsyncLocalStorage` do escopo de empresa: `entrarNoEscopo`, `comEscopo`, `dentroDaTransacao`, `rlsLigado`, `SQL_SET_ESCOPO`. |
| [`lib/auth.ts`](lib/auth.ts) | Sessão e autorização: `requirePermission`, `requirePermissionVerified`, `requireOrgAccess`, `sessionHasPermission`, `signSession`/`verifySession`, hash de senha. |
| [`lib/endurance/permissions.ts`](lib/endurance/permissions.ts) | Catálogo de permissões e perfis (RBAC granular). |
| [`lib/endurance/catalog.ts`](lib/endurance/catalog.ts) | Fonte da verdade de **nichos e módulos**. Se um módulo não está aqui, não existe. |
| [`lib/endurance/plan-limits.ts`](lib/endurance/plan-limits.ts) | Gate comercial: `resolvePlanContext`, `assertSubscriptionActive`, `checkSeatAvailability`, `checkPlanFeature`. Chamado em quase toda ação protegida. |
| [`lib/endurance/billing.ts`](lib/endurance/billing.ts) | Catálogo de planos, `SubStatus`, `TRIAL_DAYS`, `BillingView`. **Não é `server-only`** — o cliente importa daqui. |
| [`prisma/schema.prisma`](prisma/schema.prisma) | ~76 modelos. A fonte da verdade dos dados. |
| [`middleware.ts`](middleware.ts) | Roteamento/guarda de borda. |
| [`next.config.mjs`](next.config.mjs) | Security headers (CSP, HSTS, nosniff). |

### 3.2 `lib/` — infraestrutura transversal

`auth.ts`, `db.ts`, `db-rls.ts`, `cron-auth.ts` (autoriza `/api/cron/*` por
`CRON_SECRET`), `email.ts` (Resend, com modo stub sem chave), `logger.ts`
(inclui `logger.exception` → Sentry), `rate-limit.ts` (`hit`, `clientIp`;
Upstash em produção, memória em dev), `storage.ts` (S3/R2), `health.ts`,
`tokens.ts`, `theme.ts` / `theme-presets.ts` / `theme-contrast.ts`.

### 3.3 `lib/endurance/` — domínio (177 arquivos)

Organizados por área. Padrão geral: cada arquivo é um serviço de domínio; os
que terminam em `-provider.ts` são interfaces com adaptadores em subpasta.

**Cobrança e planos** — `billing.ts`, `billing-provider.ts`,
`billing-providers/asaas.ts`, `billing-providers/manual.ts`,
`billing-service.ts` (`loadBilling`, `changePlan`, `applyGatewayEvent`,
`createExternalSubscription`, `setCancelAtPeriodEnd`), `billing-gate.ts`,
`billing-grace.ts` (carência de inadimplência), `billing-document.ts`
(CPF/CNPJ), `plan-limits.ts`, **`trial-cartao.ts` (novo)**.

**Assinatura/Workspace** — `workspace.ts` (`createWorkspace`: cria org,
usuário dono, assinatura e módulos).

**Onboarding e IA** — `onboarding.ts`, `catalog.ts`, `types.ts`, `gemini.ts`,
`assistant.ts` (9 ferramentas que consultam o banco da empresa),
`ai-credits.ts`, `ai-features.ts`, `ai-throttle.ts`, `ai-throttle-rules.ts`,
`ai-telemetry.ts`, `analysis-cache.ts`, `partial-json.ts`.

**Vendas / PDV / Caixa** — `cash.ts`, `barcode.ts`, `crosssell.ts`,
`receipt.ts`, `receipt-settings.ts`, `sales-analytics.ts`, `sales-insights.ts`,
`commissions.ts`, `money.ts`.

**Estoque e produtos** — `stock-ledger.ts`, `stock-count.ts`,
`stock-count-shared.ts`, `stock-alerts.ts`, `stock-advice.ts`, `pricing.ts`,
`pricing-advice.ts`, `replenishment.ts`.

**Compras** — `purchasing.ts`, `purchase-orders.ts`, `purchase-order-status.ts`,
`purchasing-analytics.ts`, `quotations.ts`, `quotation-status.ts`,
`requisitions.ts`, `requisition-status.ts`, `receiving.ts`, `suppliers.ts`,
`approvals.ts`, `approval-rules.ts`.

**Financeiro** — `finance.ts`, `cashflow.ts`, `reconciliation.ts`, `ofx.ts`,
`metrics.ts`, `period.ts`.

**Fiscal** — `fiscal.ts`, `fiscal-service.ts`, `fiscal-provider.ts`,
`fiscal-providers/focus-nfe.ts`, `fiscal-providers/focus-empresas.ts`,
`fiscal-xml.ts`, `fiscal-readiness.ts`, `fiscal-onboarding.ts`,
`fiscal-cancel-window.ts`, `nfe-service.ts`, `nfce-qr-urls.ts`,
`nfce-destinatario.ts`, `tax-defaults.ts`, `sefaz-portais.ts`,
`certificates.ts`, `certificate.ts`, `certificate-expiry.ts`, `cnpj.ts`,
`cnpj-lookup.ts`, `establishment.ts`, `establishment-steps.ts`.

**CRM** — `crm.ts`, `crm-campaigns.ts`, `customer-profile.ts`,
`global-search.ts`.

**Pagamentos PIX** — `pix-service.ts`, `pix-provider.ts`,
`pix-providers/mercadopago.ts`, `pix-emv.ts`.

**WhatsApp** — `whatsapp-service.ts`, `whatsapp-provider.ts`,
`whatsapp-providers/meta-cloud.ts`, `notifications.ts`,
`appointment-message.ts`.

**Marketing** — `marketing/` (`ai-provider.ts`, `carousel-generator.ts`,
`carousel-html.ts`, `carousel-renderer.ts`, `carousel-templates.ts`,
`credits.ts`, `plans.ts`, `types.ts`).

**Agenda / clínica / academia** (nichos não-varejo) — `agenda.ts`,
`scheduling.ts`, `schedule-blocks.ts`, `schedule-block.ts`, `waitlist.ts`,
`no-show.ts`, `avaliacao.ts`, `assessment.ts`, `anamnese.ts`,
`anamnese-templates.ts`, `anamnese-summary.ts`, `prontuario.ts`, `evolucao.ts`,
`clinical-analysis.ts`, `clinical-analysis-types.ts`, `clinical-evolution.ts`,
`clinical-suggestions.ts`, `clinical-summary.ts`, `clinic-dashboard.ts`,
`clinic-insights.ts`, `patient.ts`, `pacientes.ts`, `patient-briefing.ts`,
`patient-briefing-rules.ts`, `prescriptions.ts`, `lab-exams.ts`,
`lab-exam-rules.ts`, `cid.ts`, `meal-plan.ts`, `students.ts`, `alunos.ts`,
`workout.ts`, `treinos.ts`, `planos.ts`, `productivity.ts`.

**Documentos** — `document-catalog.ts`, `document-data.ts`,
`document-letterhead.ts`, `document-templates.ts`, `doc-template.ts`,
`icalendar.ts`.

**Importação/exportação** — `csv.ts`, `import-spec.ts`.

**Auditoria e utilitários** — `audit.ts`, `audit-taxonomy.ts`,
`activity-log.ts`, `api-keys.ts`, `email-verification.ts`, `white-label.ts`,
`validation.ts`, `sorting.ts`, `pagination.ts`, `sql.ts`,
`operation-profile.ts`, `text-proofreading.ts`.

### 3.4 `app/` — rotas (167 arquivos de rota/página/action)

```
app/
  page.tsx                      landing pública
  actions.ts                    server actions públicas (cadastro etc.)
  entrar/                       login
  onboarding/                   cadastro + análise de IA do negócio
  convite/[token]/              aceite de convite de equipe
  (legais)/                     termos, privacidade
  espaco/[slug]/                O APP (tudo autenticado)
    layout.tsx                  casca + sessão + navegação
    m/[moduleId]/page.tsx       roteador genérico de módulos
    m/pdv/, m/caixa/, m/crm/, m/compras/, m/conferencia/, m/cotacoes/,
    m/produtos/, m/financeiro/, m/relatorios/, m/agenda_consultas/,
    m/anamnese/, m/avaliacao/, m/alunos/, m/evolucao/, m/planos_alimentares/,
    m/codigo_barras/, m/aprovacoes/, m/fornecedores/
    m/*-actions.ts              server actions por área (crm, stock, pix,
                                purchasing, whatsapp, import, quotations,
                                receiving, transfers, approvals, barcode, caixa)
    assinatura/                 PLANO E COBRANÇA — foco desta etapa
    configuracoes/, equipe/, conta/, aparencia/, auditoria/,
    estabelecimento/, etiquetas/
    nfce/, receita/, atestado/, documento/, analise-clinica/, agenda-ics/
    export/                     CSV/XLSX por área
  api/
    onboarding/                 classificação de nicho por IA
    assistant/                  chat do Mr. Chippy
    billing/webhook/            ⬅ Asaas: sincroniza status da assinatura
    pix/webhook/, whatsapp/webhook/
    cron/expire-trials/         ⬅ encerra testes vencidos
    cron/housekeeping/, cron/stock-digest/, cron/finance-digest/
    v1/{sales,products,customers}/   API pública por API key
    marketing/, me/export/, health/, verify-email/
```

Pasta da assinatura, em detalhe:

| Arquivo | Papel |
| --- | --- |
| `assinatura/page.tsx` | server component; se `status === "incomplete"`, renderiza **só** o `CartaoCard` |
| `assinatura/cartao-card.tsx` | **novo** — formulário do cartão + as divulgações obrigatórias |
| `assinatura/billing-client.tsx` | tela normal: planos, assentos, faturas |
| `assinatura/billing-actions.ts` | server actions: `changePlanAction`, `cancelSubscriptionAction`, `resumeSubscriptionAction`, **`iniciarTesteComCartaoAction`** |
| `assinatura/billing-document-card.tsx` | captura de CPF/CNPJ do responsável |

### 3.5 `prisma/`

- `schema.prisma` — os modelos.
- `migrations/` — ~45 migrações versionadas do Prisma (histórico normal).
- `migrations/manual/cartao-antes-do-teste.sql` — **migração desta etapa, ainda
  não aplicada.** Aditiva e reversível; o rollback está no cabeçalho do arquivo.
- `rls/001-org-isolation.sql` — 76 políticas de Row-Level Security, **geradas**
  por `scripts/gen-rls-sql.mts`. Não edite à mão; regenere.

### 3.6 `scripts/`

Rodam com `npx tsx --conditions=react-server --env-file=.env scripts/<nome>.mts` (ou `node` para `.mjs`).

**Desta etapa:** `verificar-cartao.mts` (máquina de estados do teste com
cartão), `demo-ajustar.mts` (ajusta dados de demonstração; `--desfazer` reverte
via `demo-backup.json`).

**RLS:** `gen-rls-sql.mts` (gera o SQL do DMMF), `apply-rls.mts` (aplica),
`check-rls.mts` (ataques no nível SQL), `check-rls-app.mts` (isolamento no
nível da aplicação, com regressão de rollback).

**Migração: use a conexão DIRETA do Neon (host sem `-pooler`).** Pelo pooler
(PgBouncer em modo transação) o lock consultivo do `prisma migrate` fica preso
numa conexão do pool e a próxima migração morre em P1002 ("Timed out trying to
acquire a postgres advisory lock"). Visto no staging em 11/12.

**Scripts que importam `lib/auth.ts`** (check-auth, check-ataques,
check-ataques2) precisam do shim do Next:
`npx tsx --conditions=react-server --import ./scripts/_next-shim/register.mjs --env-file=.env.staging.local scripts/<nome>.mts`.

**Verificadores de domínio** (o padrão da casa — cada um ataca uma área e
imprime `ok`/`FALHOU`): `check-auth`, `check-permissoes`, `check-isolamento`,
`check-caixa`, `check-estoque`, `check-compras`, `check-fiscal`, `check-pix`,
`check-conciliacao`, `check-conferencia`, `check-ia-creditos`, `check-ataques`,
`check-ataques2`.

**Seeds e utilidades:** `bootstrap-demo.mjs`, `seed-{products,sales,finance,
fiscal,suppliers}.mjs`, `make-member.mjs`, `ensure-module.mjs`,
`dev-cookie.mjs`, `backup-db.mjs`, `sync-vercel-env.mjs`, `gen-brand.mjs`,
`check-ai.mjs`, `check-sales.mjs`.

Arquivos `scripts/_tmp-*` são descartáveis de sessões antigas; ignore.

---

## 4. Invariantes: o que não quebrar

Estas regras foram estabelecidas por auditoria de segurança. Violá-las é
regressão, não estilo.

1. **Toda server action mutante abre com `requirePermission(...)`.** A UI
   esconder um botão não é autorização. Onde há dinheiro trocando de mãos, use
   `requirePermissionVerified` (exige e-mail confirmado).
2. **Autorização é relida do banco a cada request.** Não confie no payload do
   JWT para permissão — bloqueio de usuário tem de valer na hora.
3. **Nunca presuma que um ID é secreto.** Todo acesso por ID confere
   `organizationId`.
4. **Autenticado ≠ autorizado.** Exigir sessão não é o mesmo que verificar
   permissão e tenant.
5. **Verificação no frontend não conta.** Para cada validação de UI tem de
   existir a correspondente no servidor ou no banco.
6. **Webhooks falham fechados em produção.** Sem o segredo configurado,
   recusam. Não "libere se a variável faltar".
7. **`prismaAdmin` é exceção, não atalho.** Use só onde a operação é
   deliberadamente cross-tenant (crons, criação de workspace). Em todo o resto,
   `prisma` ou `orgTx`.
8. **Transação que precisa de escopo usa `orgTx`,** nunca
   `prisma.$transaction` cru — ver [§9](#9-armadilhas-já-pisadas), item 2.
9. **Dados de cartão nunca são persistidos.** Número, CVV e validade vão para a
   tokenização e só o token volta.
10. **Não invente módulo, nicho ou recurso de plano.** Se não está em
    `catalog.ts` / `billing.ts`, não existe. Já houve caso de a landing
    anunciar módulo inexistente — não repita.

---

## 5. O trabalho desta etapa

Duas frentes. A primeira está commitada; a segunda, não.

### 5.1 RLS — isolamento multi-empresa no banco (commit `cee4c19`)

Segunda camada de isolamento, **no banco**, sob a proteção que já existia na
aplicação. **Desligada por padrão.**

- 76 políticas com `ENABLE` + `FORCE ROW LEVEL SECURITY`, `USING` e
  `WITH CHECK`, geradas do DMMF do Prisma.
- Escopo em `current_setting('app.org_id', true)`, definido por
  `set_config(..., is_local = true)` **dentro da transação** — o Neon com
  `-pooler` (PgBouncer em modo transação) não preserva `SET` de sessão.
- Liga com `DB_RLS=on`; então `DATABASE_URL_RLS` passa a ser **obrigatória** e
  o boot falha sem ela. Essa conexão precisa de um papel **sem `BYPASSRLS`** —
  com o bypass, as políticas são enfeite.
- `PasswordResetToken` e `EmailVerifyToken` ficam fora por projeto: são
  consultados antes de existir sessão, portanto antes de existir escopo.

### 5.2 Cartão obrigatório antes do teste (não commitado)

**Regra de negócio:** cartão de crédito obrigatório **antes** de o teste
começar; **7 dias** gratuitos contados do cadastro do cartão; nada cobrado no
período; primeira cobrança no fim dele; cancelar durante o teste ⇒ **não paga
nada**; a tela precisa dizer as quatro coisas (cartão exigido, 7 dias grátis,
data e valor da primeira cobrança).

**O fluxo anterior era o inverso:** teste começava sem cartão e a assinatura no
Asaas nascia com `nextDueDate: todayISO()` — cobrança no ato.

**Como ficou.** A conta nasce em **`incomplete`**: existe, mas sem prazo
correndo. O relógio dos 7 dias parte quando o cartão entra.

```
 createWorkspace          iniciarTesteComCartao       webhook do gateway (D+7)
   (nada) ──▶ incomplete ──────────────▶ trialing ──────────────▶ active
                   │                         │                 └─▶ past_due
       uso bloqueado                cancelarDuranteTeste              (recusa)
                                             └──────────▶ canceled
```

`incomplete` é estado **local**: `mapAsaasEvent` nunca o produz.

**A ordem dentro de `iniciarTesteComCartao` é deliberada:** tokeniza → cria a
assinatura no gateway em D+7 → **só então** grava `trialing` no nosso banco.
Invertendo os dois últimos, uma falha do gateway deixaria conta em teste **sem**
assinatura lá: o cliente usaria 7 dias, nunca seria cobrado, e o erro só
apareceria no fechamento do mês.

**Campos novos em `Subscription`:** `paymentMethodAt` (é **este** campo, não o
status, que responde "tem meio de pagamento?"), `cardBrand`, `cardLast4`,
`firstChargeAt`. E o `DEFAULT` de `status` passa de `'trialing'` para
`'incomplete'`.

**Proteções contra cobrança duplicada ou antecipada:**
- `if (sub?.paymentMethodAt) return` — duplo clique não cria segunda assinatura.
- Rate limit de 5 tentativas por empresa / 15 min (senão o endpoint vira
  testador de cartão roubado).
- `remoteIp` preenchido no **servidor**; aceitá-lo do cliente permitiria forjar.
- O cron ganhou `paymentMethodAt: null` no `where`: **sem isso o cliente seria
  bloqueado no dia 7 mesmo com a cobrança aprovada**, e cron e webhook
  correriam para decidir quem ganha.
- `cancelarDuranteTeste` **recusa** se o gateway recusar — o caminho normal
  (`setCancelAtPeriodEnd`) é melhor-esforço, o que para cliente pagante está
  certo mas no teste significaria "cancelado" na tela e cobrança no dia 7.

**Compatibilidade:** contas já em `trialing` sem cartão não são tocadas — seguem
até o fim e continuam sendo encerradas pelo cron. Mesmo princípio do
`legacyFullAccess` que o schema já usava.

`TRIAL_DAYS` foi de 14 para **7** (o código dizia 14 enquanto site e Termos
diziam 7).

---

## 6. Pendências, por ordem de risco

1. ✅ **Exercitada no sandbox (08/12)** — a suíte E2E cadastra cada empresa pelas cinco etapas, com cartão de teste no sandbox do Asaas, pela interface real (D58); o teardown cancela as assinaturas. A recusa continua não simulável no sandbox (B3). Texto original: ~~A contratação nunca rodou contra o Asaas.~~
   A tokenização separada foi **removida**: `POST /creditCard/tokenize` exige
   habilitação manual pelo gerente de contas em produção, então depender dele
   faria o cadastro funcionar em sandbox e falhar no ar. Em vez disso o cartão
   vai no próprio `POST /v3/subscriptions`, que valida o cartão na criação e só
   cobra no `nextDueDate` — conforme a documentação oficial. Falta **exercitar
   em sandbox** (`ASAAS_ENV=sandbox` + cartões de teste do gateway),
   especialmente o caminho de recusa. Como a conta nasce `incomplete`, a
   contratação é o único caminho para o sistema ficar utilizável.

2. 🔴 **As migrações existem, mas não foram aplicadas.**
   São três, versionadas e pendentes (`prisma migrate status` as lista):
   `20261113120000_cartao_antes_do_teste` (as quatro colunas, segura de
   aplicar antes do deploy), `20261113120100_assinatura_nasce_incompleta`
   (muda o DEFAULT do status — **aplique junto do deploy**, porque a partir
   dela todo cadastro novo nasce num estado que só o código novo entende) e
   `20261113120200_numero_de_documento_unico`.

   `resolvePlanContext` faz `select` de `paymentMethodAt` e `firstChargeAt`, e
   é chamada por praticamente toda ação protegida: **se o código subir antes
   das migrações, o Prisma estoura "column does not exist" para todos os
   clientes** — queda geral, não problema de cadastro.

   Antes existia um `prisma/migrations/manual/` que o Prisma lia como uma
   migração quebrada e pendente; foi removido.

3. ✅ **Resolvido, e visto rodando (08/12, E2E)** — o cadastro agora tem cinco etapas e termina na
   contratação: dados → empresa (IA) → **plano** → **pagamento** → espaço.
   A ordem é decidida por `lib/endurance/cadastro-etapas.ts`, e o layout de
   `/espaco/[slug]` redireciona quem não terminou, o que fecha o acesso por URL
   direta. **Ainda não verificado visualmente** — as telas novas
   (`/onboarding/plano`, `/onboarding/pagamento`) passam no typecheck e no
   build, mas ninguém as viu rodando.

4. ✅ **Resolvido (08/12)** — ~~A tela de assinatura não exibe o cartão cadastrado.~~ O resumo da assinatura ganhou "Forma de pagamento": bandeira e final do cartão, primeira cobrança enquanto futura e, no teste, "cancelando antes de <data>, nada é cobrado" (`lib/endurance/billing-card-text.ts`). Texto original: `temCartao`,
   `cardBrand`, `cardLast4` e `primeiraCobrancaEm` já chegam ao cliente pelo
   `BillingView`, mas `billing-client.tsx` não os mostra. Depois de cadastrar, o
   cliente não vê qual cartão está guardado nem quando será cobrado.

5. ✅ **Resolvido** — a branch está commitada em três partes, nesta ordem:
   formatação do prettier sozinha (314 arquivos, sem mudança de
   comportamento), a funcionalidade (32 arquivos) e o ferramental de scripts.
   O diff que precisa de revisão é o do meio.

   Fica de fora, de propósito, `app/landing.tsx`: tem ~209 linhas de trabalho
   em aberto no Navbar, DashboardMock, About, Features, AIVisual e
   Integrations, que não são deste trabalho nem são formatação. Decidir sobre
   elas é do dono do repositório.

6. 🟡 **RLS não ligado.** Falta passagem manual em staging sobre **PDV,
   importação de nota e contagem de estoque** com `DB_RLS=on`, e
   `DATABASE_URL_RLS` precisa ir para os secrets da Vercel.

7. ⚪ Achados de auditoria ainda abertos:
   - ~~**ABR-02** — `FiscalDocument.saleId @unique`: risco de sobrescrita.~~ Resolvido (08/12): a cancelada vai para `FiscalDocumentArchive` antes da reemissão (D59).
   - **ABR-03** — `MERCADO_PAGO_WEBHOOK_SECRET` e `META_APP_SECRET` ausentes em
     produção (**urgente**, independe desta etapa).
   - **ABR-04** — Produção e Logística anunciados na landing, mas não existem.
   - ~~**ABR-05** — `Receipt.number` gerado por `count()` sem índice único.~~
     Resolvido: índice único por empresa em `Receipt` **e** em `Invoice`, que
     tinha o mesmo defeito, com repetição no código quando o índice recusa.
   - **ABR-06** — oráculo de enumeração em usuário bloqueado (deixado de
     propósito).

8. ✅ **Conferido (08/12)** — os Termos já dizem 7 dias, cartão no cadastro e cancelamento sem cobrança; não existe e-mail de boas-vindas com regra de teste (só verificação e convite), então não há texto a contradizer.

---

## 7. Convenções do código

- **Idioma:** identificadores de domínio novo e comentários em **português**;
  o código legado mistura inglês (`createSubscription`, `plan-limits`). Siga o
  arquivo que você está editando, não uma regra global.
- **Comentários explicam o *porquê*, não o *quê*.** O padrão da casa é comentar
  a decisão e o que aconteceria na alternativa. Mantenha isso: é a razão pela
  qual este repositório é legível depois de meses.
- **Server actions** devolvem `{ ok: boolean; error?: string }`, nunca lançam
  para a UI.
- **`"use client"`** só onde há estado/efeito. `billing.ts` **não** é
  `server-only` justamente porque o cliente importa dele — não inverta essa
  dependência (ver [§9](#9-armadilhas-já-pisadas), item 4).
- **Degradação graciosa:** sem chave de IA, heurística; sem Resend, stub; sem
  Asaas, provedor `manual`. Não transforme integração ausente em erro fatal —
  exceto em segurança, onde a falha é fechada.
- **Verificação:** o padrão é um script `check-*.mts` / `verificar-*.mts` que
  cria dados descartáveis, ataca, imprime `ok`/`FALHOU` e limpa num `finally`.
  Prefira isso a teste unitário para regra de negócio que depende do banco.
- Prettier é o formatador. **Formate só os arquivos que você tocou** — ver
  [§9](#9-armadilhas-já-pisadas), item 5.

---

## 8. Comandos

```bash
npm install
npm run dev              # desenvolvimento
npm run build            # prisma generate && next build
npx tsc --noEmit         # typecheck
npm run lint
npm test                 # Vitest
npm run test:e2e         # Playwright — usa o STAGING e recusa o banco do .env (D58)
npm run db:push          # schema sem migração — RECUSA o banco do .env (produção); use DATABASE_URL=<staging>
# db:migrate / db:deploy / db:studio passam pela mesma guarda (scripts/db-guard.mjs):
# contra produção só com ALLOW_PRODUCTION_DB=1 explícito (deploy/studio).
npm run db:studio
```

Específicos desta etapa:

```bash
npx prisma generate                                   # depois de mexer no schema
psql "$DATABASE_URL" -f prisma/migrations/manual/cartao-antes-do-teste.sql
npx tsx --conditions=react-server --env-file=.env scripts/verificar-cartao.mts  # exige a migração aplicada
```

RLS:

```bash
npx tsx --conditions=react-server --env-file=.env scripts/gen-rls-sql.mts
npx tsx --conditions=react-server --env-file=.env scripts/apply-rls.mts
npx tsx --conditions=react-server --env-file=.env scripts/check-rls.mts
npx tsx --conditions=react-server --env-file=.env scripts/check-rls-app.mts
```

Deploy: push na `main` do remoto `endurance` — a Vercel publica automaticamente.
Leia a pendência 2 antes.

Envs: a tabela completa está no [README](README.md#variáveis-de-ambiente) e o
detalhe de ops no [DEPLOY.md](DEPLOY.md).

---

## 9. Armadilhas já pisadas

Custaram tempo nesta sessão. Não repita.

1. **Extensão do Prisma não pode entrar em `$transaction([...])`.** Em um hook
   `$allOperations`, `query(args)` **já está despachado** — não é um
   `PrismaPromise` preguiçoso, então não se alista numa transação. Sintoma: o
   escopo do RLS silenciosamente não se aplica e `count()` devolve 0. Correção:
   redespachar a operação no cliente `base`.

2. **Redespachar quebra a atomicidade do chamador.** Consequência do item 1: um
   `create` seguido de `throw` **sobreviveu** ao rollback, porque a operação
   saiu da transação de quem chamou. Correção: `orgTx` + `dentroDaTransacao`
   como passagem. Por isso a regra do [§4.8](#4-invariantes-o-que-não-quebrar).

3. **`DB_RLS=on npx tsx ...` como prefixo de ambiente não chega ao processo no
   Windows.** Uma medição inteira foi inválida por isso. Os scripts agora
   definem a variável internamente.

4. **`SubStatus` estava definido duas vezes** (`billing.ts` e
   `billing-provider.ts`). Adicionar `incomplete` a um quebrou o outro. A
   primeira correção — reexportar de `billing-provider.ts` — estava errada: esse
   arquivo é `server-only` e isso arrastaria código de servidor para o bundle do
   cliente. A definição fica em `billing.ts`; o provedor reexporta de lá.

5. **`prettier --write "app/**" "lib/**"` sujou ~323 arquivos** que não tinham
   relação com o trabalho. Não foi revertido porque não era seguro distinguir o
   colateral do trabalho anterior do usuário. Nos diffs daquela época, use
   `git diff -w` para separar mudança real de reformatação. Não rode o
   prettier no repositório inteiro.

6. **Um seletor de Playwright quase criou uma venda real em produção.** O padrão
   `/Pagamento|Finalizar|Cobrar/i` casou com "Finalizar venda" e clicou.
   Verificado depois (40 vendas antes e depois, nenhuma criada) e o clique foi
   removido. **Não automatize navegador contra o banco de produção.**

7. **Cliente Prisma velho depois de editar o schema** dá
   `paymentMethodAt does not exist in type SubscriptionSelect`. Rode
   `npx prisma generate`.

8. **"O `.env` é de desenvolvimento" — não é.** Numa sessão de 07/12 isso foi
   afirmado ao usuário e estava errado: o `.env` local é o banco de produção.
   As consultas feitas naquela sessão foram só de leitura. Confira o host
   (`ep-delicate-queen` = produção, `ep-dark-water` = staging) antes de rodar
   qualquer coisa que escreva.

9. **Pagamento no webhook do Asaas mexe na assinatura.** Qualquer
   `externalReference` que não tenha o prefixo `invoice:` é lida como `orgId`, e
   "active" confirma a assinatura. Cobrança nova no gateway tem de usar
   referência própria (ver `invoice-charge-ref.ts` e D51).

10. **A suíte E2E escrevia em produção.** Até 08/12 o `playwright.config.ts`
    lia o `.env` (produção): cada `npm run test:e2e` criava organizações lá, e o
    teardown apagava as de dono `@e2e.endurance.test`. Agora a suíte carrega
    `.env.staging.local`, recusa o host do `.env` (`tests/e2e/banco-alvo.ts`),
    sobe o próprio servidor na porta 3400 sem reaproveitar um `npm run dev`
    aberto, e zera os tokens de Focus, Mercado Pago e WhatsApp. Ver D58.

11. **Webhook sem sessão e RLS.** Rota que chega sem sessão (webhook, cron)
    não tem empresa no contexto; sob `DB_RLS=on` o client do app devolve vazio,
    sem erro. Descubra a empresa com `prismaAdmin` e trabalhe em `comEscopo`.
    Já pegou o cron de fechamento (D54) e os webhooks de PIX e WhatsApp (D56).

12. **`tsx` e o `server-only`.** Todo `lib/` importa `"server-only"`, que em
    Node puro LANÇA erro. Até 08/12 os scripts funcionavam por acaso: havia um
    `node_modules/server-only` solto, fora do `package.json`, e o `npm audit fix`
    o podou. Agora o pacote é dependência declarada e os scripts rodam com
    `npx tsx --conditions=react-server ...`, que carrega a variante vazia dele.
    Sem a flag: "This module cannot be imported from a Client Component".

13. **Fuso: a produção roda em UTC.** Não use `new Date()` + `setHours(0)` para
    "hoje", nem `toISOString().slice(0, 10)` para mostrar data. Duas convenções
    convivem e não se misturam (`scheduling.ts`, BLOCKERS T5):
    - **hora de parede** — `startsAt` da agenda e vencimentos gravados ao
      meio-dia: compare com `agoraNaAgenda()` / `hojeNaAgenda()`;
    - **instante real** — `createdAt`, `paidAt`, `dataEmissao`: compare com
      `inicioDoDiaReal()` / `inicioDoMesReal()`, formate com
      `dataHoraEmBrasilia()`, e no SQL agrupe com
      `("col" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Sao_Paulo'`.
    Teste que mexe com data roda também com `TZ=UTC` (a CI roda assim).

14. **Build local verde não prova build na Vercel.** O `.vercelignore` tira
    `tests/` do upload, mas o `next build` faz typecheck de todo `.ts` da raiz.
    Em 08/12 o `playwright.config.ts` passou a importar de `tests/e2e/` e o
    deploy falhou (produção ficou na versão anterior, sem queda). Arquivo da
    raiz que importa de pasta ignorada também vai para o `.vercelignore`.
    Para ter certeza, faça o build numa cópia sem os caminhos ignorados.
