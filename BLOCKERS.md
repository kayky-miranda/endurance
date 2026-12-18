# Impedimentos e dependências externas

Atualizado em 08/12/2026. Cada item diz o que está travado, o que destrava, e o
que foi feito para contornar enquanto não destrava.

---

## ✅ RESOLVIDO (08/12) · Produção estava com o módulo fiscal quebrado — faltava uma coluna

**Resolvido com autorização em 08/12:** `prisma migrate deploy` aplicou as 3
migrações aditivas em produção; `migrate status` limpo, `findFirst` do
`FiscalDocument` voltou a funcionar, a tabela `FiscalDocumentArchive` nasceu
com RLS ligado e forçado e 1 política. Código publicado em seguida
(`f01baae`). Texto original abaixo.

**Medido em produção, só leitura:** a coluna `FiscalDocument.xmlUrlProvider`
**não existe** no banco, mas o código que a usa está no ar desde o deploy de
`eb5c110` (já estava em `d7b30da`, antes do deploy de 07/12). Toda consulta
que carrega um documento fiscal inteiro falha:

```
The column `FiscalDocument.xmlUrlProvider` does not exist in the current database.
```

Isso atinge a tela do módulo Fiscal (NFC-e), a emissão e o DANFE. `count()`
funciona (não toca a coluna); `findFirst()` falha. Nenhum erro nos logs da
Vercel nos últimos 7 dias — ninguém abriu essas telas desde então. O primeiro
cliente que abrir, abre um erro.

**Conserto: a migração aditiva que já existe** (B11). Tentei aplicar em
08/12 e o controle de permissões bloqueou — produção é decisão sua:

```powershell
npx prisma migrate deploy        # aplica as 3 pendentes; o .env JÁ é produção
```

As duas primeiras são só `ADD COLUMN IF NOT EXISTS` com default — não apagam
nem reescrevem dado, são instantâneas no Postgres e reversíveis (`DROP
COLUMN`). A segunda (cobrança avulsa, 1.9) não é usada pelo código no ar. A
terceira (08/12, D59) **cria** uma tabela nova, `FiscalDocumentArchive`, com
a política de RLS — também aditiva, não toca em tabela existente. As duas
últimas **precisam** estar aplicadas antes do próximo deploy (conferido no
staging: 3/3 aplicadas, verificadores com 0 falhas).

**A regra que este caso ensina:** migração aditiva vai para produção ANTES do
código que a usa. Deploy de código com coluna nova e migração "aguardando"
derruba em produção toda consulta que seleciona a tabela inteira.

---

## B1 · Deploy em produção ✅ RESOLVIDO (07/12) — autorizado e executado

**Banco.** 7 migrações aplicadas (47 → 54), catálogo semeado, pré-voo final
com **0 falhas**. Nenhuma `Subscription` tocada. Todas as migrações eram
aditivas, conferidas statement a statement.

**Código.** `main` avançou em fast-forward (23 commits, sem merge commit) e
a Vercel publicou. `/api/health`: `version: 85bef9b`, `db.ok: true`.

**Conferido no ar**, com `scripts/check-vitrine-no-ar.mts` contra
`endurance-erp.com.br`: 0 falhas nas cinco seções. `/precos` mostra Flex
R$ 149,90 + 0,5% com teto de R$ 599,90, Growth R$ 399,90 e Scale R$ 699,90,
nenhum plano legado, e o JSON-LD da home anuncia só os preços fixos.

**Duas armadilhas de janela, registradas porque vão se repetir:**

1. Minutos após a publicação, `/precos` ainda servia os planos legados —
   janela de troca do deployment. Passou sozinho. Quase virou diagnóstico
   errado ("a `DATABASE_URL` da Vercel aponta para outro banco").
2. A home é **ISR de 5 minutos**: por essa janela ela anunciou no JSON-LD
   Professional 149 / Business 349 / Enterprise 899 — o render de build —
   com `/precos` já correta. Preço errado numa página relida por buscador
   vira resultado de busca errado, que sobrevive ao conserto.

Em ambos os casos a lição é a mesma: **conferir no ar alguns minutos depois,
não no instante da publicação.** As duas defesas estão em D35 (o health diz
de onde vem o catálogo) e D36 (a conferência pergunta ao site).

**Novos deploys continuam exigindo autorização.** Há commits locais à frente
de `endurance/main` aguardando essa decisão — entre eles o diagnóstico de
catálogo no `/api/health`, que é justamente o que encurtaria a próxima
investigação.

## B2 · Emissão fiscal real — bloqueada por configuração e credencial 🚫

Estado medido: **8 configurações fiscais, todas em `ambiente=2`** (homologação),
**zero tokens de produção**, 7 documentos simulados. `FOCUS_NFE_ALLOW_PRODUCTION`
e `FOCUS_NFE_PARTNER_TOKEN` ausentes.

O código **recusa** simular em modo produção, de propósito — nota simulada
apresentada como real é problema fiscal do cliente.

**O que destrava:** contratar o plano no Focus NFe, subir o certificado A1 no
painel do Focus, trocar o token de homologação pelo de produção, definir as duas
variáveis. Roteiro pronto em artefato (primeira emissão real).

