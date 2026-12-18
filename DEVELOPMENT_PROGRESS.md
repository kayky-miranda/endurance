# Progresso — reestruturação comercial

Histórico de execução. Para retomar: leia o "Estado atual" e siga a primeira
linha ⬜ de `DEVELOPMENT_PLAN.md`.

## Estado atual

Atualizado em 08/12/2026.

- **Branch:** `main` (remoto `endurance`). Push na `main` = deploy em produção.
- **Último commit:** ver `git log -1`. Commits locais à frente do remoto
  aguardam autorização de deploy — `git log endurance/main..HEAD`.
- **Baseline verde:** 1182 testes unitários (verdes em BRT e em UTC), typecheck limpo,
  lint só com avisos antigos, build ok; E2E (Playwright, staging + sandbox
  do Asaas) — ver a última entrada do histórico
- **Produção:** em dia desde 08/12 — banco migrado (`migrate status` limpo) e
  código `f01baae` no ar. Regra para o próximo deploy: migrar ANTES do push
  (DEPLOY §7).
- **Do plano, resta:**
  - 1.9 — pronta e verificada no sandbox; produção aguarda publicar + migrar +
    ligar `BILLING_CHARGE_INVOICES` (B9) e as regras comerciais C4
  - 1.11 — a verificação do bucket agora roda no app (cron `storage-check`);
    falta publicar e ler o resultado (B5, D55)
  - 1.13 — rodar o ensaio de restore (consome recurso no Neon; autorização, B8)
- **Bancos:** `.env` = **PRODUÇÃO** (`ep-delicate-queen`). Staging =
  `.env.staging.local` (`ep-dark-water`). Scripts que escrevem rodam com
  `--env-file=.env.staging.local`. Prisma CLI carrega o `.env` sozinho: para o
  staging, passe `DATABASE_URL=...` no processo e confira o host no
  `migrate status` antes do `deploy`.

## Histórico

### 06/12 · Fase 0 — situação comercial dos módulos ✅
`2ebf543`

Catálogo passou a ter `availability`. 13 módulos sem tela marcados
`em_desenvolvimento`, Marketing `indisponivel`. `activeModuleIds` passou a
ignorar módulo não-ativável **mesmo quando explicitamente ligado** — era o caso
do Marketing, ligado em todas as contas enquanto a renderização não funcionava.
Rota de geração devolve 503 antes de debitar crédito, e o caminho de falha
estorna.

4 testes existentes quebraram (afirmavam que todo módulo do núcleo está ativo).
Atualizados preservando a intenção: núcleo **ativável**.

### 06/12 · 1.1 Motor de preço ✅
`d3fd950` · `lib/endurance/billing-engine.ts` · 21 testes

Aritmética pura em centavos inteiros, percentual em base points,
arredondamento meio-para-cima num único ponto. Os **oito casos financeiros de
referência** do escopo passam como teste.

Decisão registrada: teto limita a assinatura, não a fatura (D2).

### 06/12 · 1.2 Catálogo versionado ✅
`d3fd950` · `Plan` + `PlanVersion` + `plan-store.ts` · 12 testes

Migração `20261206220000_catalogo_comercial_versionado`, inteiramente aditiva.
Semeado no staging: Flex, Growth, Scale ativos; Professional, Business,
Enterprise como `legacy`. Idempotente (segunda execução não altera nada). As 4
assinaturas do staging seguem com `planVersionId` nulo, lendo o catálogo
TypeScript — nenhum contrato mudou de preço.

**Achado:** `asPlanId` normaliza plano desconhecido para `"starter"` (R$ 0).
Defensivo para acesso, perigoso para cobrança. A via de cobrança passou a
buscar por id exato (D5).

### 06/12 · 1.3 Medição de uso ✅
`5d54a0b` · `lib/endurance/usage-metering.ts` · 14 testes

Base `Sale.total`, janela do ciclo da assinatura, dedução de nota cancelada
pela data do cancelamento (D6). Dois índices novos para a agregação por
período.

Conferido contra o staging: 42 vendas = R$ 1.935,28, idêntico à soma por SQL
independente; no Flex do banco dá R$ 149,90 + R$ 9,68. Dedução provada com dado
real (nota de R$ 8,50 cancelada, medida, estado restaurado).

**Erro cometido e corrigido:** a primeira versão de `scripts/check-medicao.mts`
usava `FROM "Sale"` sem qualificar o schema e lia `public."Sale"` (vazia),
reportando "confere" entre dois zeros. O produto já fazia certo via
`lib/endurance/sql.ts`; o defeito era do verificador (D10).

### 06/12 · 1.4 Fechamento de ciclo ✅
`lib/endurance/cycle-close.ts` · 29 testes · `app/api/cron/close-cycles`

Fatura detalhada em linhas (`InvoiceLine`), idempotente pelo índice único
(organizationId, cycleKey), com crédito transportado entre ciclos. Emite
`pendente` e **não cobra** — quem fala com o gateway é o serviço de cobrança.
Cron diário às 05:00 UTC, depois do `expire-trials`.

Verificado ponta a ponta contra o staging (`scripts/check-fechamento.mts`,
que fotografa o estado e restaura tudo): fatura de R$ 171,76 com três linhas
(assinatura + 0,5% de R$ 1.871,38 + 50 documentos excedentes), soma das linhas
igual ao total, `amount` em sincronia, versão de plano gravada.

**Três achados, dois deles bugs de verdade:**

1. `forcar: true` encadeava fechamentos — duas forçadas seguidas cobravam dois
   ciclos. O `forcar` agora nomeia o ciclo (D12). Era invisível nos testes
   unitários e só apareceu contra o banco real.
2. O número de fatura por `count()+1` não converge quando há lacuna na
   sequência: cinco tentativas, cinco colisões, exceção. Passou a derivar do
   maior número emitido (D13). O mesmo padrão continua em
   `billing-service.ts` — registrado como T1 em `BLOCKERS.md`.
3. O cron fechar ciclos sucessivos de uma assinatura atrasada **não** é bug: é
   recuperação de atraso, um ciclo por execução (D14). A afirmação errada era
   a minha, no verificador.

Também corrigido: a primeira versão do verificador limpava só a fatura do
próprio `cycleKey` e deixou uma órfã no staging quando o teste encontrou o
bug 1. Agora fotografa os ids antes e remove tudo que criou; a órfã foi
removida.

### 06/12 · 1.5 Franquia fiscal e pool do fornecedor ✅
`lib/endurance/fiscal-supplier.ts` · 21 testes · `FiscalSupplierContract`

O custo fiscal não existia em lugar nenhum do sistema — a margem só aparecia em
planilha, quando aparecia. Agora o contrato do fornecedor é dado, e o pool
global é medido separadamente da franquia individual.

A distinção que o módulo existe para impedir que se perca: a franquia do PLANO
é individual e estourá-la gera receita; a do FORNECEDOR é compartilhada por
todos e estourá-la gera custo. Dá para pagar excedente ao fornecedor num ciclo
em que nenhum cliente estourou o dele — há teste para isso.

- Custo do excedente em **milésimos de centavo**: R$ 0,125 = 12500. Em centavos
  inteiros, 12,5 arredondaria, e em 10.000 documentos isso é R$ 50 de erro por
  ciclo na nossa conta.
- `contratado: false` marca linha de REFERÊNCIA (tabela pública) e o relatório
  passa a dizer "custo projetado" em vez de "custo". O plano no Focus ainda não
  foi contratado (B2).
- Trava de configuração: `planosComExcedenteDeficitario` acusa plano vigente
  que cobre excedente abaixo do dobro do custo. Um reajuste no fornecedor torna
  deficitário um preço que era saudável, e nada avisaria.
- Alerta de pool a 80%, porque a única ação disponível (subir de plano no
  fornecedor) leva tempo.

A trava do seed deixou de usar constante no script e passa a derivar do contrato
semeado.

Conferido no staging: contrato semeado, pool em 0% (zero documentos reais —
emissão em produção está desligada em todas as empresas, B2), trava de preço
aprovando os seis planos.

### 06/12 · 1.6 Franquias unificadas na versão do plano ✅
`entitlementsDaOrganizacao` · 10 testes

O defeito era silencioso: a **fatura** já usava a versão de plano contratada,
mas as **cotas** liam o catálogo TypeScript pelo nome do plano
(`planAiCredits(ctx.plan)`, `planFiscalDocs(ctx.plan)`). Era possível cobrar
pela franquia de uma versão e limitar pela de outra — e como os números
coincidiam nos planos legados, nada apareceria até alguém vender um plano com
franquia diferente. Que é exatamente o que os planos novos são.

