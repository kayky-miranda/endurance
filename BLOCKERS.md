# Impedimentos e dependências externas

Atualizado em 06/12/2026. Cada item diz o que está travado, o que destrava, e o
que foi feito para contornar enquanto não destrava.

---

## B1 · Deploy em produção — requer autorização 🚫

O escopo exige autorização explícita para deploy. Tudo foi aplicado e conferido
apenas no **staging** (branch do Neon apontada por `.env.staging.local`).

**Estado real da produção, conferido por leitura autorizada em 07/12/2026:**
47 de 54 migrações aplicadas. As 7 que faltam:

| Migração | Em staging | Em produção |
|---|---|---|
| `20261206210000_cota_de_documentos_fiscais` | ✅ | ❌ |
| `20261206220000_catalogo_comercial_versionado` | ✅ | ❌ |
| `20261206230000_indices_de_medicao` | ✅ | ❌ |
| `20261206240000_fechamento_de_ciclo` | ✅ | ❌ |
| `20261206250000_contrato_do_fornecedor_fiscal` | ✅ | ❌ |
| `20261207030000_versao_pendente_no_checkout` | ✅ | ❌ |
| `20261207040000_trilha_de_plataforma` | ✅ | ❌ |

Consequência: **cinco tabelas não existem em produção** — `Plan`,
`PlanVersion`, `InvoiceLine`, `FiscalSupplierContract`,
`PlatformAuditLog`.

**Nenhuma das 7 é destrutiva.** Conferido statement a statement: só
`CREATE TABLE`, `CREATE INDEX`, `ADD COLUMN` com default e
`ADD CONSTRAINT` de chave estrangeira. Nenhum `DROP`, `DELETE`,
`TRUNCATE` ou reescrita de dado existente.

**Por que a produção não está quebrada hoje.** A vitrine cai no recuo ao
catálogo TypeScript quando o banco não responde pelo catálogo, então
`/precos`, a home e a contratação seguem de pé cobrando como hoje. O que
não existe em produção é o catálogo editável, o fechamento por linhas e o
painel de plataforma.

**A ordem da subida está escrita** em `DEPLOY.md` §6, com o pré-voo
(`check-catalogo.mts`) antes e depois. O passo que mais se esquece é o seed:
migrar sem semear deixa as tabelas vazias e o painel sem plano nenhum.

**Conta de administrador:** `kayky.mm33@gmail.com` existe em produção, é
OWNER de `m-miranda`, está ativa e com e-mail verificado — o painel abriria
assim que `PLATFORM_ADMIN_EMAILS` for definida **nas envs da Vercel** (o
`.env` local não chega ao ambiente servido) e houver redeploy.

## B2 · Emissão fiscal real — bloqueada por configuração e credencial 🚫

Estado medido: **8 configurações fiscais, todas em `ambiente=2`** (homologação),
**zero tokens de produção**, 7 documentos simulados. `FOCUS_NFE_ALLOW_PRODUCTION`
e `FOCUS_NFE_PARTNER_TOKEN` ausentes.

O código **recusa** simular em modo produção, de propósito — nota simulada
apresentada como real é problema fiscal do cliente.

**O que destrava:** contratar o plano no Focus NFe, subir o certificado A1 no
painel do Focus, trocar o token de homologação pelo de produção, definir as duas
variáveis. Roteiro pronto em artefato (primeira emissão real).

---

## B3 · Asaas sandbox não simula recusa de cartão ⚠️

Verificado empiricamente: o sandbox autoriza qualquer cartão, inclusive com
`nextDueDate` no dia.

**Contorno aplicado.** O caminho de recusa está coberto por teste unitário, e o
script e2e reporta "pulado" em vez de falhar para sempre. Não dá para validar
recusa ponta a ponta sem ambiente de produção.

---

## B4 · Marketing: renderização de carrossel não funciona em produção 🚫

`playwright` é importado em runtime pelo renderizador, mas é **devDependency** —
nunca funcionou em serverless, e cada uso **consumia crédito de IA sem
entregar**.

**Contorno aplicado (Fase 0).** Módulo marcado `indisponivel`, rota devolve 503
antes de debitar, e o caminho de falha agora estorna o crédito.