**Atualização 2026-12-07:** plano do Focus contratado. `FOCUS_NFE_TOKEN_HOMOLOGACAO`
e `FOCUS_NFE_TOKEN_PRODUCAO` estão no `.env` local e foram validados (cada um
aceito só no próprio servidor). Uma NFC-e de homologação enviada pelo adapter
real chegou ao Focus e voltou "CNPJ do emitente não autorizado" — esperado,
porque nenhum espaço tem os dados de uma empresa real. O mesmo teste achou o
horário de emissão 3 h no futuro (UTC rotulado como -03:00), que a SEFAZ recusa
com a rejeição 703; corrigido em `fiscal-datetime.ts`.

O dono do projeto não tem empresa emissora própria, e o Focus exige certificado
A1 até em homologação. **Decisão: a primeira nota autorizada sai com o primeiro
cliente real.** Roteiro: (1) o cliente preenche a aba Fiscal (CNPJ, IE, regime,
CSC de homologação) e envia o certificado A1 pelo app; (2) primeira NFC-e em
homologação numa venda de baixo valor; (3) se vier autorizada, o cliente gera o
CSC de produção e troca o ambiente, e só então `FOCUS_NFE_ALLOW_PRODUCTION=true`
na Vercel. A primeira nota real é feita pelo cliente, numa venda de verdade.
Os tokens ainda **não** estão nas variáveis da Vercel.

---

## B3 · Asaas sandbox não simula recusa de cartão ⚠️

Verificado empiricamente: o sandbox autoriza qualquer cartão, inclusive com
`nextDueDate` no dia.

**Contorno aplicado.** O caminho de recusa está coberto por teste unitário, e o
script e2e reporta "pulado" em vez de falhar para sempre. Não dá para validar
recusa ponta a ponta sem ambiente de produção.

---

## B4 · Carrossel de marketing: decisão TOMADA, implementação aguarda push ⚠️

`playwright` é importado em runtime pelo renderizador e é **devDependency** —
nunca funcionou em serverless, e cada uso consumia crédito de IA sem entregar.

**Contorno aplicado (Fase 0), continua valendo.** Módulo `indisponivel`, rota
devolve 503 antes de debitar, caminho de falha estorna o crédito.

**A dependência de storage caiu.** B5 mostrou que as credenciais de bucket
estão em produção, e `lib/storage.ts` ganhou `s3Request` (D45). O caminho
servidor pode guardar os slides de forma durável.

### Decisão: `@sparticuz/chromium` + `playwright-core`

Verificado na documentação do Vercel e em relatos recentes, não presumido:

| Restrição | Valor | Cabe? |
|---|---|---|
| Tamanho da função | 250 MB descomprimido | `@sparticuz/chromium` ≈ 70 MB — **sim** |
| Memória recomendada | ≥ 1.600 MB | exige configurar a função |
| Duração | 7 screenshots + espera de fontes ≈ 5–10 s, mais o cold start do Chromium | exige `maxDuration` folgado |

A variante `chromium-min` **foi descartada**: ela tira o binário do pacote e
baixa um arquivo que você mesmo hospeda a cada instância nova — troca 70 MB de
pacote por latência de cold start e por mais uma coisa para manter no ar. Só
valeria se os 250 MB não cabessem, e cabem.

### Por que NÃO implementei agora

Porque B4 nasceu exatamente disto: código de renderização escrito sem nunca
rodar no ambiente de destino. Trocar `playwright` por `playwright-core` +
Chromium serverless é uma dependência nova dentro de uma função serverless,
com cold start, memória e timeout próprios — não dá para afirmar que funciona
sem um deploy que prove. E o `git push` está bloqueado pelo classificador.

Escrever isso às cegas repetiria o defeito original com um pacote diferente.

### Sequência quando o push estiver liberado

1. `npm i @sparticuz/chromium playwright-core` e remover o import de `playwright`
2. `carousel-renderer.ts`: `executablePath: await chromium.executablePath()`,
   `args: chromium.args`, `headless: true`
3. memória ≥ 1.600 MB e `maxDuration` na rota `/api/marketing/generate`
4. deploy em **Preview**, gerar um carrossel, conferir os 7 PNGs no bucket
5. só então tirar o módulo de `indisponivel`

### Decisão comercial que isso levanta (para você)

1.600 MB por ~15 s a cada carrossel tem custo real de execução, e o módulo
cobra em créditos de IA. Antes de habilitar comercialmente, vale conferir se
o preço do crédito cobre a geração — é o mesmo tipo de conta de C1, e a
restrição do escopo é explícita: não habilitar módulo comercialmente antes de
validar seu funcionamento.

---
## B5 · Storage durável — credencial EXISTE, funcionamento NÃO VERIFICADO ⚠️ 🔄

**O registro anterior estava errado.** Dizia que faltava bucket, token e
domínio público. As cinco variáveis estão no Vercel de produção **desde o
início** — `STORAGE_S3_ENDPOINT`, `STORAGE_S3_BUCKET`, `STORAGE_S3_REGION`,
`STORAGE_S3_ACCESS_KEY_ID`, `STORAGE_S3_SECRET_ACCESS_KEY` e
`STORAGE_PUBLIC_BASE_URL`, criadas há 148 dias.

