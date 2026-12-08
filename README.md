# ENDURANCE

ERP em SaaS **multi-nicho** para pequenos negócios brasileiros. O cliente
descreve o negócio em texto livre ("tenho um mercadinho em Campinas"), a IA
classifica o nicho, extrai os dados e pré-configura os módulos certos — e a
partir daí o espaço já nasce funcionando: PDV, estoque, financeiro, fiscal,
CRM e equipe com permissões granulares.

## Índice

- [Stack](#stack)
- [Funcionalidades](#funcionalidades)
  - [Onboarding com IA](#onboarding-com-ia)
  - [Módulos do ERP (varejo)](#módulos-do-erp-varejo)
  - [Segurança](#segurança)
- [Assinatura: cartão obrigatório antes do teste](#assinatura-cartão-obrigatório-antes-do-teste)
  - [O que mudou e por quê](#o-que-mudou-e-por-quê)
  - [Máquina de estados](#máquina-de-estados)
  - [Fluxo de uso, passo a passo](#fluxo-de-uso-passo-a-passo)
  - [As oito regras e onde cada uma está implementada](#as-oito-regras-e-onde-cada-uma-está-implementada)
  - [Modelo de dados](#modelo-de-dados)
  - [Arquivos alterados e criados](#arquivos-alterados-e-criados)
  - [Proteções contra cobrança duplicada ou antecipada](#proteções-contra-cobrança-duplicada-ou-antecipada)
  - [Cartão e escopo de PCI-DSS](#cartão-e-escopo-de-pci-dss)
  - [Migração do banco](#migração-do-banco)
  - [Como testar](#como-testar)
  - [Limitações conhecidas e pendências](#limitações-conhecidas-e-pendências)
- [Isolamento multi-empresa no banco (RLS)](#isolamento-multi-empresa-no-banco-rls)
- [Rodando localmente](#rodando-localmente)
- [Variáveis de ambiente](#variáveis-de-ambiente)
- [Scripts](#scripts)
- [Como a IA é chamada (e o caching validado)](#como-a-ia-é-chamada-e-o-caching-validado)
- [Solução de problemas](#solução-de-problemas)

## Stack

- **Next.js 15** (App Router) + **React 19** + **TypeScript**
- **Tailwind CSS** (tema escuro, paleta ardósia + esmeralda)
- **Prisma 6** + **PostgreSQL** (testado com Neon; qualquer Postgres serve)
- Sessões **JWT** em cookie httpOnly (`jose`) + senhas com **bcrypt**
- IA: **Claude API** (`claude-opus-4-8`, saída estruturada + prompt caching)
  ou **Google Gemini** (tier gratuito) — com modo offline sem nenhuma chave
- Cobrança: **Asaas** (REST v3) atrás de uma interface de provedor

## Funcionalidades

### Onboarding com IA

`POST /api/onboarding` recebe `{ description }` e devolve um
[`OnboardingResult`](lib/endurance/types.ts): nicho classificado (+ confiança),
dados extraídos (nome, cidade, UF, segmento) e os módulos a ativar. A lógica
está em [`lib/endurance/onboarding.ts`](lib/endurance/onboarding.ts) e a fonte
da verdade de nichos/módulos em [`lib/endurance/catalog.ts`](lib/endurance/catalog.ts).

Nichos do MVP: **Mercado/Varejo** (foco), **Academia**, **Cabeleireiro/Salão**
e **Nutricionista**. Cada um liga um conjunto próprio de módulos sobre o núcleo
comum (financeiro, CRM, relatórios, equipe, notificações, importação).

### Módulos do ERP (varejo)

- **PDV** — carrinho com leitor de código de barras, desconto, split de
  pagamento (dinheiro/crédito/débito/pix), troco registrado, cliente vinculado
  e sugestões de venda cruzada por IA. Venda idempotente (token) e atômica:
  baixa condicional de estoque + recebíveis na mesma transação.
- **Caixa** — multi-caixa por operador: abertura com fundo de troco,
  suprimento/sangria, fechamento com conferência (esperado × contado).
- **Produtos / Estoque / Precificação** — cadastro, ajustes de estoque,
  análise de margem com conselhos de IA e simulador de preços.
- **Financeiro** — contas a pagar/receber; recebíveis gerados automaticamente
  pelas vendas (crédito vira conta a receber com D+30).
- **Fiscal** — emissão e cancelamento de **NFC-e** e **NF-e** (simulado,
  com DANFE/QR code) a partir das vendas.
- **Clientes (CRM)** — segmentação automática (ativo/em risco/inativo),
  previsão de recompra, campanhas sugeridas por IA e edição cadastral.
- **Fornecedores & Compras** — pedidos de compra com recebimento que
  alimenta o estoque.
- **Relatórios** — KPIs, gráficos e insights de vendas/estoque/CRM/preços
  gerados por IA (com fallback heurístico sem chave).
- **Equipe (RBAC granular)** — perfis pré-configurados (Administrador,
  Gerente, Financeiro, Estoque, Caixa, Vendedor, Operador) sobre um catálogo
  de permissões ([`lib/endurance/permissions.ts`](lib/endurance/permissions.ts)),
  com bloqueio de usuários e trilha de auditoria.
- **Assistente IA (Mr. Chippy)** — widget de chat com contexto do negócio em
  todas as telas do espaço; consulta o banco da empresa por ferramentas e
  responde com widget estruturado (KPI, tabela, lista, gráfico).
- **Importação em massa** — produtos/clientes via CSV e XML de NF-e.

### Segurança

- Toda server action **mutante** abre com `requirePermission(...)`
  ([`lib/auth.ts`](lib/auth.ts)) — a UI esconder um botão não é autorização.
- Autorização relida do banco a cada request (bloqueio vale na hora);
  isolamento multi-tenant por `organizationId` em todas as consultas, com
  reforço opcional no próprio banco via [RLS](#isolamento-multi-empresa-no-banco-rls).
- **Rate limit** no login (por IP e por e-mail, só falhas), no cadastro e nas
  tentativas de cartão ([`lib/rate-limit.ts`](lib/rate-limit.ts)).
- **Security headers** globais (CSP frame-ancestors, HSTS, nosniff etc.)
  em [`next.config.mjs`](next.config.mjs).
- Webhooks **falham fechados** em produção quando o segredo não está definido.

## Assinatura: cartão obrigatório antes do teste

> Status: **implementado, com `tsc --noEmit` e `next build` passando. A migração
> do banco ainda NÃO foi aplicada** e a tokenização do cartão no Asaas **não foi
> confirmada contra a documentação oficial** — ver
> [Limitações conhecidas e pendências](#limitações-conhecidas-e-pendências).

O cliente precisa cadastrar um cartão de crédito **antes** de começar a usar o
sistema. A partir do cadastro do cartão correm **7 dias gratuitos**; nada é
cobrado nesse período; a primeira cobrança acontece no fim dele; e cancelar
durante o teste significa **não pagar nada**.

### O que mudou e por quê

O fluxo anterior era o inverso do desejado, em três pontos:

1. **A cobrança era imediata.** Em
   [`lib/endurance/billing-providers/asaas.ts`](lib/endurance/billing-providers/asaas.ts),
   a assinatura era criada com `nextDueDate: todayISO()` — a primeira cobrança
   saía no ato. E `billingType: "UNDEFINED"` deixava o cliente escolher Pix ou
   boleto, o que impede cobrar automaticamente depois. Agora existe
   `dueDateISO(dias)` e a assinatura nasce com o primeiro vencimento em **D+7**;
   com cartão tokenizado, `billingType` é fixado em `CREDIT_CARD`.
2. **O teste começava sem meio de pagamento.** `createWorkspace` criava a
   assinatura em `trialing` com `trialEndsAt` já preenchido. Agora cria em
   `incomplete` com `trialEndsAt: null` — a conta existe, mas nenhum prazo está
   correndo.
3. **O fim do teste virava bloqueio, não cobrança.** O cron marcava
   `trialing → past_due` e o cliente tinha de ir pagar na mão. Agora, com
   cartão, quem decide o fim do teste é o gateway: ele cobra no vencimento e o
   webhook promove para `active`.

Além disso, `TRIAL_DAYS` foi de **14 para 7**. O código dizia 14 enquanto a
página de planos e os Termos diziam 7; as duas verdades agora são uma.

### Máquina de estados

```
            createWorkspace                iniciarTesteComCartao
 (nada) ──────────────────────▶ incomplete ─────────────────────▶ trialing
                                    │                                │
                    uso bloqueado ──┘                                │
                                                                     │
                          ┌──────────────────────────────────────────┤
                          │                                          │
        cobrança aprovada │ (webhook do gateway, D+7)                │ cancelarDuranteTeste
                          ▼                                          ▼
                       active                                    canceled
                          │                                (sem cobrança nenhuma)
       cobrança recusada  │
                          ▼
                       past_due  ──▶ carência ──▶ bloqueio
```

`incomplete` é um estado **local**: o gateway nunca o devolve — `mapAsaasEvent`
só produz `trialing`, `active`, `past_due` e `canceled`.

Contas que já estavam em `trialing` **sem** cartão quando a regra mudou não são
tocadas: seguem até o fim e continuam sendo encerradas pelo cron, como sempre.
É o mesmo princípio do `legacyFullAccess` que o schema já usava — regra nova
vale para contrato novo.

### Fluxo de uso, passo a passo

1. O cliente se cadastra e o espaço é criado. A assinatura nasce em
   `incomplete`; `trialEndsAt` é `null`.
2. Qualquer ação sensível é recusada por `assertSubscriptionActive` com a
   mensagem *"Cadastre um cartão para iniciar seus 7 dias gratuitos."*
3. Em `/espaco/{slug}/assinatura`, a tela inteira vira o cadastro do cartão
   ([`cartao-card.tsx`](app/espaco/[slug]/assinatura/cartao-card.tsx)). O
   catálogo de planos não aparece — oferecer escolha antes do passo obrigatório
   faria o cliente escolher um plano que ainda não pode contratar.
4. Antes do formulário, as informações obrigatórias, juntas e visíveis:
   - **7 dias gratuitos** com o plano completo;
   - o cartão é **necessário para iniciar**, mas **nada é cobrado agora**;
   - a **data exata** da primeira cobrança;
   - o **valor** mensal a partir dessa data;
   - e o reforço: *"Cancele antes de {data} e você não paga nada."*
5. Ao enviar: o cartão é tokenizado no gateway → a assinatura é criada com
   vencimento em D+7 → só então o banco local grava `trialing`, `trialEndsAt`,
   `paymentMethodAt`, `firstChargeAt`, bandeira e últimos 4 dígitos.
6. Durante os 7 dias o acesso é o do plano completo e nada é cobrado.
7. No dia 7 o gateway cobra o cartão e o webhook
   (`POST /api/billing/webhook`) promove a assinatura para `active` — ou para
   `past_due`, se o cartão recusar, o que abre a carência e dispara o e-mail de
   dunning.
8. Se o cliente cancelar antes, `cancelarDuranteTeste` cancela **no gateway**
   e só depois marca `canceled` aqui, limpando `trialEndsAt` e `firstChargeAt`.

### As oito regras e onde cada uma está implementada

| # | Regra | Onde |
| --- | --- | --- |
| 1 | Cartão obrigatório para ativar a conta e iniciar o teste | `workspace.ts` cria em `incomplete`; `plan-limits.ts` bloqueia; `assinatura/page.tsx` força a tela do cartão |
| 2 | Após o cartão, 7 dias gratuitos | `TRIAL_DAYS = 7` e `primeiraCobrancaEm()` em `billing.ts`; `trial-cartao.ts` grava o prazo |
| 3 | Nenhuma cobrança durante os 7 dias | `asaas.ts`: `nextDueDate = dueDateISO(trialDays)` |
| 4 | Cobrança só depois dos 7 dias | idem — o vencimento é D+7 e o gateway cobra sozinho |
| 5 | Cancelar no teste ⇒ nenhuma cobrança | `cancelarDuranteTeste()`, que **recusa** se o gateway recusar |
| 6 | Informar cartão exigido, 7 dias grátis, data e valor da 1ª cobrança | `cartao-card.tsx` (bloco acima do formulário) + `TRIAL_CARD.features` |
| 7 | Sem cobrança duplicada ou antecipada | ver [proteções](#proteções-contra-cobrança-duplicada-ou-antecipada) |
| 8 | Preservar o resto do fluxo | troca de plano de cliente pagante continua no caminho antigo: `trialDays` ausente ⇒ cobra hoje, como antes |

### Modelo de dados

Quatro colunas novas em `Subscription`, todas anuláveis ou com padrão, e uma
mudança de `DEFAULT`:

| Campo | Tipo | Para quê |
| --- | --- | --- |
| `status` | `String` | `DEFAULT` passa de `'trialing'` para `'incomplete'`; valores: `incomplete \| trialing \| active \| past_due \| canceled` |
| `paymentMethodAt` | `DateTime?` | quando o cartão entrou. É **este** campo, e não o status, que responde "tem meio de pagamento?" — o status muda ao longo do ciclo de vida, este não |
| `cardBrand` | `String` (`''`) | bandeira, só para exibir |
| `cardLast4` | `String` (`''`) | últimos 4 dígitos, só para exibir |
| `firstChargeAt` | `DateTime?` | data da primeira cobrança **como o gateway a agendou** |

O número do cartão, CVV e validade **nunca são persistidos** — vão direto para
a tokenização e o que volta é só um token guardado no gateway.

`firstChargeAt` vem do gateway quando ele informa, e não do nosso cálculo: usar
sempre a nossa conta arriscaria mostrar ao cliente uma data diferente daquela em
que ele será cobrado, por fuso ou por regra de dia útil.

### Arquivos alterados e criados

Criados:

| Arquivo | O que é |
| --- | --- |
| [`lib/endurance/trial-cartao.ts`](lib/endurance/trial-cartao.ts) | `iniciarTesteComCartao()` e `cancelarDuranteTeste()` — o núcleo do fluxo |
| [`app/espaco/[slug]/assinatura/cartao-card.tsx`](app/espaco/[slug]/assinatura/cartao-card.tsx) | formulário do cartão com as divulgações obrigatórias |
| `prisma/migrations/manual/cartao-antes-do-teste.sql` | migração aditiva, com o rollback documentado no cabeçalho |
| [`scripts/verificar-cartao.mts`](scripts/verificar-cartao.mts) | verificador da máquina de estados em empresa descartável |

Alterados:

| Arquivo | Mudança |
| --- | --- |
| `prisma/schema.prisma` | as quatro colunas e o novo `DEFAULT` de `status` |
| `lib/endurance/billing.ts` | `TRIAL_DAYS = 7`; `SubStatus` ganha `incomplete` e passa a ser **definição única**; `primeiraCobrancaEm()`, `formatarData()`; `STATUS_LABEL.incomplete = "Aguardando cartão"`; `BillingView` ganha `temCartao`, `cardBrand`, `cardLast4`, `primeiraCobrancaEm`; textos do card do teste trocam "sem cartão" por "cartão necessário para começar" |
| `lib/endurance/billing-provider.ts` | `CreateSubscriptionInput` ganha `trialDays?` e `cardToken?`; `CreateSubscriptionResult` ganha `firstChargeAt?`; novos `CardInput` e `TokenizeResult`; `tokenizeCard()` na interface; `SubStatus` passa a ser reexportado de `billing.ts` |
| `lib/endurance/billing-providers/asaas.ts` | `dueDateISO(dias)` no lugar de `todayISO()`; `billingType: CREDIT_CARD` + `creditCardToken` quando há cartão; `firstChargeAt` no retorno; `tokenizeCard()`; a busca do `invoiceUrl` é pulada no caminho com cartão (não há fatura para pagar agora) |
| `lib/endurance/billing-providers/manual.ts` | `tokenizeCard()` que **recusa** explicitamente — um token falso viraria assinatura que nunca cobra |
| `lib/endurance/billing-service.ts` | `loadBilling` expõe os campos novos ao cliente |
| `lib/endurance/workspace.ts` | assinatura nasce `incomplete` com `trialEndsAt: null` |
| `lib/endurance/plan-limits.ts` | `PlanContext` ganha `temCartao` e `primeiraCobrancaEm`; `assertSubscriptionActive` bloqueia `incomplete` **antes** dos outros estados |
| `app/espaco/[slug]/assinatura/page.tsx` | `status === "incomplete"` ⇒ só o `CartaoCard` |
| `app/espaco/[slug]/assinatura/billing-actions.ts` | nova `iniciarTesteComCartaoAction` (com rate limit e `remoteIp` do servidor); `cancelSubscriptionAction` roteia `trialing` para `cancelarDuranteTeste` |
| `app/api/cron/expire-trials/route.ts` | filtro ganha `paymentMethodAt: null` |

> **Nota sobre o diff.** Uma execução de `prettier --write` alcançou mais
> arquivos do que os tocados por este trabalho. Boa parte do diff em `app/` e
> `lib/` é **só reformatação** (quebra de linha, parênteses) — `git diff -w`
> mostra apenas as mudanças de comportamento. Em particular,
> `app/onboarding/signup-client.tsx`, `billing-client.tsx` e
> `billing-document-card.tsx` aparecem modificados mas **não** tiveram mudança
> de comportamento nesta etapa.

### Proteções contra cobrança duplicada ou antecipada

- **Ordem deliberada** em `iniciarTesteComCartao`: tokeniza → cria no gateway →
  grava aqui. Invertendo os dois últimos, uma falha do gateway deixaria uma
  conta em teste **sem** assinatura lá: o cliente usaria 7 dias e nunca seria
  cobrado, e o erro só apareceria no fechamento do mês.
- **Guarda de repetição**: se `paymentMethodAt` já existe, a função recusa.
  Duplo clique ou reenvio de formulário não cria uma segunda assinatura — que
  seriam duas cobranças no dia 7.
- **Rate limit** de 5 tentativas por empresa a cada 15 minutos. Sem ele, o
  endpoint viraria um testador de cartões roubados.
- **`remoteIp` é preenchido no servidor** (`clientIp()`), não aceito do
  cliente — o gateway o usa para análise de fraude e aceitá-lo do navegador
  permitiria forjá-lo.
- **O cron não alcança teste com cartão** (`paymentMethodAt: null` no `where`).
  Sem esse filtro, o cliente seria bloqueado no dia 7 mesmo com a cobrança
  aprovada, e cron e webhook correriam para decidir quem ganha.
- **Idempotência do webhook** preservada: a promoção de plano continua passando
  por `pendingPlan` em `applyGatewayEvent`, e o `externalReference` resolve a
  empresa. Um reenvio do mesmo evento não gera efeito novo.
- **Cancelamento no teste falha fechado**: se o gateway recusar o cancelamento,
  a operação é recusada ao cliente em vez de marcar "cancelado" aqui e deixar a
  cobrança agendada lá.

### Cartão e escopo de PCI-DSS

`tokenizeCard()` é o **único** ponto do sistema que toca no número do cartão, e
está isolado atrás da interface do provedor de propósito. Hoje a chamada sai do
servidor. Se o Asaas oferecer tokenização pelo **navegador**, basta trocar quem
chama `tokenizeCard`: o número deixa de passar por este servidor e o escopo cai
de **SAQ D** para **SAQ A-EP**. De `createSubscription` em diante o fluxo já
trabalha apenas com `cardToken`, então nada mais muda.

### Migração do banco

A migração é **aditiva e reversível**: só acrescenta colunas (anuláveis ou com
padrão) e muda um `DEFAULT`. Nenhuma linha existente é reescrita.

```bash
psql "$DATABASE_URL" -f prisma/migrations/manual/cartao-antes-do-teste.sql
```

**Ordem importa.** O `DEFAULT 'incomplete'` passa a valer no instante em que a
migração roda. Se ela for aplicada muito antes do deploy, cadastros novos
nascerão em `incomplete` com o código antigo no ar — que não conhece esse estado
e os deixaria passar. **Aplique a migração junto do deploy**, ou separe o
`ALTER COLUMN "status" SET DEFAULT` das adições de coluna e rode essa parte só
na hora do deploy.

Rollback, também no cabeçalho do arquivo:

```sql
ALTER TABLE "Subscription"
  DROP COLUMN "cardBrand", DROP COLUMN "cardLast4",
  DROP COLUMN "firstChargeAt", DROP COLUMN "paymentMethodAt",
  ALTER COLUMN "status" SET DEFAULT 'trialing';
```

### Como testar

```bash
npx prisma generate
npx tsc --noEmit
npx next build
npx tsx --conditions=react-server --env-file=.env scripts/verificar-cartao.mts
```

Os três primeiros passam. O último **exige a migração aplicada**.

O verificador cria uma empresa descartável, percorre os estados e a remove num
`finally`. Ele prova o que nenhum typecheck prova:

- conta nova nasce **sem** teste e **sem** cartão;
- o uso fica bloqueado até o cartão entrar, com mensagem que diz o que fazer;
- `cancelarDuranteTeste` recusa conta que não está em teste;
- com cartão, o uso é liberado;
- o cron **não** alcança teste com cartão;
- o cron **ainda** alcança teste sem cartão (contas anteriores à regra).

Saída esperada (resumida):

```
TRIAL_DAYS = 7

── conta recém-criada ──
  ok     nasce em incomplete :: Aguardando cartão
  ok     sem prazo de teste correndo
  ok     sem cartão
  ok     uso bloqueado sem cartão :: Cadastre um cartão para iniciar seus 7 dias gratuitos.
...
Tudo certo.
[limpeza] empresa de teste removida
```

Para exercitar o caminho real de ponta a ponta é preciso o **sandbox do Asaas**
(`ASAAS_ENV=sandbox` + chave de sandbox) e os números de cartão de teste que o
próprio gateway publica. Sem `ASAAS_API_KEY`, o provedor resolvido é o `manual`
e `tokenizeCard` recusa de propósito.

### Limitações conhecidas e pendências

- **A migração não foi aplicada.** `DATABASE_URL` aponta para produção, e isso
  é decisão de quem opera. Enquanto não rodar, `verificar-cartao.mts` falha com
  `The column cardBrand does not exist in the current database`.
- **A tokenização no Asaas não foi confirmada.** `/creditCard/tokenize` com
  `creditCard` + `creditCardHolderInfo` segue o padrão da API v3, mas **não foi
  verificada contra a documentação oficial**. Está marcado no código. Conferir
  antes de produção.
- **O onboarding não leva à tela do cartão.** O passo do cartão existe só em
  `/espaco/{slug}/assinatura`; o cadastro (`app/onboarding/`) ainda deixa o
  cliente numa conta `incomplete` sem conduzi-lo até lá. É o que falta para o
  fluxo ficar contínuo.
- **A tela de assinatura ainda não exibe o cartão cadastrado.** Os campos
  `temCartao`, `cardBrand`, `cardLast4` e `primeiraCobrancaEm` já chegam ao
  cliente via `BillingView`, mas `billing-client.tsx` ainda não os mostra.
- **Nada foi commitado** na branch `cartao-antes-do-teste`.
- O e-mail de boas-vindas e os Termos não foram revisados para a nova regra.

## Isolamento multi-empresa no banco (RLS)

Commit `cee4c19`, branch `rls-isolamento-multiempresa`. **Desligado por
padrão** — a proteção da aplicação por `organizationId` continua sendo a que
vale hoje; o RLS é uma segunda camada, no banco.

- **76 políticas** em `prisma/rls/001-org-isolation.sql`, geradas do DMMF do
  Prisma por `scripts/gen-rls-sql.mts` com resolução de pai por ponto fixo.
  `ENABLE` + `FORCE ROW LEVEL SECURITY`, com `USING` e `WITH CHECK`.
- O escopo é `current_setting('app.org_id', true)`, definido por
  `set_config(..., is_local = true)` — **dentro da transação**, porque o Neon
  com `-pooler` (PgBouncer em modo transação) não preserva `SET` de sessão.
- [`lib/db-rls.ts`](lib/db-rls.ts) mantém o escopo da request num
  `AsyncLocalStorage`; [`lib/db.ts`](lib/db.ts) tem a extensão `escopoRls` e o
  helper `orgTx(orgId, fn)`, usado nos pontos que abrem transação.
- O papel da aplicação precisa **não** ter `BYPASSRLS` — com ele, as políticas
  são um enfeite. Daí `DATABASE_URL_RLS`, com um papel restrito.
- Dois verificadores: `scripts/check-rls.mts` (ataques no nível do SQL) e
  `scripts/check-rls-app.mts` (isolamento no nível da aplicação, incluindo
  regressão de rollback).
- `PasswordResetToken` e `EmailVerifyToken` ficam fora por projeto: são
  consultados antes de existir sessão, logo antes de existir escopo.

Ligar é uma variável: `DB_RLS=on` (e então `DATABASE_URL_RLS` é obrigatória —
o boot falha sem ela). **Ainda falta uma passagem manual em staging** sobre
PDV, importação de nota e contagem de estoque antes de ligar em produção, e
`DATABASE_URL_RLS` precisa ir para os secrets da Vercel.

## Rodando localmente

```bash
npm install
cp .env.example .env
npm run db:push
npm run dev
```

Preencha `DATABASE_URL` e `AUTH_SECRET` no `.env` — são os dois obrigatórios.
As chaves de IA são opcionais: sem nenhuma, o onboarding usa um classificador
por palavras-chave e os painéis de IA caem em heurísticas.

## Variáveis de ambiente

Obrigatórias: `DATABASE_URL`, `AUTH_SECRET`.

| Variável | Para quê |
| --- | --- |
| `GEMINI_API_KEY` | Google Gemini (tier gratuito) — tem prioridade |
| `ANTHROPIC_API_KEY` | Claude (`claude-opus-4-8`) |
| `AI_PROVIDER` | força `gemini` ou `anthropic` (opcional) |
| `ASAAS_API_KEY` | chave do gateway de cobrança; ausente ⇒ provedor `manual` |
| `ASAAS_API_KEY_B64` | alternativa em base64, para ambientes que não aceitam a chave crua |
| `ASAAS_ENV` | `sandbox` ou `production` |
| `ASAAS_WEBHOOK_TOKEN` | valida `POST /api/billing/webhook`; **ausente em produção ⇒ webhook bloqueado** |
| `CRON_SECRET` | autoriza as rotas de cron (`/api/cron/*`) |
| `DB_RLS` | `on` liga o RLS no banco |
| `DATABASE_URL_RLS` | conexão com papel **sem** `BYPASSRLS`; obrigatória quando `DB_RLS=on` |

`npm run check:ai` testa a configuração de IA pela linha de comando.

## Scripts

| Script | O que faz |
| --- | --- |
| `npm run dev` | servidor de desenvolvimento |
| `npm run build` | `prisma generate` + build de produção |
| `npm run start` | serve o build |
| `npm run lint` | ESLint |
| `npm test` | Vitest |
| `npm run test:e2e` | Playwright |
| `npm run db:push` | sincroniza o schema Prisma com o banco |
| `npm run db:migrate` | `prisma migrate dev` |
| `npm run db:deploy` | `prisma migrate deploy` |
| `npm run db:studio` | Prisma Studio (GUI do banco) |
| `npm run check:ai` | smoke test do provedor de IA |

Scripts avulsos, via `npx tsx --conditions=react-server --env-file=.env`:

| Script | O que faz |
| --- | --- |
| `scripts/verificar-cartao.mts` | verifica a máquina de estados do teste com cartão |
| `scripts/apply-rls.mts` | aplica as políticas de RLS |
| `scripts/check-rls.mts` | ataques de isolamento no nível do SQL |
| `scripts/check-rls-app.mts` | isolamento no nível da aplicação |
| `scripts/gen-rls-sql.mts` | gera o SQL das políticas a partir do DMMF |
| `scripts/demo-ajustar.mts` | ajusta os dados de demonstração (`--desfazer` reverte, via `scripts/demo-backup.json`) |

CI no GitHub Actions ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)):
typecheck + lint + build em todo push/PR para `main`.

## Como a IA é chamada (e o caching validado)

No provedor Anthropic, o catálogo + regras (estáveis) ficam no _system prompt_
com `cache_control: {type: "ephemeral"}`; a descrição do cliente (volátil) vai
no turno do usuário, depois do ponto de cache. A saída é restrita por JSON
Schema, então a IA só liga módulos que existem no catálogo.

Cada chamada loga o `usage` retornado pela API para validar o caching em
produção:

```
[onboarding:anthropic] usage: input=214 cache_write=1893 cache_read=0 output=187   ← 1ª chamada (grava o cache)
[onboarding:anthropic] usage: input=214 cache_write=0 cache_read=1893 output=190   ← seguintes (lê o cache, ~10% do custo)
```

`cache_read` sempre `0`? Ou o prefixo está abaixo do mínimo cacheável do
modelo, ou algo volátil entrou no system prompt e invalidou o prefixo.

## Solução de problemas

| Sintoma | Causa provável | O que fazer |
| --- | --- | --- |
| `The column cardBrand does not exist in the current database` | a migração do cartão não foi aplicada | rode o `psql` da seção [Migração do banco](#migração-do-banco) |
| `paymentMethodAt does not exist in type SubscriptionSelect` | cliente Prisma velho depois de editar o schema | `npx prisma generate` |
| `Gateway de cobrança não configurado.` ao cadastrar cartão | `ASAAS_API_KEY` ausente ⇒ provedor `manual`, que recusa tokenizar | configure a chave (sandbox serve) |
| Cliente com cobrança aprovada bloqueado no dia 7 | falta `paymentMethodAt: null` no `where` do cron | ver `app/api/cron/expire-trials/route.ts` |
| Webhook de cobrança devolvendo 401 em produção | `ASAAS_WEBHOOK_TOKEN` não definido — é falha fechada de propósito | defina a variável |
| Data da 1ª cobrança na tela diferente da cobrada | a tela pré-cartão calcula localmente; depois vale `firstChargeAt` do gateway | comportamento esperado; a do gateway é a que vale |
| Boot falha com erro sobre `DATABASE_URL_RLS` | `DB_RLS=on` sem a conexão restrita | defina `DATABASE_URL_RLS` ou volte `DB_RLS` para desligado |
| Consultas vazias com `DB_RLS=on` | request sem escopo de empresa | a operação precisa rodar dentro de `comEscopo`/`orgTx` |
| `cache_read` sempre 0 nos logs de IA | prefixo curto ou conteúdo volátil no system prompt | ver a seção de caching acima |

## Testando o onboarding direto

```bash
curl -s http://localhost:3000/api/onboarding \
  -H "Content-Type: application/json" \
  -d '{"description":"Tenho um mercadinho de bairro em Campinas, SP."}'
```