Agora há um ponto único (`entitlementsDaOrganizacao`) por onde passam:
créditos de IA, documentos fiscais, preço do excedente e assentos. O catálogo
TypeScript continua como degrau de trás para contrato sem versão.

Três consertos no caminho:
- O **preço do excedente na tela** vinha da constante `FISCAL_DOC_OVERAGE`
  enquanto a fatura cobraria o da versão. A tela mentiria por desatenção. Agora
  `FiscalDocBalance.overageUnitAmount` carrega o preço real.
- `registrarDocumentoFiscal` lê a versão dentro de um `try` próprio, com o
  catálogo como degrau de trás: a nota já está na SEFAZ quando ele roda, e
  perder a contagem é pior que contar com o teto antigo.
- `consumeAiCredit` já passava por `getAiBalance`, então herdou a correção
  sem mudança.

Conferido no staging com `scripts/check-entitlements.mts`, que aponta a
assinatura para cada uma das seis versões vigentes e compara cota com versão:
todas concordam, incluindo o `-1` (sem teto) do Enterprise.

### 06/12 · 1.7 Portal do cliente ✅
`cycle-preview.ts` · 16 testes · verificado no navegador

A prévia reaproveita `montarLinhas` do fechamento. Deliberado: prévia com
cálculo próprio divergiria da fatura na primeira mudança de regra, e a
divergência apareceria como "o sistema mostrou um valor e cobrou outro" — pior
que não ter prévia. Há teste que compara uma contra a outra.

A fatura no histórico abre nas linhas. Faturas anteriores ao fechamento (troca
de plano) não têm linhas, não abrem, e a seta não aparece nelas.

**Verificação no navegador** (dev server local contra o STAGING, com um
`.env.local` temporário; removido depois) encontrou **dois bugs visíveis ao
cliente**, os dois do mesmo `asPlanId` da D5:

1. "PLANO ATUAL" mostrava **"Teste / Grátis"** para quem está no Flex, enquanto
   a prévia dizia R$ 149,90. `asPlanId` normaliza plano fora do catálogo
   TypeScript para `"starter"`, e Flex/Growth/Scale não estão lá.
2. A coluna PLANO do histórico mostrava **"Teste"** numa fatura de R$ 171,76 do
   Flex.

Corrigidos levando nome e preço REAIS pela mesma fonte que precifica a fatura:
`BillingView.planIdReal`, `planName`, `planPriceCents` e
`InvoiceView.planName`. `TermosComerciais` ganhou `planName`, do banco
quando há versão.

Conferido na tela: "PLANO ATUAL: Flex — R$ 149,90/mês"; prévia com assinatura +
37 documentos excedentes + crédito de R$ 45,00 = R$ 114,15; fatura 2026-0005
abrindo em três linhas que somam R$ 171,76. Cenário montado e desmontado no
staging, assinatura restaurada.

**Nota:** o comparativo "Escolha seu plano" ainda lista o catálogo TypeScript
(Teste/Professional/Business/Enterprise), não os planos do banco. É a tarefa
1.10, não uma pendência desta.

### 06/12 · 1.8 Painel administrativo ✅
`platform-admin.ts` · `plan-rules.ts` · `plan-admin.ts` · `invoice-admin.ts`
65 testes · verificado no navegador contra o staging

Rotas: `/admin/planos` (catálogo, versões, status, criar plano),
`/admin/planos/[planId]/versao` (criar versão / editar rascunho),
`/admin/faturas` (faturamento atravessando empresas, só leitura).

**Autorização.** `PLATFORM_ADMIN_EMAILS` no ambiente, mais sessão válida e
e-mail verificado. Não existe papel de tenant que dê esse acesso — OWNER é o
dono de um cliente e ele não pode reprecificar o próprio plano (D18).

**A regra que torna isso seguro.** Versão em vigor não se edita: só rascunho,
com início no futuro e sem contrato. Reajuste é versão nova, e a anterior é
encerrada na mesma data, sem lacuna (D20).

**Verificação no navegador** (dev local contra o STAGING; cenário montado e
desmontado) encontrou **três bugs**, nenhum deles visível para typecheck,
testes ou build:

1. **"0 assinatura(s)" em todos os planos**, inclusive no Professional, que
   tinha duas organizações. `Plan.subscriptions` passa por `planRefId`, que
   nada preenche. Agora conta pelo slug (D19); o campo órfão virou T3.
2. **Todas as faturas em R$ 0,00.** `totalCents` tem default 0 e só o
   fechamento por linhas o grava; as quatro faturas do staging guardam o valor
   em `amount`. Agora há recuo para `amount`. "A receber: R$ 0,00" num
   painel de cobrança é o pior tipo de zero.
3. **`0.50%` com ponto decimal** na coluna de preço.

**Conferido na tela.** Tenant OWNER fora da lista → redirecionado para a raiz.
E-mail na lista mas não verificado → idem. Criação de versão recusada com
"Excedente de R$ 0,05 fica abaixo do custo de R$ 0,13 por documento no
focusnfe". Depois, com R$ 0,25 e início em 01/03/2027: "Versão 2 de flex
criada", v2 aparece como **rascunho** editável e a v1 passa a **vigente** até
01/03/2027, **travada**. `?editar=<id da v1>` na barra de endereços cai no
modo de criação em vez de abrir o formulário. Faturamento somando R$ 996,00 em
quatro faturas, com nome de plano resolvido do banco.

**Não implementado, de propósito:** nenhuma escrita de fatura. Emitir,
cancelar ou corrigir cobrança é ato comercial com rastro próprio, não botão de
painel.

### 06/12 · 1.9 Homologação Asaas ⛔ parada

Depende de credencial de homologação do Asaas, que não está no ambiente. Não
é trabalho que se adiante sem ela: o ponto da etapa é justamente provar o
comportamento contra o provedor. Seguindo para 1.10, que é independente.

### 07/12 · 1.10 Funil de aquisição no catálogo do banco ✅ (1ª metade)
`plan-showcase.ts` · `plan-price-text.ts` · `plan-contract.ts`
31 testes · verificado no navegador contra o staging

Convertido: `/precos`, o JSON-LD (landing e /precos), a escolha de plano no
onboarding, a tela de confirmação do cartão e a contratação
(`escolherPlanoAction`, `estadoDoCadastro`, `contratarComCartao`).

**A assinatura passa a nascer com `planVersionId`** (D25). Sem isso o
contrato apontava para lugar nenhum e a cobrança recaía no catálogo
TypeScript, onde Flex não existe.

**Não convertido, de propósito:** a troca de plano dentro do app (T4). Ela
mexe no caminho de promoção de contrato de quem já paga — `pendingPlan`,
`applyGatewayEvent`, cancelamento da assinatura anterior no gateway. Meter
metade disso no mesmo passo era o jeito de quebrar cobrança de cliente ativo.

**Verificação no navegador** encontrou **três problemas**:

1. **A tela de pagamento quebrava com "Algo deu errado"** logo depois de o
   cliente escolher o plano: `planById("flex")!` é `undefined`, e o `!`
   escondia. Aconteceria com todo cliente novo.
2. **"0,%" em vez de "0,5%"** na última tela antes do cartão — eu havia
   reescrito a formatação à mão em vez de usar `precoEmTexto`. Agora usa.
3. **Duas promessas públicas falsas**, uma delas nos Termos de Uso: "7 dias
   gratuitos, sem cartão de crédito" (o cadastro exige cartão no passo 5) e
   "cobrança mensal ou anual com 2 meses de bonificação" (não existe cobrança
   anual em lugar nenhum do código). Corrigidas para o que o produto faz — ver
   D26, que registra isto como decisão para o dono revisar.

**Conferido na tela.** `/precos` com Flex, Growth e Scale do banco, o
híbrido escrito por inteiro: "R$ 149,90/mês · + 0,5% do faturamento ·
Assinatura limitada a R$ 599,90/mês". JSON-LD oferecendo só Growth e Scale —
o schema.org não expressa "mais 0,5% do faturamento", e meio preço é pior que
preço nenhum. Onboarding com os três cards e o percentual no mesmo peso do
fixo. Escolher Flex avança para o pagamento, que mostra "R$ 149,90 por mês
mais 0,5% do faturamento do período, com a assinatura limitada a R$ 599,90".
Assinatura do staging restaurada ao estado original.