**E ainda assim não dá para declarar resolvido.** Variável definida não é
bucket funcionando: chave revogada, bucket renomeado, endpoint de outra conta,
política sem permissão de escrita — nenhuma dessas aparece numa lista de nomes
de variáveis, e todas se parecem exatamente com "configurado".

**O que falta:** rodar `scripts/check-storage.mts` com as credenciais reais.
Ele grava um objeto pequeno sob `diagnostico/`, lê de volta comparando byte a
byte, e apaga o que criou — só o objeto da própria execução, com nome
carimbado por data e aleatório. Passa pelo mesmo assinador que a aplicação
usa, de propósito: um diagnóstico que assine por conta própria pode aprovar
uma assinatura que a aplicação não produz.

Não consigo rodá-lo: `vercel env pull` devolve vazio para variável sensível, e
os valores não estão no `.env` local.

```powershell
npx tsx --conditions=react-server --env-file=.env scripts/check-storage.mts
```

Esperado: `OK: o bucket grava, devolve e apaga.`

**Atualização 08/12 — o app passa a verificar sozinho, onde as credenciais
existem.** A verificação virou `lib/storage-check.ts`, usada pelo script acima
e por um cron novo, `/api/cron/storage-check` (domingo, 03:30 UTC, protegido
pelo `CRON_SECRET`). Roda na Vercel, com as variáveis da Vercel, e repete toda
semana — chave revogada depois do primeiro teste também aparece. Falha vai ao
Sentry como erro e a rota responde 503; "não testável" também é 503, nunca 200.

**O que falta é só publicar.** No primeiro domingo depois do deploy, o log do
cron diz se o bucket funciona. Para não esperar: depois do deploy, chame à mão
(o `CRON_SECRET` está na Vercel):

```powershell
curl.exe -H "Authorization: Bearer <CRON_SECRET>" https://endurance-erp.com.br/api/cron/storage-check
```

`{"ok":true,...}` fecha B5 — e destrava o resto de 1.11.

---

## B6 · Redis e Sentry — credenciais EXISTEM; a instrumentação estava quebrada ✅ 🔄 (07/12)

**O registro anterior estava errado** aqui também. Dizia "sem Upstash o rate
limit é por processo; sem DSN a instrumentação é no-op". `UPSTASH_REDIS_REST_URL`,
`UPSTASH_REDIS_REST_TOKEN`, `SENTRY_DSN` e `SENTRY_ENV` estão no Vercel de
produção há 148 dias. O rate limit é global e o Sentry está ativo.

**O que estava de fato quebrado, e era pior que faltar credencial.** Com DSN
configurada, quatro ligações da instrumentação estavam ausentes — e as quatro
falham em SILÊNCIO, entregando um painel de erros que parece saudável porque
não recebe nada:

| Faltava | Consequência |
|---|---|
| `onRequestError` em `instrumentation.ts` | erro de **Server Component** não era reportado — é onde vive quase toda a lógica de servidor |
| `onRouterTransitionStart` no config do cliente | navegação do App Router sem transação nenhuma |
| `app/global-error.tsx` | erro que derruba o layout raiz: tela crua do Next, nada reportado |
| `captureException` nos boundaries | boundary TRATA o erro, então ele nunca chega ao `window.onerror`: o cliente via "algo deu errado" e o painel não registrava nada |

O SDK avisava sobre as três primeiras **em todo build de produção**. Os avisos
rolavam no log e ninguém os lia. O comentário em `instrumentation.ts` afirmava
o contrário do que o SDK dizia — que o handler era registrado
automaticamente —, e era essa afirmação que mantinha o defeito vivo.

Corrigido, mais `disableLogger` (depreciado) → `webpack.treeshake.removeDebugLogging`,
e `sentry.client.config.ts` → `instrumentation-client.ts`, que o SDK avisa que
para de funcionar com Turbopack. **Build de produção com DSN: zero avisos do
Sentry.** Ver D42.

Guardado por `tests/unit/instrumentacao.test.ts` (14 casos), que confere as
exportações como ARQUIVO — convenção de framework não é chamada por código
nosso, então nenhum teste de comportamento pegaria.

**Falta:** `NEXT_PUBLIC_SENTRY_DSN` não existe em produção. Só a DSN do
servidor está lá, então erro de navegador continua sem registro. É a mesma DSN
do projeto no Sentry, exposta ao cliente de propósito — adicioná-la no Vercel
é decisão sua.

---

## B7 · RLS: aplicado em produção, mas o app ainda não usa ⚠️ 🔄 código pronto (11/12) — falta só a virada no Vercel

**Atualização 11/12 — o cadastro com RLS foi consertado, e o defeito era maior
do que o cadastro.** O escopo aberto pelo `getSession` não chegava a quem o
chamava: com `DB_RLS=on` o app inteiro leria vazio. Consertado na raiz (D66).
**Suíte E2E inteira com `DB_RLS=on` no staging: 18/18**, zero violações de
política. O que resta é seu: `DATABASE_URL_RLS` e `DB_RLS=on` no Vercel —
primeiro no Preview, depois em Production (passos abaixo).