**O que destrava:** Chromium compatível com serverless (`@sparticuz/chromium` ou
equivalente) ou renderização fora da Vercel. Decisão de arquitetura pendente.

---

## B5 · Storage durável (R2/S3) — requer credencial 🚫

Sem `STORAGE_S3_*`, arquivos gravam em `public/`, que é **efêmero no
serverless**: somem no deploy seguinte. Afeta XML fiscal, carrosséis e logos.

**O que destrava:** bucket Cloudflare R2 + token de API + domínio público.

---

## B6 · Redis (Upstash) e Sentry — requerem credencial ⚠️

Sem Upstash, o rate limit é por processo (fraco em serverless). Sem Sentry DSN,
a instrumentação é no-op. O código degrada graciosamente nos dois casos.

---

## B7 · RLS não está ligado em produção ⚠️

O isolamento por linha foi implementado, corrigido e verificado com
`DB_RLS=on` em staging (passagem manual de PDV, nota e contagem). Em produção
`DB_RLS` não está definido — roda sem RLS, com o isolamento garantido apenas
pelos filtros de `organizationId` no código.

**O que destrava:** criar o papel `endurance_app` (NOBYPASSRLS) em produção,
definir `DATABASE_URL_RLS` e `DB_RLS=on`. Exige autorização (B1).

---

## B8 · Backup: retenção semanal, restore nunca ensaiado ⚠️

Backup não testado não é backup. O plano pede diário + ensaio de restore em
branch separada.

**O que destrava:** autorização para rodar o ensaio (consome recurso no Neon).

**O ensaio está escrito e testado (07/12):** `scripts/ensaio-restore.mts`.
Só falta rodá-lo contra um branch de restore de verdade, que é o passo que
consome recurso. Ver D34. Corrigido junto: `BACKUP.md` mandava rodar
`scripts/health-db.mjs`, que **não existe** — a instrução do teste trimestral
era inexecutável.

---

## Dívida técnica registrada

### T1 · `billing-service.ts` numera fatura por `count()+1` ⚠️ ✅ RESOLVIDO (07/12)

**Resolvido** extraindo `invoice-number.ts`: UMA implementação, derivada do
maior número emitido, usada pelo fechamento de ciclo e por
`billing-service`. A tentativa entra como offset, então a repetição avança
em vez de pedir o mesmo número. Ver D29.


## Decisões comerciais pendentes

### C1 · Créditos de IA dos planos novos ❓

O direcionamento define preço, franquia fiscal e usuários dos planos Flex,
Growth e Scale, mas **não define créditos de IA**. Semeados como
**provisórios** (150 / 500 / 1.200), ancorados nos planos legados de preço
equivalente, marcados no campo `notes` de cada `PlanVersion`.

**Precisa de número definitivo antes de vender.**

### C2 · Devolução de saldo a favor do cliente ❓

Crédito é transportado para o ciclo seguinte (decisão D8). Cliente que cancela
com saldo a favor precisa de um caminho para receber — hoje não existe.
Estorno é operação financeira e exige decisão e autorização.

### C3 · Devolução de venda não registra valor ❓

Devolução lançada só como movimentação de estoque (`devolucao_cliente`) devolve
a mercadoria e **não registra valor nenhum** — invisível para a medição. Hoje a
única prova no nível do dinheiro é nota fiscal cancelada.

Registrar devolução com valor exige decidir o fluxo no PDV (estorno parcial?
nota de devolução? crédito em conta?) e mexe em estoque e fiscal. É escopo
próprio, não cabe dentro do fechamento de ciclo.

---

## T2 · Trilha de auditoria do painel fica na organização do administrador ✅ RESOLVIDO (07/12)

**Resolvido** com `PlatformAuditLog`: tabela sem `organizationId`, ator
identificado por E-MAIL (que é o que autoriza, via `PLATFORM_ADMIN_EMAILS`) e
não por id de `User`. As cinco actions do painel escrevem nela; a tela é
`/admin/auditoria`, só leitura e sem botão de apagar. Ver D31.

A trilha de `mercado-boa-compra` no staging tinha uma entrada
`plan.version.create` classificada como "Outros" — o defeito, visível na tela
do cliente. Removida.