**A home continua estática**, com `revalidate = 300`: o JSON-LD anuncia
preço, e preço agora muda sem deploy.

### 07/12 · 1.10 Troca de plano no catálogo do banco ✅ (2ª metade — T4)
`billing-service` · `Subscription.pendingPlanVersionId` · 13 testes

Convertidos `changePlan` (provedor manual), `createExternalSubscription`
(gateway) e `applyGatewayEvent` (promoção). Os três validavam com
`planById` e responderiam "Plano inválido" para Flex, Growth e Scale — ou
seja, para exatamente os planos à venda.

**A versão é capturada no CHECKOUT** (D27). Entre abrir o checkout e o
gateway confirmar pode entrar um reajuste; resolver a versão na confirmação
promoveria o cliente para um preço que ele nunca viu. Migração aditiva
`20261207030000_versao_pendente_no_checkout`, aplicada **só no staging**.

**Verificação no navegador** encontrou mais um: um cliente no Business
(R$ 349,00) via **"Fazer upgrade" no Flex de R$ 149,90**. O sentido da troca
vinha de `indexOf` na lista, e plano `legacy` não está na vitrine — `-1`
fazia tudo parecer subida. Agora compara preço (D28): Flex virou "Mudar para
este plano" e só Growth e Scale seguem como upgrade.

**Conferido na tela**, contra o staging: o comparativo mostra os três planos
do banco com o híbrido escrito por inteiro, a prévia do ciclo e o cartão
"Plano atual" seguem corretos, e o histórico de faturas continua resolvendo
o nome do plano.

953 testes, typecheck limpo, build ok.

### 07/12 · 1.11 Migração de XML para R2 ⛔ parada

Depende de credencial do Cloudflare R2. Ver BLOCKERS.

### 07/12 · Pré-voo do catálogo comercial ✅
`scripts/check-catalogo.mts`

Conferência de leitura do catálogo contra o banco apontado, no formato dos
demais `check-*.mts`. Existe porque o catálogo saiu do código e foi para o
banco em 1.8: a partir daí teste verde não diz nada sobre o que está à venda
no ambiente. Cinco perguntas, da mais grave para a menos: a vitrine tem o
que vender e veio do banco; algum plano publicado está sem preço; algum
excedente fiscal está abaixo do custo do fornecedor; alguma assinatura ficou
sem termos resolvíveis; alguma versão vigente se sobrepõe a outra. Ver D30.

Contra o staging: **0 falhas, 0 avisos** — Flex, Growth e Scale v1 na
vitrine vindos do banco, 4 assinaturas com termos, excedente de R$ 0,25
acima do custo de referência de R$ 0,13 da Focus NFe.

É a conferência a rodar nos dois lados do deploy de produção (B1).

### 07/12 · T2 Trilha de auditoria da plataforma ✅
`PlatformAuditLog` · `/admin/auditoria` · 11 testes

A auditoria do catálogo comercial saiu da organização do administrador e
ganhou tabela própria, sem `organizationId`, com o ator identificado por
e-mail. Migração aditiva `20261207040000_trilha_de_plataforma`, aplicada
**só no staging**. Ver D31.

**O defeito era visível na tela do cliente**: a trilha de
`mercado-boa-compra`, no staging, mostrava "flex v2 · mensalidade 15990 cents
· 50 bps" classificado como "Outros". Entrada removida; a nova criada pelo
painel foi para a trilha de plataforma e **não** aparece mais na do cliente —
conferido nas duas telas.

**Descoberto no caminho.** `Plan`, `PlanVersion` e `FiscalSupplierContract`,
criadas em 1.8 e 1.10, estavam **sem política de RLS nenhuma**: o gerador as
imprimia como "SEM COBERTURA · precisa de decisão" e o verificador teria
acusado na próxima execução. Catálogo virou leitura pública sem escrita;
trilha e custo do fornecedor viraram negados ao papel do app (D32). Como
consequência, `fiscal-supplier.ts` passou a ler com `prismaAdmin` — com RLS
ligado, a conferência de excedente do painel teria respondido "sem contrato
cadastrado" em silêncio.

`check-rls.mts` contra o staging, com as políticas reaplicadas: **nenhum dos
11 ataques passou**, trilha e custo invisíveis ao papel restrito, catálogo
legível e não gravável.

973 testes, typecheck limpo, build ok.

### 07/12 · B9 deixa de ser invisível ✅ (a cobrança continua bloqueada)
`kind: "participacao"` · `/admin/faturas` · 4 testes

A parte variável do plano híbrido ganhou linha própria na fatura, separada da
mensalidade, e o painel de faturamento soma essas linhas num aviso: *"X de
participação no faturamento foi faturado e não cobrado"*. Ver D33.

**Isto não resolve B9** — cobrar a parte variável continua dependendo da
etapa 1.9, que depende da credencial de homologação do Asaas. O que muda é
que a receita que não entra deixa de ser invisível: antes, para somá-la, era
preciso ler a descrição da linha ou recalcular dos bps (que divergiria da
fatura sempre que o teto tivesse cortado o valor).

Hoje o número é R$ 0,00 — nenhum contrato híbrido existe. O aviso existe para
o dia em que o primeiro Flex for vendido.

977 testes, typecheck limpo, build ok.

### 07/12 · 1.13 Ensaio de restore ✅ escrito · ⛔ rodar depende de autorização
`scripts/ensaio-restore.mts` · `BACKUP.md`

O ensaio existe, está testado e dá veredicto de saída 0/1: migrações
aplicadas, tabelas críticas povoadas, RPO real em horas, catálogo comercial
resolvendo. Só leitura nos dois bancos, e recusa-se a rodar se a URL do
restore cair no mesmo endpoint do banco vivo — pooler conta como o mesmo
endpoint. Ver D34.

**O que falta é rodá-lo contra um branch de restore de verdade**, que é o
passo que consome recurso no Neon e depende da sua autorização (B8).

**Defeito corrigido junto:** `BACKUP.md` mandava o teste trimestral rodar
`scripts/health-db.mjs`, que não existe. A instrução era inexecutável — a
forma mais silenciosa de um backup não ser testado.

Exercitado contra o staging como se fosse um branch restaurado: 54/54
migrações, 8 tabelas críticas povoadas, catálogo resolvendo, e o aviso de RPO
disparando corretamente (567h de defasagem, porque o staging não é um restore
recente). A recusa também foi exercitada, com pooler contra endpoint direto
do mesmo branch.

### 07/12 · Inventário da produção (leitura autorizada) ✅
`DEPLOY.md` §6 · B1 atualizado

Com autorização explícita para ler a produção, levantado o estado real em vez
do presumido: **47 de 54 migrações aplicadas**, 7 faltando, e **cinco tabelas
inexistentes** lá — `Plan`, `PlanVersion`, `InvoiceLine`,
`FiscalSupplierContract`, `PlatformAuditLog`. A tabela de B1 listava 4
migrações; eram 7.

Conferido statement a statement que **nenhuma das 7 é destrutiva**: só
`CREATE TABLE`, `CREATE INDEX`, `ADD COLUMN` com default e `ADD CONSTRAINT`
de FK. Nenhum `DROP`, `DELETE`, `TRUNCATE` ou reescrita de dado.

`DEPLOY.md` ganhou a §6 com a ordem da subida — pré-voo, migrar, **semear**,
pré-voo de novo. O passo que mais se esquece é o seed: migrar sem semear
deixa as tabelas vazias, a vitrine no recuo ao catálogo TypeScript e o painel
sem plano nenhum.

Conta de administrador conferida em produção: existe, é OWNER, ativa e com
e-mail verificado. Falta `PLATFORM_ADMIN_EMAILS` **nas envs da Vercel** — o
`.env` local não chega ao ambiente servido, e mudar a variável exige redeploy.

Somente leitura: nada foi migrado, semeado ou alterado em produção.

### 07/12 · Catálogo comercial no banco de produção ✅ (autorizado)
`migrate deploy` · `seed-catalogo-comercial.mjs` · `check-catalogo.mts`

Executados os quatro passos de `DEPLOY.md` §6 contra a produção, com o host
impresso antes de cada um:

1. **Pré-voo ANTES** — catálogo inexistente, como esperado.
2. **7 migrações** aplicadas (47 → 54). Todas aditivas.
3. **Seed** — 6 planos, 6 versões, contrato de referência do fornecedor.
   *"Nenhuma assinatura foi alterada."*