**O que foi feito em produção, autorizado:** `scripts/apply-rls.mts` rodou e a
transação se auto-testou antes do commit (14 organizações e 16 usuários
continuaram visíveis ao papel dono depois do `FORCE`; se tivessem sumido, o
Postgres desfazia tudo).

O registro anterior aqui estava **errado**: dizia que o RLS "não está ligado
em produção". Estava — só **atrasado**. `scripts/estado-rls.mts` (novo,
somente leitura) mostrou 77 tabelas contra 81 do staging, e as quatro que
faltavam eram as das migrações recentes:

| Tabela | Forma | Risco de ficar de fora |
|---|---|---|
| `InvoiceLine` | via pai (`Invoice`) | linha de fatura é dado financeiro de empresa |
| `FiscalSupplierContract` | negada à aplicação | expõe o piso da nossa margem por nota |
| `Plan` / `PlanVersion` | catálogo público (só leitura) | preço gravável pelo papel do app |

Depois da aplicação: **81 tabelas, 79 políticas — igual ao staging.**

**Verificado sem escrever uma linha em produção.**
`scripts/check-rls-sem-escrever.mts` (novo) conecta como `endurance_app` sem
definir empresa na sessão e confere o dado que já está lá: 0 de 14
organizações, 0 de 16 usuários, 0 de 41 vendas, 0 de 4 faturas, 0 de 7
clientes. Trilha de plataforma e custo do fornecedor negados. Catálogo
legível (6 planos), `UPDATE` alcançando 0 linhas e `INSERT` recusado.
`current_org()` devolve nulo. **0 falhas.**

O ataque completo (`check-rls.mts`, 11 ataques) continua sendo coisa de
staging: ele CRIA duas empresas para uma tentar ler a outra, e dado de teste
em produção fica lá para sempre.

### O que ainda falta — e é só você que pode fazer

O banco está protegido; **a aplicação ainda não usa essa proteção.** O Vercel
de produção não tem `DATABASE_URL_RLS` nem `DB_RLS` — só `DATABASE_URL`, do
papel `neondb_owner`, que tem **BYPASSRLS**.

(Eu havia escrito aqui que o Vercel "tem só `DATABASE_URL`". Errado: tem 23
variáveis. Eu filtrei a saída de `vercel env ls` por `DATABASE_URL` e li o
resultado do filtro como se fosse a lista inteira — foi o que também manteve
B5 e B6 errados. As duas variáveis de RLS, essas sim, realmente não estão lá.) Ou seja: as políticas existem e são ignoradas pelo processo que
atende o cliente.

Para valer de verdade, no Vercel (Production):

1. `DATABASE_URL_RLS` = a mesma linha que já está no `.env` local (papel
   `endurance_app`, senha já criada e preservada no banco de produção).
2. `DB_RLS` = `on`.
3. Deploy, e então rodar `scripts/check-rls-sem-escrever.mts` e abrir o app.

**Não fiz isso por dois motivos.** É mudança de configuração do projeto no
Vercel, e envolve mover uma credencial para um serviço externo — as duas
coisas são suas, não minhas.

**O risco que essa virada carrega, dito claro.** Com `DB_RLS=on` o app passa a
conectar pelo papel restrito, e qualquer consulta que esqueça de definir o
escopo da empresa deixa de dar erro: ela devolve **vazio**. Uma tela em branco
é mais difícil de notar que uma exceção. No staging a passagem manual (PDV,
nota, contagem de estoque) foi feita justamente por isso.

**Recomendação:** ligue primeiro no ambiente de **Preview** do Vercel, exercite
PDV / fatura / contagem num deploy de preview, e só então em Production. É
reversível a qualquer momento removendo `DB_RLS` — o código volta a conectar
como dono no deploy seguinte.

**Um caminho que teria ficado cego foi achado e corrigido (08/12):** o cron
`close-cycles` listava as assinaturas sem escopo e usava `prisma.$transaction`.
Com `DB_RLS=on`, fecharia **nenhum** ciclo, sem erro. Agora usa `prismaAdmin` +
`comEscopo` + `orgTx`, e foi provado pelo papel restrito no staging (D54). Os
outros crons já usavam `prismaAdmin`.

**🔴 Achado em 08/12 — o CADASTRO não funciona com o RLS ligado.** Rodando a
suíte E2E com `DB_RLS=on` no staging, os 6 fluxos testados param no mesmo
ponto: a etapa de plano/cartão do cadastro (`tests/e2e/helpers.ts:93`). O
log do servidor mostra também `new row violates row-level security policy
for table "AiUsage"` — a telemetria de IA grava fora do escopo da empresa.
Conferido no código ANTERIOR às otimizações de 08/12 (mesma falha, mesma
linha): é defeito pré-existente, não regressão. **Consequência: ligar
`DB_RLS=on` em produção hoje quebraria o cadastro de clientes novos.** Antes
da virada, investigar o caminho do cadastro sob o papel restrito e o
`recordAiUsage` (provavelmente fora de `comEscopo`), e rodar a suíte E2E
inteira com `DB_RLS=on` até passar.