**Descoberto no caminho**, e corrigido junto: `Plan`, `PlanVersion` e
`FiscalSupplierContract`, criadas em 1.8 e 1.10, estavam **sem política de
RLS nenhuma** — o gerador as listava como "SEM COBERTURA · precisa de decisão"
e o verificador teria acusado na próxima execução. Ver D32.

---

## T3 · `Subscription.planRefId` não é preenchido por ninguém ✅ RESOLVIDO (07/12)

A FK existe no schema e a relação `Plan.subscriptions` depende dela, mas
contratação, troca de plano e seed gravam só `Subscription.plan` (o slug).

**Efeito já observado.** O painel contava assinaturas pela relação e mostrava
"0 assinatura(s)" em todos os planos (ver D19). Corrigido contando pelo slug.

**Resolvido preenchendo**, e não removendo: tirar a coluna seria migração
destrutiva, e a FK é útil — dá integridade referencial de graça.

Preenchida **somente quando os termos vieram do banco**. Em contrato
precificado pelo catálogo TypeScript fica nula, porque a linha `Plan` pode
não existir — em produção a tabela ainda nem existe (B1) e gravar a FK
derrubaria a contratação com violação de chave estrangeira.

**A contagem do painel continua saindo do slug**, de propósito: contratos
anteriores a esta mudança nunca terão a FK, e contar pela relação mostraria
zero para eles. A regra está escrita no schema, ao lado do campo.

---

## B9 · Plano híbrido: a parte variável não é cobrada automaticamente ⚠️

A assinatura recorrente do gateway carrega **um valor fixo**
(`createSubscription({ valueMonthly })`). No Flex, a mensalidade de R$ 149,90
vai para o Asaas; os 0,5% sobre o faturamento são calculados no fechamento,
entram na fatura e aparecem para o cliente — **mas ninguém cobra**.

**Efeito.** Todo cliente no Flex é subcobrado na parte variável. O cliente não
é prejudicado; a receita é. E é invisível: a fatura existe e está certa, só
não vira cobrança.

**Está exposto no código** em `TermosContratacao.temParteVariavel`, para que
nenhum caminho novo de contratação possa ignorá-lo por descuido.

**Deixou de ser invisível (07/12).** A parte variável virou um `kind`
próprio na fatura — `participacao`, separada de `assinatura` — e
`/admin/faturas` soma essas linhas e abre com um aviso em vermelho dizendo
quanto foi faturado e não cobrado. Somado pela LINHA, não recalculado dos
bps: com teto, o recálculo divergiria da fatura que o cliente recebeu. Hoje
o número é R$ 0,00 porque nenhum contrato híbrido existe ainda; o ponto é que
ele não possa começar a crescer em silêncio. Ver D33.

**O que destrava.** A etapa 1.9 (homologação Asaas da fatura detalhada), que
depende da credencial de homologação. Enquanto isso, vender Flex é uma
decisão comercial consciente: a diferença fica a receber.

---

## T4 · O comparativo DENTRO do app ainda lê o catálogo TypeScript ✅ RESOLVIDO (07/12)

`/espaco/[slug]/assinatura` → "Escolha seu plano" continua montado sobre
`PLAN_CATALOG`, e a troca de plano (`changePlanAction` →
`createExternalSubscription`) valida com `planById`.

**Por que não foi junto.** A etapa 1.10 converteu o funil de AQUISIÇÃO
(`/precos`, JSON-LD, onboarding), onde a divergência entre vitrine e cobrança
custa credibilidade e dinheiro na entrada. A troca de plano mexe no caminho de
promoção de contrato de quem JÁ PAGA (`applyGatewayEvent`, `pendingPlan`,
cancelamento da assinatura anterior no gateway) — é uma unidade de trabalho
própria, e meter metade dela no mesmo passo era o jeito de quebrar cobrança de
cliente ativo.

**Efeito, enquanto durou.** Um cliente no Flex abria a tela de assinatura e
via Teste/Professional/Business/Enterprise como opções de troca.

**Resolvido** no passo seguinte: o comparativo, `changePlan`,
`createExternalSubscription` e `applyGatewayEvent` passaram todos para a
vitrine, e a versão é capturada no checkout (D27). Ver o progresso de 07/12.