4. **Pré-voo DEPOIS** — **0 falhas, 0 avisos**: 3 planos à venda, nenhum
   publicado sem versão vigente, nenhum excedente abaixo do custo, 5
   assinaturas com termos, nenhuma sobreposição de versões.

**O código ainda NÃO subiu.** A Vercel serve `endurance/main`; esta frente
está em `cartao-antes-do-teste`, 23 commits à frente. As tabelas existem e
estão povoadas, mas o app no ar é anterior a elas — seguro, porque migração
aditiva é ignorada por código antigo, e é por isso que esta ordem (banco
primeiro) é a certa. Mas o catálogo **está no banco e ainda não está no ar**.

Corrigido no caminho: `check-catalogo.mts` estourava com "relation does not
exist" quando rodado antes das migrações — justamente onde `DEPLOY.md` manda
rodá-lo. Agora responde "ainda não subiu" e sai com 1.

### 07/12 · Deploy do código em produção ✅ · vitrine conferida no ar
`85bef9b` no ar · `scripts/check-vitrine-no-ar.mts`

`main` avançou em fast-forward (23 commits) e a Vercel publicou. `/api/health`
responde `version: 85bef9b`, `db.ok: true`.

**Susto, e o que ele ensinou.** Minutos depois da publicação, `/precos`
estava servindo os planos **legados** — com o banco correto, o seed
confirmado e `check-catalogo.mts` dando 0 falhas contra a produção. Investiguei
cache, commit, branch e RLS, e cheguei a suspeitar de que a `DATABASE_URL` da
Vercel apontasse para outro banco. **Estava errado:** era a janela de troca do
deployment, e passou sozinho.

Conferido depois, no ar: `/precos` mostra Flex R$ 149,90 + 0,5% com teto de
R$ 599,90, Growth R$ 399,90 e Scale R$ 699,90, e nenhum plano legado.
`check-vitrine-no-ar.mts` contra `endurance-erp.com.br`: **0 falhas**.

**Duas defesas vieram do episódio**, porque meia hora às cegas num site que
responde 200 não pode se repetir:

- `/api/health` passou a dizer de onde vem o catálogo (D35);
- `scripts/check-vitrine-no-ar.mts` pergunta ao SITE e compara com o banco,
  nomes e mensalidades (D36). É a única conferência que olha para o produto.

**Pendente de autorização:** o diagnóstico do health está commitado e **não
enviado** — publicá-lo é mais um deploy de produção.

982 testes, typecheck limpo, build ok.

### 07/12 · Validação dos critérios de aceite ✅
`tests/unit/load-billing.test.ts` · 12 testes

Conferido critério a critério, contra a suíte, o que o plano exige:

| Critério | Onde está provado |
|---|---|
| 1.4 fechar duas vezes não duplica fatura; soma = total; crédito transportado; franquia zera | `cycle-close.test.ts` |
| 1.5 excedente acima do custo; pool global medido à parte | `plan-admin.test.ts` · `fiscal-supplier.test.ts` |
| 1.6 crédito de IA debitado e estornado; teto da VERSÃO, não de constante | `ai-credits.test.ts` · `entitlements-unificados.test.ts` |
| 1.7 cliente vê fatura com linhas, consumo e plano vigente | `cycle-preview.test.ts` + **`load-billing.test.ts` (novo)** |
| 1.8 versão nova sem deploy; versão vigente não editável | `plan-admin.test.ts` |

**A lacuna estava em 1.7.** `loadBilling` — a função que monta a tela de
assinatura do cliente — não tinha teste nenhum, e é por onde passam três
coisas que já quebraram antes: o nome do plano vindo do banco e não do slug
(um cliente já viu "Teste"), o preço vindo dos TERMOS e não do catálogo (para
a tela não discordar da fatura), e o valor exibido batendo com `totalCents`.

Esse último virou teste explícito porque `amount` é um Decimal **derivado** de
`totalCents` no fechamento e **nada no banco força os dois a concordarem**. Se
divergirem, o cliente vê um valor e paga outro — e a tela é o lado que ele tem
na mão.

994 testes, typecheck limpo.

### 07/12 · Centavos mandam também no portal do cliente ✅
`billing-service.loadBilling` · 2 testes

Em vez de apenas vigiar a divergência entre `totalCents` e `amount` com um
teste, ela foi eliminada: `loadBilling` lê os centavos e só cai no Decimal
quando eles são zero — a mesma regra que o painel de administração já usava.
Painel e portal não podem discordar sobre quanto uma fatura vale. Ver D37.

996 testes, typecheck limpo, build ok.

### 07/12 · O espelho legado estava errado — encontrado pela guarda da fixação ✅
`scripts/catalogo-comercial.data.mjs` (novo) · `scripts/corrigir-espelho-legado.mts` (novo)
`tests/unit/seed-catalogo.test.ts` (novo, 7 testes)

Ao fixar as assinaturas na versão contratada, a guarda do script recusou
**todas as cinco** de produção: fixar mudaria o preço. Não era defeito da
guarda — era o banco. As três entradas legadas do seed se declaram "espelho do
catálogo TypeScript" e divergiam em seis campos, incluindo o assento adicional
dos três planos (R$ 39,00 / R$ 39,00 / nenhum, contra R$ 45,00 / R$ 35,00 /
R$ 25,00 do contrato publicado) e `api.access`, trocado de plano.

Ninguém foi cobrado errado: sem fixação, todas resolviam pelo catálogo
TypeScript. Mas o defeito era silencioso por sorte, e bloqueava exatamente a
operação que existe para impedir reprecificação futura.

O catálogo do seed virou módulo próprio para poder ser conferido sem abrir
banco, e o teste novo compara os dois lados campo a campo — inclusive contra o
bullet que o cliente leu antes de assinar (`"3 usuários (+R$45 por usuário
extra)"`). Rodado contra os valores antigos, falha em três asserções.

**Staging:** 3 versões corrigidas → pré-voo 0 falhas → 3 assinaturas fixadas,
1 pulada (`starter`, plano de teste) → pré-voo 0 falhas. Em seguida o script
de correção passou a recusar os mesmos planos, porque agora há contrato neles:
a janela fecha sozinha.

**Produção:** não tocada. Escrita em `PlanVersion` vigente — ver B10. Ver D38,
D39, D40.

1003 testes, typecheck limpo, lint limpo.

### 07/12 · Produção: catálogo corrigido, assinaturas fixadas, RLS em dia ✅
Autorizado nesta ordem e verificado em cada passo.

**Catálogo (B10).** 3 versões legadas corrigidas → pré-voo 0 falhas → 4
assinaturas fixadas na versão, 1 pulada (plano de teste) → pré-voo 0 falhas →
vitrine no ar 6/6 seções verdes. Em seguida o script de correção passou a
recusar os planos corrigidos, porque agora há contrato neles.

**RLS (B7, parcial).** O registro anterior estava errado: o RLS estava ligado
em produção, só **atrasado** — 77 tabelas contra 81 do staging. As quatro que
faltavam eram as das migrações recentes, entre elas `InvoiceLine` (dado
financeiro de empresa) e `Plan`/`PlanVersion` (preço, que o papel do app
poderia gravar). Depois de `apply-rls.mts`: 81 tabelas, 79 políticas, igual ao
staging. A transação se auto-testou antes do commit.

Verificado em produção **sem escrever nada**, pelo lado do atacante: 0 de 14
organizações, 0 de 16 usuários, 0 de 41 vendas, 0 de 4 faturas, 0 de 7
clientes; trilha de plataforma e custo do fornecedor negados; catálogo legível
e não gravável. 0 falhas.

**Ainda falta, e é do operador:** o Vercel de produção tem só `DATABASE_URL`,
do papel dono, que tem BYPASSRLS. As políticas existem e são ignoradas pelo
processo que atende o cliente. Falta `DATABASE_URL_RLS` + `DB_RLS=on` no
Vercel — ver B7 para o risco e a ordem recomendada (Preview antes de
Production).

**Scripts novos:** `estado-rls.mts` (relatório somente leitura),
`check-rls-sem-escrever.mts` (prova o isolamento sem criar dado),
`corrigir-espelho-legado.mts`. Ver D38–D41.

1003 testes, typecheck e lint limpos.

### 07/12 · O painel de erros parecia saudável porque não recebia nada ✅
`instrumentation.ts` · `instrumentation-client.ts` · `app/global-error.tsx`
`lib/report-error.ts` · `lib/health.ts` · `lib/storage.ts` · 3 testes novos (37 casos)