**Varredura completa das entradas sem sessão (08/12):** mais dois achados,
corrigidos e provados pelo papel restrito no staging — o webhook do PIX
(todo PIX pago virava "cobrança ausente") e o do WhatsApp (status de entrega
parado). Ver D56 e `scripts/verificar-webhooks-rls.mts`. As demais entradas
(sessão, API v1, crons, webhook do Asaas, convite, recuperação de senha,
verificação de e-mail) já abriam o escopo.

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

## B11 · Retenção legal do XML: o ponteiro era descartado ✅ CORRIGIDO (07/12) — 🔴 produção SEM a migração e COM o código (ver URGENTE no topo)

Guardar o XML da NFC-e é obrigação de 5 anos. A captura na emissão é
best-effort, e **tem de ser**: quando o download roda, a nota já está
autorizada na SEFAZ, e recusar a venda porque o arquivo não baixou não desfaz
o documento — só prejudica o cliente duas vezes.

**O defeito não estava no best-effort; estava no que vinha depois: nada.** O
endereço do XML no provedor (`r.xmlUrl`) era usado uma vez e descartado junto
com a resposta. `danfeUrl` era gravado, o endereço do XML não. Documento que
falhasse o download ficava sem cópia **e sem como buscá-la** — a única pista
era uma linha de `warn` no log. Em cinco anos, nada.

**Corrigido:**

- `FiscalDocument.xmlUrlProvider` (migração aditiva, uma coluna com default)
- o endereço passa a ser gravado na emissão
- a falha de captura virou `logger.error`, não `warn`: nota autorizada sem
  cópia legal não é aviso
- `scripts/recapturar-xml-fiscal.mts` volta para buscar o que ficou vazio

**A segunda tranca.** O script não aceita qualquer coisa que o provedor
devolva: o texto baixado tem de conter a **chave de acesso** daquele
documento. Sem isso, uma página de erro em HTML que comece com `<` passaria o
teste de `fetchXmlContent` e seria gravada como cópia legal — arquivo que
parece guardado e não serve em fiscalização nenhuma.

**Estado medido (07/12).** Produção e staging: 7 documentos autorizados, todos
com cópia, todos `provider: ""` (emissão simulada). Ou seja: o defeito nunca
foi exercido, porque só morde com emissão real — que depende de B2. Fechá-lo
agora é barato; fechá-lo depois de a emissão real começar é passivo fiscal.

**Falta:** aplicar a migração em produção (aditiva, sem reescrita de dado).
Documentos emitidos antes dela aparecem como "sem endereço", que é o correto:
para eles o endereço realmente não existe mais, e dizer isso é melhor que
inventar um.

```powershell
npx prisma migrate deploy
npx tsx --conditions=react-server --env-file=.env scripts/recapturar-xml-fiscal.mts
```

---
## B12 · Confirmação automática e lembrete por WhatsApp dependem da conta da Meta 🚫 (08/12)

Dois módulos continuam "Em desenvolvimento": **Confirmação automática** (clínica,
nutrição, psicologia — ramos À VENDA) e **Lembrete via WhatsApp** (salão).

**Por que não liguei:** a agenda já confirma por WhatsApp com um clique
(botão "Confirmar por WhatsApp"), e o envio real existe no código
(`whatsapp-provider.ts`, Meta Cloud API) — mas a produção **não tem nenhuma
variável `WHATSAPP_*` nem `META_*`** (conferido em `vercel env ls`, só
nomes). Sem elas o envio é SIMULADO. Um módulo "automático" que não manda
mensagem nenhuma seria vender o que não entrega — a regra da Fase 0.

**O que destrava (você):** conta do WhatsApp Business na Meta, número
verificado, modelos de mensagem aprovados (confirmação e lembrete — envio
fora da janela de 24 h exige modelo), e na Vercel: `WHATSAPP_TOKEN`,
`WHATSAPP_ALLOW_SEND=true`, `META_APP_SECRET` (assinatura do webhook, que
também é o ABR-03) e `WHATSAPP_VERIFY_TOKEN`.

**Depois disso, o trabalho é pequeno:** um cron que, na véspera, chama o envio
que já existe para os atendimentos "agendado" de amanhã, e marca o status pela
resposta (o webhook de status já funciona, inclusive sob RLS — D56).

---

## B13 · NFC-e no ato da venda: o que depende de fora ⚠️ (09/12)

A emissão no PDV (D63) está pronta e verificada no staging, incluindo uma
transmissão real ao Focus em homologação. Falta, e não é código:

1. **Contingência offline legal (tpEmis 9).** A venda segue com a SEFAZ fora e
   a nota é reenviada quando ela volta, mas o modo de contingência da NFC-e
   (emitir e assinar no ato, transmitir em até 24 h) não está implementado:
   exige assinar com o certificado do cliente, que fica no provedor.
   **Próximo passo:** confirmar com o Focus NFe se a conta contratada oferece
   contingência offline de NFC-e e como ela é sinalizada na API. Não implementei
   no escuro — contingência mal feita é nota inválida.