Apareceu por acaso: ao acompanhar o deploy, li o log de build de produção e
havia três avisos do Sentry rolando ali — provavelmente há meses. Puxando o
fio, o impedimento B6 dizia que faltava credencial de Sentry e de Redis, e
`vercel env ls` mostrou as duas no ar **havia 148 dias**. Junto com elas, as
cinco de storage, que B5 também dava como ausentes.

**O erro foi meu, e vale registrar como se deu.** Eu havia rodado
`vercel env ls | grep DATABASE_URL` e li o resultado do filtro como se fosse a
lista inteira — daí a afirmação, que escrevi em B7 e repeti ao usuário, de que
"o Vercel de produção tem só `DATABASE_URL`". Tem 23 variáveis. As duas de RLS,
essas sim, realmente não estão lá.

**O que estava quebrado era pior que faltar credencial.** Com DSN configurada,
quatro ligações ausentes, todas falhando em silêncio: `onRequestError` (erro de
Server Component, que é onde vive quase toda a lógica de servidor, não era
reportado), `onRouterTransitionStart`, `app/global-error.tsx` (erro no layout
raiz: tela crua do Next) e o `captureException` nos boundaries — um boundary
TRATA o erro, então ele nunca chega ao `window.onerror`, e o cliente via "algo
deu errado" enquanto o painel não registrava nada.

O SDK avisava sobre três delas em todo build. O que mantinha o defeito vivo era
um comentário em `instrumentation.ts` afirmando o contrário do que o SDK dizia.

**Build de produção com DSN: zero avisos do Sentry.**

**A defesa permanente.** `/api/health` passou a responder `storage`, `cache` e
`observabilidade` — em vez de alguém ter de abrir o painel de variáveis para
saber em qual modo degradado o app está. Mesma classe de conserto do campo
`catalogo` (D35).

**E a disciplina que isso não dispensa:** variável definida não é bucket
funcionando. `scripts/check-storage.mts` grava, lê de volta byte a byte e apaga
o que criou, pelo mesmo assinador que a aplicação usa. Não consigo rodá-lo —
`vercel env pull` devolve vazio para variável sensível. B5 segue aberto por
isso, não por falta de credencial.

`lib/storage.ts` ganhou `s3Request`, extraído de dentro do `putS3`: o projeto
sabia gravar e não sabia ler nem apagar, e a migração de XML (1.11) precisa dos
três. Ver D42, D43, D44, D45.

1027 testes, typecheck limpo, lint sem regressão, build de produção limpo.

### 07/12 · A cópia legal do XML podia não existir — e não havia como buscá-la ✅
`prisma/schema.prisma` · `lib/endurance/fiscal-xml.ts` · `lib/endurance/fiscal-service.ts`
`scripts/recapturar-xml-fiscal.mts` · 13 testes novos

Fui fazer 1.11 (migração de XML para storage) e medi primeiro: produção tem 9
linhas de XML somando **40 KB**, num banco de 18 MB — e os XMLs não estão em
`public/`, estão em colunas do Postgres. Migração destrutiva de dado fiscal
para mover 40 KB, contra um bucket ainda não verificado, é risco sem retorno.

Medindo a mesma área apareceu o defeito que importa: a captura do XML na
emissão é best-effort (e tem de ser — a nota já está autorizada na SEFAZ
quando o download roda), mas o **endereço** do XML no provedor era usado uma
vez e descartado. `danfeUrl` era gravado; o do XML, não. Documento que
falhasse o download ficava sem cópia legal **e sem como buscá-la**, com uma
linha de `warn` como único vestígio. A obrigação é de 5 anos.

Corrigido: coluna `xmlUrlProvider` (migração aditiva), gravação na emissão,
`warn` → `error`, e `recapturar-xml-fiscal.mts` para voltar depois. Com uma
segunda tranca: o texto baixado tem de conter a **chave de acesso** do
documento, senão uma página de erro em HTML viraria "cópia legal" — arquivo
que parece guardado e não serve em fiscalização.

**Estado medido:** produção e staging têm 7 documentos autorizados, todos com
cópia, todos em emissão simulada. O defeito é latente — só morde com emissão
real (B2). Fechar hoje custa uma coluna; fechar depois custa passivo fiscal.

Migração aplicada no **staging**; script rodado lá (7/7 com cópia, saída 0).
Produção aguarda autorização para `migrate deploy` (aditiva). Ver B11, D46, D47.

1051 testes, typecheck e lint limpos.

### 07/12 · A base do percentual passou a dizer o que não desconta ✅
`lib/endurance/usage-metering.ts` · `cycle-preview-card.tsx` · 9 testes novos

Fui quantificar C3 e achei algo mais imediato: as ressalvas da base do
percentual eram calculadas desde o início, atravessavam `previaDoCiclo` com
teste cobrindo o campo, e **nunca chegavam à tela**. Num plano que cobra 0,5%
do faturamento, e num erro que faz o cliente pagar MAIS, isso é o mínimo que
ele precisa ler antes da fatura.

As constantes viraram export, com `LIMITACOES_DA_BASE` como única lista que a
medição usa, e o cartão de prévia exibe as ressalvas em bloco próprio quando há
percentual.

**C3 medido:** zero devoluções de cliente em produção e staging — exposição
hoje de R$ 0,00. Testei a hipótese de reconstruir o valor pelo movimento de
estoque e ela é falsa: `devolucao_cliente` é razão manual, sem vínculo com a
venda. Segue decisão de produto, agora com ordem de grandeza registrada
(~R$ 50/mês por cliente num varejo de R$ 200 mil com 5% de devolução).

**Honestidade sobre a verificação:** o bloco não foi conferido em navegador.
Nenhum tenant de staging está em plano híbrido, e pôr um desfaria a fixação de
versão aplicada lá. Criei um tenant descartável em Flex, confirmei que a prévia
devolve as 2 ressalvas, mas a página real não renderiza para ele (falta estado
de onboarding) e o apaguei. Provado: o dado chega às props e o cartão o
consome, com teste que falha se o bloco sair. Não provado: o visual.

Ver D49, D50.

1060 testes, typecheck e lint limpos.

### 07/12 · 1.9 mapeada: o contrato do provedor não sabe cobrar valor calculado
Investigação, sem código.

Fui ver o que de fato falta em 1.9 e a resposta não é "credencial".
`BillingProvider` tem duas operações — `createSubscription(valueMonthly)` e
`cancelSubscription`. Sabe criar assinatura de valor mensal FIXO. Não há
operação para cobrar valor calculado e avulso, então a fatura detalhada que o
fechamento produz não tem caminho nenhum até o gateway: o Asaas cobra a
mensalidade do plano, e só.

São três peças — a operação no contrato, o stub `manual` (testável inteiro) e o
adaptador Asaas com o fechamento chamando a cobrança. Parei antes da terceira
de propósito: é o caminho que tira dinheiro da conta de um cliente, e escrevê-lo
sem poder executar uma vez contra o sandbox é o pior lugar do sistema para
código não verificado. Mesma lição de B4, num caminho muito mais caro de errar.

`ASAAS_ENV=sandbox` existe em local e staging, então a peça 3 fica testável
assim que houver autorização para criar registros na conta Asaas. Ver B9.

### 07/12 · Hora da nota no relógio de Brasília ✅ (publicado, `87ef72a`)
`lib/endurance/fiscal-datetime.ts` · 4 testes novos

O primeiro envio real ao Focus NFe (homologação, tokens recém-contratados)
mostrou `data_emissao` 3 h no futuro: `toISOString()` (UTC) com o `Z` trocado
por `-03:00`. A SEFAZ recusa emissão posterior ao recebimento (rejeição 703) —
toda nota real seria recusada, e a simulação não mostrava. Corrigido no payload
do Focus e no XML simulado. Primeira nota autorizada fica com o primeiro cliente
real (B2).

### 08/12 · 1.9 Cobrança da fatura detalhada ✅ código e sandbox · 🔄 produção aguarda autorização
`billing-provider.ts` · `billing-providers/{asaas,manual}.ts` · `invoice-charge.ts`
`invoice-charge-ref.ts` · `cycle-close.ts` · `billing-service.ts`
`api/billing/webhook/route.ts` · `api/cron/close-cycles/route.ts`
`prisma/migrations/20261208010000_cobranca_avulsa_da_fatura`
`scripts/verificar-cobranca-avulsa.mts` · 44 testes novos

As três peças mapeadas em 07/12, inteiras:

1. `chargeInvoice` no contrato — valor calculado, idempotente pela fatura;
2. o stub `manual` com o mesmo contrato e o mesmo mínimo;
3. o adaptador Asaas (consulta pela referência antes de criar; não cria às
   cegas se a consulta falhar), o serviço `invoice-charge.ts` e o cron.

**Antes de escrever o adaptador, medi o sandbox** em vez de supor: mínimo de
R$ 5,00 para cobrança "o cliente escolhe a forma", busca por
`externalReference` funcionando e omitindo apagadas, `invoiceUrl` na criação.

**Quanto cobra:** o total da fatura menos as linhas `assinatura`, que a
recorrência já cobra. **Referência própria `invoice:<id>`**, porque o webhook
aplicava qualquer pagamento na assinatura — pagar a participação teria girado o
ciclo do cliente. **Nasce desligada** (`BILLING_CHARGE_INVOICES=true` liga) e só
cobra faturas dos últimos 35 dias.

**Três defeitos achados no caminho e corrigidos:**
- crédito do cliente abatia a mensalidade que o gateway cobra cheia (D52);
- o webhook girava o período a cada mensalidade paga, e o cron podia nunca
  fechar o mês que acabou (D53);
- o cron de fechamento não enxergaria nenhuma assinatura com o RLS ligado
  (D54).

**Verificado contra o real:** `verificar-cobranca-avulsa.mts` em staging +
sandbox, com RLS desligado e ligado — 16 e 18 verificações, 0 falhas, tudo
apagado no fim. Recusa rodar contra o banco de produção e contra Asaas fora do
sandbox (testado: aborta antes de importar o banco).

Migração aplicada **só no staging**. Produção: publicar, `migrate deploy`
(aditiva) e ligar a chave — autorização. Regras comerciais em aberto: C4.
Ver D51–D54, B9.

1108 testes, typecheck e build ok, lint sem erro novo.

### 08/12 · 1.11 — a verificação do bucket passa a rodar no app 🔄 aguarda publicação
`lib/storage-check.ts` · `app/api/cron/storage-check/route.ts` · `vercel.json`
`scripts/check-storage.mts` · 10 testes novos

1.11 está parada em B5 há dias pelo mesmo motivo: as credenciais de storage só
existem na Vercel, como variáveis sensíveis que não saem de lá. Em vez de
pedir que alguém copie segredo para uma máquina, a verificação foi até elas:
virou função do app e um cron semanal que grava, lê byte a byte e apaga um
objeto próprio sob `diagnostico/`. O script passou a usar a mesma função.

Sem credencial local, o script diz "NÃO TESTÁVEL" e sai com 1 (conferido), e a
rota responde 503 — nunca "passou" sem ter testado. Ver D55, B5.

**Falta publicar.** Depois, o primeiro domingo (ou uma chamada manual com o
`CRON_SECRET`) fecha B5.

1118 testes, typecheck limpo, lint sem aviso novo.

### 08/12 · Produção com o módulo fiscal quebrado — achado, conserto aguarda você 🔴
Investigação, sem código de produto.

Ao fechar o trabalho, conferi o estado das migrações em produção (só leitura):
`20261207200000_ponteiro_do_xml_fiscal` **não está aplicada**, mas o código que
usa a coluna está no ar desde `eb5c110`. Medido: `fiscalDocument.count()`
funciona, `findFirst()` falha com "column `FiscalDocument.xmlUrlProvider` does
not exist". Atinge tela do Fiscal, emissão e DANFE. Zero erros nos logs da
Vercel em 7 dias — ninguém abriu essas telas ainda.

Tentei aplicar a migração (aditiva, `ADD COLUMN IF NOT EXISTS`) e o controle de
permissões bloqueou: produção é decisão do usuário. Registrado no topo do
`BLOCKERS.md` com o comando, e a regra "banco antes do código" entrou no
`DEPLOY.md` (§7). Ela vale também para os commits locais de 1.9: a migração da
cobrança avulsa tem de entrar em produção antes deles.

### 08/12 · RLS: varredura das entradas sem sessão — dois webhooks cegos ✅
`lib/endurance/pix-service.ts` · `lib/endurance/whatsapp-service.ts` ·
`app/api/pix/webhook/route.ts` · `tests/unit/webhooks-rls.test.ts` (7) ·
`scripts/verificar-webhooks-rls.mts`

Retomada com o usuário ausente. O que resta do plano depende de autorização
(produção não mudou: 2 migrações pendentes, 4 commits sem push — conferido
só lendo). Fui ao que reduz o risco da virada do RLS (B7): revisar cada
entrada que chega sem sessão. Sessão, API v1, crons, webhook do Asaas e fluxos
de convite/senha/e-mail já abriam escopo. **PIX e WhatsApp não:** sob
`DB_RLS=on` o PIX pago virava "cobrança ausente" e o status de entrega parava,
sem erro. Corrigidos no padrão de D54 (descobre a empresa pelo papel dono,
trabalha em `comEscopo`). O status do WhatsApp passou a só andar para a frente.

Prova no staging pelo papel restrito: defeitos antigos reproduzidos e conserto
com 0 falhas em 9 conferências, dados apagados no fim. Ver D56.

1125 testes, typecheck limpo.

### 08/12 · Dependências: 2 críticas fechadas (`npm audit fix`) ✅
`package-lock.json` · `package.json` (`server-only` declarado) · D57

`next` 15.5.19 → 15.5.29 (três RCE sem autenticação, confusão de cache, DoS
em Server Actions) e `@sentry/nextjs` → 10.78.0, tudo dentro das faixas já
declaradas. Restam 11 itens só de ferramenta de build, que pedem Next 16 /
Prisma 7. Build servido contra o staging sem erro.

**Efeito colateral achado e corrigido:** o `audit fix` podou um
`node_modules/server-only` que nunca esteve no `package.json`, e todo script
`tsx` que importa `lib/` quebrou. `server-only` agora é dependência; scripts
rodam com `--conditions=react-server` (AGENTS armadilha 12). Comandos
atualizados em 17 scripts e na documentação.

### 08/12 · Suíte E2E: de 0/12 para 12/12, e longe da produção ✅
`playwright.config.ts` · `tests/e2e/banco-alvo.ts` · `helpers.ts` ·
`onboarding.spec.ts` · `rotas.spec.ts` · `global-teardown.ts` · D58

A suíte lia o `.env` (produção) e o teardown apaga organizações: rodar
`npm run test:e2e` escrevia e apagava em produção. Agora carrega o staging,
recusa o host do `.env`, servidor próprio na 3400, tokens de Focus/MP/WhatsApp
zerados. E estava parada desde o cadastro em cinco etapas: o helper passa por
plano + cartão de teste do sandbox do Asaas, e o teardown cancela as
assinaturas de sandbox. A varredura de rotas tirou `m/marketing`
(`indisponivel`, 404 de propósito).

Resultado no staging: primeira rodada 11/12 (falhou só a do marketing,
corrigida); rodada completa final **12/12 em 4,4 min**, teardown com 12/12
assinaturas de sandbox canceladas e 12 organizações removidas. A tela de
assinatura nova foi conferida numa conta criada pela interface (captura em
`test-results/assinatura-forma-de-pagamento.png`).

Junto: `instrumentacao.test.ts` deixou de ser intermitente — o import do SDK do
Sentry passava de 5 s com a máquina carregada (5.081 ms medidos).

### 08/12 · Tela de assinatura mostra o cartão e a primeira cobrança ✅
`lib/endurance/billing-card-text.ts` · `billing-client.tsx` ·
`tests/unit/billing-card-text.test.ts` (8)

Pendência antiga (AGENTS §6.4): o cadastro promete cartão, 7 dias e data da
primeira cobrança, e depois a tela de assinatura não mostrava nada disso.
Agora: "Visa final 4242", "Primeira cobrança em …" enquanto futura e, no
teste, "Cancelando antes de …, nada é cobrado". Data no fuso de Brasília.

### 08/12 · Landing deixa de oferecer Produção e Logística ✅
`app/landing.tsx`

O subtítulo do topo dizia "logística e produção num único ecossistema" e o
card "Cresce junto" dizia que produção "entra quando a operação pedir". Os dois
módulos não existem (os cards deles já diziam "Em breve"). É a regra da Fase 0
aplicada ao texto: trocado por "vendas, estoque, compras, financeiro e fiscal".