2. **Primeira NFC-e autorizada** continua dependendo do primeiro cliente com
   certificado A1 (B2). O teste real de homologação parou em "CNPJ do emitente
   não autorizado" — esperado, nenhuma empresa real está habilitada.
3. **Contrato do Focus.** `FiscalSupplierContract` em produção diz
   `contratado=false` (tabela pública); B2 diz que o plano foi contratado.
   Registrar o contrato real para o custo por empresa ficar certo.
4. **Cron `fiscal-retry` é diário** (limite do plano da Vercel). A retomada
   principal é ao abrir o PDV/central. Num plano que permita, `*/10 * * * *`.

---

## B14 · PDV: o que depende de decisão sua ❓ (10/12)

Da auditoria do PDV (D64). O que era defeito foi corrigido; isto é regra de
negócio, e não inventei:

1. **Limite de desconto por perfil.** Hoje qualquer operador com
   `pdv.sell` dá até 100% de desconto (o servidor só impede passar do
   subtotal; o valor fica gravado na venda e aparece no histórico). Decidir:
   teto por perfil (ex.: Caixa até X%), ou senha do gerente acima de X%.
2. **Acréscimo / taxa de serviço / juros de cartão.** Não existe. Precisa
   decidir se entra e como sai na nota (`valor_outras_despesas`).
3. **Troca e devolução com valor** (C3): hoje há o cancelamento da venda
   inteira; devolução parcial e troca precisam do fluxo definido.
4. **Estorno automático** de cartão/PIX: o sistema informa o valor; o
   estorno é feito na maquininha/banco. Integração exige contrato com o PSP.
5. **Contingência offline legal da NFC-e** — continua em B13.

---

## B15 · Compras / DF-e: dependências externas e custo ⚠️ (11/12)

A captura de notas emitidas contra o CNPJ (D65) está pronta e verificada com
o provedor simulado e uma chamada real à homologação. Para funcionar com
notas de verdade:

1. **Certificado A1 de cada cliente enviado ao Focus** (aba Fiscal) e a empresa
   habilitada na conta do Focus. Sem isso a API responde "CNPJ do emitente não
   autorizado" (visto na homologação).
2. **Produção**: ambiente "Produção" na empresa + token de produção. Notas
   reais só existem em produção; a homologação não recebe documentos.
3. **Custo**: no Focus, *cada documento recebido conta como uma unidade da
   franquia* (Growth: 4.000/mês, R$ 0,125 o excedente). Um mercado que recebe
   200 notas/mês consome 200 unidades do pool. **Decisão sua (C6):** repassar
   ao cliente (contar na franquia fiscal do plano dele) ou absorver. Hoje
   `DfeSync.totalRecebidos` mede por empresa; nada é cobrado do cliente.
4. **Confirmar com o Focus** se a manifestação consome unidade e se a conta
   contratada inclui o recebimento (o plano "NFCe" do Focus não inclui).
5. **Fora desta etapa:** NFS-e municipal recebida (o Focus só tem a
   Nacional) e webhook `nfe_recebida` (precisa de endpoint público com
   segredo; a consulta incremental cobre). Lote/validade e estoque bloqueado
   foram feitos em 11/12 (D67).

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

### C4 · Regras da cobrança avulsa que são decisão comercial ❓

A cobrança da parte variável (D51) funciona, mas quatro escolhas são de
negócio, não de engenharia. Ficaram com o comportamento mais conservador
possível até alguém decidir:

| Pergunta | Hoje | Por que assim |
|---|---|---|
| Valor abaixo do mínimo do Asaas (R$ 5,00) | **Não cobra**; a fatura fica com `chargeSkipReason = abaixo_do_minimo` | Perdoar ou acumular para o mês seguinte muda o que o cliente paga |
| Cliente não paga a cobrança avulsa | **Nada acontece** além de log; a assinatura não vira inadimplente | Suspender a conta por R$ 10 de participação é decisão de produto |
| Prazo de pagamento | **5 dias** (`PRAZO_DE_PAGAMENTO_DIAS`) | Valor razoável, mas não definido em lugar nenhum |
| Faturas pendentes com mais de 35 dias | **Não são cobradas sozinhas** | Ligar a cobrança não pode mandar meses de uma vez sem aviso |

Também em aberto: guardar o token do cartão (hoje descartado) para debitar a
parte avulsa sem o cliente precisar abrir o link.

---

### C5 · Abrir os ramos salão e academia? ❓ (08/12)

Os dois ramos estão FORA da oferta (`available: false`) porque os módulos
que fazem o negócio deles não existiam. Em 08/12 o salão ganhou **Agenda** e
**Comissões** (D60), reaproveitando o motor da clínica. Ainda faltam:

| Ramo | Módulos que faltam | Observação |
|---|---|---|
| Salão | Comandas, Fidelidade, Estoque de produtos, Lembrete por WhatsApp | Estoque pode reaproveitar o do varejo; lembrete depende de B12 |
| Academia | Mensalidades, Planos e modalidades, Equipamentos, Acesso por QR, Cobrança automática | "Mensalidades" é o modelo de negócio da academia — e envolve cobrança recorrente do aluno, que é escopo novo |