### 08/12 · ABR-02: reemitir não apaga mais a nota cancelada ✅ (staging) · produção aguarda migração
`prisma/schema.prisma` · migração `20261208120000_…` · `lib/endurance/fiscal-archive.ts` ·
`fiscal-service.ts` · `nfe-service.ts` · `prisma/rls/001-org-isolation.sql` ·
`tests/unit/fiscal-archive.test.ts` (5) · `scripts/verificar-arquivo-fiscal.mts` · D59

A reemissão numa venda com nota cancelada sobrescrevia chave, XML, protocolo e
cancelamento — guarda obrigatória de 5 anos. A cancelada passa a ser copiada
para `FiscalDocumentArchive` na mesma transação. Migração aditiva com RLS
dentro, aplicada no staging; verificação pelo papel restrito: 11/11.

1142 testes, typecheck limpo, build ok.

### 08/12 (3ª rodada) · Salão: Agenda e Comissões sobre o motor da clínica ✅
`lib/endurance/agenda-perfil.ts` · `m/agenda_consultas/agenda-modulo.tsx` ·
`m/agenda/page.tsx` · `m/comissoes/page.tsx` · `commissions-panel.tsx` ·
`permissions.ts` · `catalog.ts` · `global-search.ts` ·
`tests/e2e/salao-agenda-comissoes.spec.ts` · D60

O motor de agenda e comissões já era genérico; só a tela era da clínica.
Uma tela, dois vocabulários: rota própria, "Cliente" no lugar de "Paciente",
sem declaração de comparecimento nem coluna de conselho. O ramo salão
continua fora da oferta (C5).

E2E no staging: salão agenda um corte de R$ 80,00, conclui, define 40% e vê
R$ 32,00; clínica sem regressão (vocabulário e rota próprios).

### 08/12 (3ª rodada) · Recibo de atendimento — módulo de ramos À VENDA ✅
`lib/endurance/valor-por-extenso.ts` · `recibos.ts` · `document-catalog.ts` ·
`document-data.ts` · `documento/renderers.tsx` · `documento/[tipo]/[customerId]/page.tsx` ·
`m/recibo/page.tsx` · `appointment-modal.tsx` · D61

Clínica, nutrição e psicologia viam "Emissão de recibo" como "Em
desenvolvimento". Agora: documento por atendimento concluído e com valor,
valor por extenso, quem pagou, serviço, data, profissional assinando; módulo
com a lista do período e botão "Recibo" na agenda; aviso na tela quando falta
CNPJ. E2E: R$ 150,00 → "cento e cinquenta reais" no documento.

### 08/12 (3ª rodada) · Fuso horário: a produção roda em UTC ✅ (T5)
`scheduling.ts` (relógio da agenda) · `icalendar.ts` · painéis de clínica e
vendas · `finance.ts` · `fiscal-service.ts` · `nfe-service.ts` ·
`cashflow.ts` · `assistant.ts` · compras/recebimento/aprovações · exportações
CSV · `.github/workflows/ci.yml` (`TZ: UTC`) · `scripts/verificar-dia-das-vendas.mts`

A Vercel não tem `TZ` e o código usava o relógio do servidor. Efeitos
corrigidos: às 21h de Brasília "hoje" virava amanhã (agenda, painéis,
assistente, financeiro); vendas da noite caíam no dia seguinte na série; o
.ics saía 3 h adiantado no calendário do cliente; os CSVs punham hora UTC
(venda das 14:00 saía 17:00) em qualquer ambiente. Provado no staging com o
processo em BRT e em UTC; suíte unitária verde nos dois fusos.

Restante registrado em T5 (formatação no navegador; empresas fora de Brasília;
a convenção de gravação da agenda, que pede migração de dado).

### 08/12 (3ª rodada) · Mapeado e registrado, não implementado
- **B12:** confirmação automática e lembrete por WhatsApp — sem credencial da
  Meta na produção, o envio seria simulado; ligar seria vender o que não
  entrega.
- **C5:** módulos dos ramos salão e academia que faltam — ramos fora da oferta;
  investir neles é decisão de produto.

### 08/12 · Deploy em produção (autorizado) ✅
1. `prisma migrate deploy`: 3 migrações aditivas aplicadas; `migrate status`
   limpo; consulta do Fiscal que falhava voltou; `FiscalDocumentArchive` com
   RLS ligado e forçado + 1 política.
2. Push `87ef72a..c4c156e`: **build falhou na Vercel** — `playwright.config.ts`
   importa de `tests/`, que o `.vercelignore` tira do upload. Produção ficou
   na versão anterior, sem queda. Corrigido (`.vercelignore`), conferido com
   build numa cópia sem os caminhos ignorados, push `f01baae`.
3. No ar: `/api/health` com `version: f01baae` e banco ok; páginas públicas
   200; cron sem segredo responde 401; `check-vitrine-no-ar` 0 falhas; nenhum
   erro nos logs da Vercel desde o deploy.
4. Não feito: chamada manual do `storage-check` — puxar o `CRON_SECRET` da
   Vercel foi bloqueado pelo controle de permissões. O cron roda sozinho no
   domingo 03:30 UTC.

### 08/12 · Desempenho da navegação entre módulos ✅ · no ar (`5a09e79`)
`vercel.json` (`regions: ["gru1"]`) · `lib/db.ts` (diagnóstico: `DB_QUERY_LOG`,
`DB_LATENCIA_SIMULADA_MS`) · `app/espaco/[slug]/layout.tsx` · `m/module-kit.tsx` ·
`lib/endurance/cash.ts` · `cashflow.ts` · `fiscal-service.ts` · `finance.ts` ·
`stock-ledger.ts` · `suppliers.ts` · `crosssell.ts` · cinco geradores de IA e seus
painéis/ações · `m/{nfce,estoque,relatorios}/page.tsx` · `instrumentation-client.ts` ·
`lib/report-error.ts` · `playwright.perf.config.ts` · `tests/perf/navegacao.spec.ts` ·
`scripts/verificar-agregados.mts` · D62

No ar (push autorizado pelo usuário): `x-vercel-id` `gru1::gru1` (antes
`gru1::iad1`); `/api/health` com o banco a 3–4 ms por consulta (antes ~115 ms) e
resposta em 7–14 ms com a instância quente; a primeira chamada de instância nova
levou 324 ms (partida a frio). Home: TTFB 65 ms quente.

Medido na build de produção, contra o staging, com a distância da produção
simulada: navegação de 719 ms → 472 ms (média) só com código, 312 ms com a
região `gru1`; mediana da 1ª visita 648 → 329 ms; LCP 904 → 352 ms; JS
compartilhado 226 → 103 kB. Causas: função em Washington com banco em São
Paulo (115 ms por consulta), consultas em fila e N+1, somas feitas na memória,
IA chamada (e cobrada) ao abrir cinco telas, SDK do Sentry em todas as telas.

Testado e desfeito: tirar os `loading.tsx` (navegação a 130 ms, mas o roteador
travava Compras sem erro). Os ~300 ms restantes são o piso do React com
skeleton — o servidor responde em ~30 ms.

Testes: 1183 unitários (BRT e UTC), E2E 14/15 + varredura de rotas 27/27 em
duas execuções isoladas, `verificar-agregados` 13/13 no código novo e no
anterior. Com `DB_RLS=on` o cadastro falha — defeito pré-existente, registrado
em B7.

### 09/12 · NFC-e no ato da venda (PDV) ✅ (local) · produção aguarda migração + deploy
Migração `20261209120000_nfce_no_ato_da_venda` (aditiva, aplicada no STAGING) ·
`lib/endurance/fiscal-emission.ts` · `fiscal-emission-rules.ts` ·
`fiscal-service.ts` · `nfe-service.ts` · `fiscal-providers/focus-nfe.ts` ·
`m/pdv-actions.ts` · `m/pdv-client.tsx` · `m/pdv/page.tsx` ·
`m/fiscal-emission-actions.ts` · `m/fiscal-actions.ts` · `m/fiscal-client.tsx` ·
`m/nfce/page.tsx` · `nfce/[docId]/xml/route.ts` · `api/cron/fiscal-retry` ·
`vercel.json` · `prisma/rls/001-org-isolation.sql` · D63 · B13

- Venda pede a nota na mesma transação; transmissão fora dela, sem segurar o
  caixa. Emissão automática opt-in (liga só com cadastro apto) ou um clique.
- "CPF/CNPJ na nota" no caixa, validado por dígito antes de gravar; CNPJ → NF-e.
- Estados: pendente, processando, autorizada, rejeitada, sem comunicação,
  cancelada. Reenvio automático com espera crescente; rejeição só manual.
- Central: filtros (período, status, tipo, cliente/venda), reenviar, emitir de
  novo após cancelamento, histórico por venda, aviso de produtos sem NCM,
  liga/desliga da emissão automática, XML para baixar.
- Achado e corrigido no teste real de homologação: recusa 4xx do Focus era
  tratada como queda (reenviaria 8 vezes).
- Corrigido: NF-e simulada saía "autorizada" com a empresa em Produção.
- Verificação: `scripts/verificar-nfce-pdv.mts` 38/38 no staging (inclui
  Focus homologação real); unitários novos (regras, central, adaptador).

### 10/12 · Auditoria do PDV ✅ (local) · produção aguarda migração + deploy
Migração `20261209180000_auditoria_pdv` (aditiva, aplicada no STAGING) ·
`lib/endurance/sale-service.ts` · `sale-rules.ts` · `lib/db.ts` · `cash.ts` ·
`usage-metering.ts` · `finance.ts` · `cashflow.ts` · `sales-analytics.ts` ·
`customer-profile.ts` · `fiscal-service.ts` · `fiscal-emission.ts` ·
`nfe-service.ts` · `receipt.ts` · `suppliers.ts` · `permissions.ts` ·
`audit-taxonomy.ts` · `m/pdv-actions.ts` · `m/pdv-client.tsx` ·
`m/pdv/page.tsx` · `m/vendas-actions.ts` · `m/vendas-client.tsx` ·
`m/caixa/page.tsx` · `m/finance-client.tsx` · `recibo/[saleId]` ·
`nfce/[docId]` · `scripts/verificar-pdv.mts` · `scripts/_next-shim/` ·
`tests/e2e/pdv-auditoria.spec.ts` · D64 · B14

Cancelamento de venda (não existia), caixa obrigatório, um caixa por
operador, dinheiro em centavos (R$ 9,99 pagava R$ 10,00), token de outra
empresa, resposta perdida sem aviso, recuperação após recarregar, horário 3 h
adiantado nos cupons, histórico de vendas. `verificar-pdv.mts` 60/60 no
staging; verificadores de segurança de volta (nenhum ataque passou).

### 11/12 · Compras: quadro, DF-e, conferência a três vias ✅ (local) · produção aguarda migração + deploy
Migração `20261210120000_compras_dfe` (aditiva, aplicada no STAGING) ·
`lib/endurance/purchase-rules.ts` · `purchase-docs.ts` · `dfe-service.ts` ·
`fiscal-providers/focus-dfe.ts` · `order-approval.ts` · `purchasing-board.ts` ·
`supplier-performance.ts` · `invoice-import.ts` · `receiving.ts` ·
`purchase-orders.ts` · `purchasing.ts` · `finance.ts` ·
`m/compras/{page,quadro-client,painel}.tsx` · `m/compras/nota/[id]` ·
`m/compras/configuracoes` · `m/fornecedores/[id]` · `m/compras-actions.ts` ·
`api/cron/dfe-sync` · D65 · B15

Quadro Kanban/tabela/painel; documento de entrada único por chave; captura de
NF-e e CT-e emitidos contra o CNPJ pelo Focus (incremental, manifestação);
recebimento total/parcial com avaria; conferência pedido × nota × recebido
com tolerâncias; entrada no estoque e títulos pelas duplicatas uma única vez;
aprovação de pedido configurável; página do fornecedor com desempenho. Quatro
defeitos do fluxo antigo corrigidos (estoque fora do local, título em dobro,
custo, pedido sem aprovação). `verificar-compras.mts` 83/83 no staging (com
2.000 notas no quadro em 48 ms); E2E `compras-kanban.spec.ts`.

### 11/12 · Continuação autônoma: RLS (B7), segurança S1/S4, reposição → compra ✅ (local)
- **RLS (D66):** escopo da empresa pelo JWT do request; o escopo do
  getSession não chegava a quem chamava — com `DB_RLS=on` o app inteiro leria
  vazio. Suíte E2E inteira com `DB_RLS=on`: 18/18.
- **S1:** bloqueio de senha por e-mail no Upstash (antes, memória por
  instância). **S4:** `scripts/db-guard.mjs` na frente de db:push/migrate/
  deploy/studio — recusa o banco de produção.
- **Reposição:** passa a respeitar `Product.minStock` (existia e era
  ignorado) e indica o fornecedor preferido; "Gerar pedidos de compra" cria um
  pedido por fornecedor (pela política de aprovação) e uma solicitação com o
  que não tem fornecedor. `verificar-compras.mts` 89/89.

### 11/12 · Compras completa: pedido direto, anexos, lotes/validade, estoque bloqueado ✅ (local)
- Pedido direto na tela de Pedidos (o formulário existia sem página), com
  frete, desconto, previsão, condição e local de entrega; nasce em rascunho.
- Solicitação com data de necessidade e fornecedor sugerido.
- Anexos privados (solicitação e evidências do recebimento) no storage
  privado, lidos só por rota com checagem de empresa.
- Lotes e validade pelo razão (FEFO), estoque bloqueado com entrada
  antecipada (D67).
- `db-guard` reconhece a produção também pela conexão direta; migrar pela
  conexão direta (armadilha do lock consultivo pelo pooler).
- Regressão: unitários 1.282/1.282 (BRT e UTC), `verificar-compras` 113/113,
  `verificar-pdv` 60/60, `verificar-nfce-pdv`, agregados, compras, estoque,
  caixa, conferência, isolamento, permissões, auth e ataques sem falhas; E2E
  18/18 (17 na suíte paralela + varredura de rotas isolada); build ok.
- Migrações novas no staging, pendentes em produção:
  `20261211120000_compras_campos_pedido`, `20261211150000_anexos_compras`,
  `20261211180000_lotes_estoque_bloqueado` (além de
  `20261209180000_auditoria_pdv` e `20261210120000_compras_dfe`).

### 15/12 · Revisão de compras antes de publicar (local, sem migração nova)
- D68: títulos e estoque corretos em pedidos entregues em partes.
- Telas: ajustar pedido, reenviar para aprovação, liberar pagamento, frete do CT-e.
- Botão do assistente cobria o "Confirmar" das gavetas; campos ficavam
  escuros no tema claro (`color-scheme` agora segue o tema no shell).

### 15/12 · Testes repetidos com RLS ligado (staging)
- Corrigido: excluídos e canceladas reapareciam com `DB_RLS=on` (D69).
- Verificadores de banco sem falhas nos dois modos; unitários 1.288/1.288.
- E2E com RLS: 17/18 na rodada; o restante (salão) parou no cadastro por
  timeout do sandbox do Asaas e passou ao repetir, com e sem RLS.

### 16/12 · Compras: lacunas da especificação (local)
- D70. Migração `20261216120000_compras_centro_custo` (aditiva) aplicada só no
  staging; pendente em produção.
- `verificar-compras` 144/144; E2E novo `compras-recebimento-manual`.

### 17/12 · Comercial (orçamentos e pedidos de venda) e painel de Compras (local)
- D71 e D72. Migração `20261217120000_comercial_orcamentos` (só tabelas novas)
  aplicada no staging; pendente em produção, junto da `20261216120000`.
- `verificar-orcamentos` 69/69 nos dois modos de RLS; E2E novo
  `orcamento-cliente` (ciclo completo + 4 larguras de tela).
- Permissão nova `quotes.manage`: dono e administradores já têm; vendedor
  existente precisa ser marcado em Usuários.

### 18/12 · RLS ligado em produção ✅
- Preview configurado com o banco de staging (DB_RLS=on) e testado no Chrome:
  leitura, gravação, isolamento entre empresas, orçamento até o faturamento
  (estoque, caixa, financeiro) e link público SEM sessão — todos ok.
- Produção: `check-rls-sem-escrever` sem falhas; 98 tabelas, todas com RLS
  forçado e política (exceções de projeto: tokens de e-mail/senha fora do RLS;
  tabelas da plataforma negadas ao app). `DATABASE_URL_RLS` e `DB_RLS=on` no
  ambiente Production da Vercel; deploy 278caf0. Conexões do `endurance_app`
  confirmadas no banco logo após o deploy.
- Desfazer: `DB_RLS=off` na Vercel (Production) e republicar.