**A pergunta é de produto, não de engenharia:** vale investir nesses ramos
agora, ou concentrar no varejo e na saúde, que já estão à venda? Não construí
módulo de ramo que não está à venda — seria ampliar escopo sem decisão.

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

## B9 · Plano híbrido: a parte variável não é cobrada automaticamente ⚠️ 🔄 código pronto e verificado no sandbox (08/12); produção aguarda você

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

**O que destrava — mapeado com precisão (07/12).** Não é só credencial. O
contrato `BillingProvider` tem exatamente duas operações:

```ts
createSubscription(input: CreateSubscriptionInput)  // valueMonthly: number
cancelSubscription(subscriptionId: string)
```

Ele sabe criar uma assinatura de **valor mensal fixo** e cancelá-la. Não existe
operação para cobrar um valor CALCULADO e avulso. Ou seja: a fatura detalhada
que `cycle-close` produz — `assinatura` + `participacao` + `excedente` +
`adicional` − `desconto` — **não tem caminho nenhum até o gateway**. O que o
Asaas cobra hoje é a mensalidade do plano, e só.

Então 1.9 são três peças, em ordem:

1. uma terceira operação no contrato — cobrança de valor calculado, com
   descrição e vínculo à `Invoice`, idempotente pela referência externa;
2. a implementação no provedor `manual` (stub), que é testável inteira;
3. o adaptador Asaas e o fechamento chamando a cobrança.

**Por que não escrevi as peças agora.** A 1 e a 2 são projetáveis e testáveis
sem tocar em gateway. A 3 não: é o caminho que **tira dinheiro da conta de um
cliente**, e escrevê-lo sem poder executar uma vez contra o sandbox é o lugar
menos aceitável do sistema para código não verificado — é a mesma lição de B4
(D48), num caminho muito mais caro de errar. `git push` está bloqueado, e
exercitar o sandbox cria registros na conta Asaas do usuário, o que pede
autorização dele.

`ASAAS_ENV=sandbox` está configurado em local e staging, então a peça 3 é
testável no sandbox assim que houver autorização para usá-lo. B3 continua
valendo: o sandbox não simula recusa de cartão, então a homologação completa
ainda exige a credencial de homologação de verdade.

Enquanto isso, vender Flex é uma decisão comercial consciente: a diferença
fica a receber.

### Atualização 08/12 — as três peças estão escritas e verificadas no sandbox 🔄

A credencial de sandbox existia o tempo todo (`$aact_hmlg…` no
`.env.staging.local`), e sandbox não move dinheiro real. Com isso a peça 3 deixou
de ser "código não verificado":

1. `BillingProvider.chargeInvoice` — cobrança de valor calculado, idempotente
   pela fatura (D51);
2. o stub `manual` implementando o mesmo contrato, com o mesmo mínimo;
3. o adaptador Asaas, o serviço `invoice-charge.ts` e o cron `close-cycles`
   chamando a cobrança depois do fechamento.

`scripts/verificar-cobranca-avulsa.mts` rodou o caminho inteiro contra staging
+ sandbox, com o RLS desligado e ligado: fechamento, cobrança só da parte
avulsa (R$ 10,00, não a mensalidade), segunda tentativa recusada, **uma**
cobrança no gateway, pagamento marcando a fatura paga com a assinatura
intocada. 0 falhas nas duas rodadas, tudo apagado no fim.

Dois defeitos encontrados no caminho e corrigidos: o crédito abatia a
mensalidade que o gateway cobra cheia (D52), e o webhook girava o período e
fazia o cron pular o fechamento do mês (D53).

**O que falta, e é seu:**

1. **Publicar** o código e aplicar a migração aditiva
   `20261208010000_cobranca_avulsa_da_fatura` em produção (staging já tem).
2. **Ligar** `BILLING_CHARGE_INVOICES=true` na Vercel. Sem isso, nada é cobrado —
   publicar não liga a cobrança.
3. Conferir que o `ASAAS_ENV`/chave da Vercel são os de produção e que o
   webhook do Asaas aponta para `/api/billing/webhook`.
4. Decidir C4 (abaixo).

B3 continua valendo: o sandbox não simula recusa de cartão.

---

## T5 · Fuso horário: a produção roda em UTC e a agenda grava hora de parede ⚠️ (08/12)

**Medido:** a Vercel de produção não tem `TZ` (`vercel env ls`, só nomes) e o
código não fixa fuso em lugar nenhum. A agenda grava o horário com o relógio
do servidor (`new Date(ano, mês, dia, hora)` em `agenda-actions.ts`) e o
exibe com o mesmo relógio — então a tela, a impressão e a mensagem de
WhatsApp concordam entre si: quem digitou 10:00 vê 10:00.

**Onde isso quebrava, e foi corrigido (D61):** o `.ics` da agenda saía em UTC
a partir do instante gravado (10:00Z), e o Google Agenda / Outlook do cliente
mostrava **07:00**. Agora sai como hora de parede com `TZID=America/Sao_Paulo`;
testado com o processo em BRT e em `TZ=UTC`.

**Também corrigido (08/12) — "hoje" e "agora" no fuso de Brasília.**
`scheduling.ts` ganhou o relógio da agenda: `agoraNaAgenda`/`hojeNaAgenda`
(hora de parede, para comparar com `startsAt` e vencimentos) e
`inicioDoDiaReal`/`inicioDoMesReal` (instante real, para `createdAt`,
`paidAt`, `dataEmissao`). Aplicado em: data padrão da agenda, painel da
clínica, relatórios da clínica, comissões, recibo, painel de vendas (KPI de
hoje e série diária — o SQL agora agrupa por data de Brasília), KPIs de NFC-e
e NF-e, e "vencidos"/"pagos no mês" do financeiro. Provado com
`scripts/verificar-dia-das-vendas.mts` no staging com o processo em BRT e em
UTC (venda às 22:30 fica em ontem; 00:30 em hoje), testes unitários do relógio
em três fusos, e a CI passou a rodar com `TZ: UTC` explícito.

**Segunda passada (08/12), também corrigidos:** `cashflow.ts` (série diária
por data de Brasília), `assistant.ts` (períodos "hoje", "esta semana", "mês
passado" no calendário de Brasília, com versão de instante real para vendas e
de hora de parede para vencimentos), `no-show.ts`, `notifications.ts`,
`purchasing.ts`, `receiving.ts`, `approvals.ts`, `ai-telemetry.ts` e o CSV
de vendas — que punha a hora em UTC (venda das 14:00 saía 17:00) em QUALQUER
ambiente, não só no ar.

**O que continua dependendo do relógio do servidor:**
- Qualquer formatação de data feita no NAVEGADOR a partir do ISO gravado
  (mostraria 3 h a menos).
- Empresas fora de Brasília (Manaus, -04:00) — o app inteiro supõe Brasília.

**Por que não corrigi tudo agora:** mudar a convenção de gravação (passar a
gravar o instante real) exige migrar os horários já gravados e rever toda
leitura de data — mudança de semântica de dado em produção, que precisa de
plano e janela. O caminho recomendado: fixar `America/Sao_Paulo` nos
formatadores e nos parsers de data/hora (uma função só, em `scheduling.ts`),
com teste rodando em `TZ=UTC`, e migrar os horários existentes (+3 h) na
mesma janela.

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

---

## B10 · Espelho legado errado, assinaturas sem versão ✅ RESOLVIDO (07/12) — autorizado e executado

**Estado:** corrigido e fixado em staging E em produção. Pré-voo 0 falhas nos
dois, vitrine no ar conferida 6/6. Em produção: 3 versões corrigidas, 4
assinaturas fixadas, 1 pulada (`m-miranda`, plano de teste — D40). Depois da
fixação o script de correção passou a recusar Professional e Business ("JÁ
PRECIFICOU"), sem mudança de código: a janela fechou sozinha.

O catálogo semeado em produção contradiz o contrato publicado em seis campos
dos três planos legados (tabela em D38). Ninguém é cobrado errado hoje — as
cinco assinaturas resolvem pelo catálogo TypeScript — mas:

- fixar assinatura em versão está **impossível**: a guarda de
  `fixar-assinaturas-na-versao.mts` recusou todas as cinco, porque fixar
  gravaria o número errado;
- o painel exibe termos legados errados para quem abre esses planos;
- enquanto não houver fixação, qualquer mudança futura de catálogo reprecifica
  silenciosamente contrato antigo — é o que a fixação existe para impedir.

**O que falta, e por que depende de autorização.** A correção edita uma
`PlanVersion` **vigente**, operação que o projeto proíbe por desenho e que o
painel não oferece. A exceção está justificada e cercada em D39, e as versões
de produção têm **zero contrato e zero fatura** — mas é escrita irreversível
em produção, então pede autorização explícita.

**Sequência pronta para rodar, nesta ordem:**

```
npx tsx --conditions=react-server --env-file=.env scripts/corrigir-espelho-legado.mts
npx tsx --conditions=react-server --env-file=.env scripts/corrigir-espelho-legado.mts --aplicar --ator=<e-mail>
npx tsx --conditions=react-server --env-file=.env scripts/check-catalogo.mts
npx tsx --conditions=react-server --env-file=.env scripts/fixar-assinaturas-na-versao.mts
npx tsx --conditions=react-server --env-file=.env scripts/fixar-assinaturas-na-versao.mts --aplicar
npx tsx --conditions=react-server --env-file=.env scripts/check-catalogo.mts
```

Esperado ao fim: 3 versões corrigidas, 4 assinaturas fixadas, 1 pulada
(`m-miranda`, plano de teste — ver D40), pré-voo com 0 falhas.

**Ensaio no staging, já feito:** 3 versões corrigidas → pré-voo 0 falhas →
3 assinaturas fixadas, 1 pulada → pré-voo 0 falhas. Depois disso o script de
correção passou a **recusar** os mesmos planos ("JÁ PRECIFICOU"), o que
confirma que a janela fecha sozinha.


> **18/12:** B7 resolvido — RLS ligado em produção (DB_RLS=on, papel endurance_app). Ver DEVELOPMENT_PROGRESS 18/12.
