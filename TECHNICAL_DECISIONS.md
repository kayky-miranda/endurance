# Decisões técnicas — reestruturação comercial

Cada entrada diz o que foi decidido, por quê, e o que a decisão custa. Decisão
sem custo declarado é decisão não examinada.

---

## D1 · Dinheiro em centavos inteiros, percentual em base points

`lib/endurance/billing-engine.ts` não tem um único `number` com vírgula.

**Por quê.** 0,5% de R$ 20.000 em ponto flutuante dá `100.00000000000001`. Um
centavo de erro por ciclo não fica num centavo: fica num centavo por cliente,
por ciclo, para sempre, e aparece como divergência na contabilidade do cliente —
que é quem descobre, não nós.

**Custo.** Toda borda precisa converter (`reaisParaCents`, `decimalParaCents`).
É trabalho repetido e fácil de esquecer num caminho novo.

---

## D2 · O teto limita a assinatura, não a fatura

No Flex, o teto de R$ 599,90 corta `mensalidade + percentual`. Excedente fiscal
e usuário adicional entram **por fora** do teto.

**Por quê.** Se entrassem, o cliente no teto emitiria nota fiscal de graça — e
cada documento custa R$ 0,125 no Focus NFe. Um mercado no teto com 3.000
documentos custaria R$ 375 de fornecedor contra R$ 599,90 de receita, antes de
qualquer outro custo.

**Custo.** A fatura pode passar do teto anunciado, o que exige a tabela de
preços ser explícita sobre isso. Caso 4 do escopo (R$ 612,40 com teto de
R$ 599,90) existe justamente para fixar esse comportamento.

---

## D3 · Reajuste cria versão, não edita versão

`Plan` guarda a identidade comercial; `PlanVersion` guarda as condições.
`Subscription.planVersionId` grava a versão contratada.

**Por quê.** Até aqui o preço vinha do catálogo TypeScript e era lido a cada
cobrança — mudar a tabela mudava o preço de quem já era cliente. O escopo
proíbe alterar contrato existente retroativamente, e um contrato de adesão não
muda de valor porque a tabela mudou.

**Custo.** Duas fontes de verdade conviventes (banco e TypeScript) enquanto
houver contrato antigo. É deliberado: migrar todos de uma vez quebraria a
cobrança de quem paga hoje.

---

## D4 · Catálogo TypeScript continua sendo fallback

Assinatura com `planVersionId` nulo lê `lib/endurance/billing.ts`.

**Por quê.** É o que mantém intactos os contratos anteriores à migração. A
troca é por contrato, não por deploy.

**Custo.** `plan-store.ts` tem dois caminhos, e todo recurso novo precisa
funcionar nos dois.

---

## D5 · Busca exata de plano na via de cobrança

`termosDoCatalogo` procura por id exato em vez de usar `asPlanId`.

**Por quê.** `asPlanId` normaliza id desconhecido para `"starter"`, que custa
R$ 0. Para liberar acesso isso é defensivo (entrega o menor plano); numa via de
cobrança fatura zero em silêncio. Plano que não existe tem de falhar e ser
investigado.

**Custo.** Divergência de comportamento entre os dois caminhos, que precisa
estar escrita onde o leitor tropeça. Está, em `plan-store.ts`.

---

## D6 · Cancelamento reconhecido na data do cancelamento

A dedução de nota cancelada entra no ciclo em que o cancelamento aconteceu
(`dataCancel`), não no ciclo da venda.

**Por quê.** Reconhecer na data da venda mudaria o valor de um ciclo já
faturado. Fatura fechada não se reabre.

**Custo.** Cancelar em dezembro uma venda de novembro deixa a base de dezembro
negativa. O valor é devolvido com sinal (`liquidoCents`) e a cobrança usa
`baseParaCobranca`, que nunca é negativa; o crédito excedente é transportado
pelo fechamento de ciclo (D8).

---

## D7 · Medição cobre o PDV, e diz que só cobre o PDV

`Sale` é hoje a única fonte de receita gravada. Comandas, agenda e mensalidades
estão `em_desenvolvimento` e não gravam valor.

**Por quê.** Medir o que existe é honesto; medir o que não existe é inventar.

**Custo.** Quando qualquer desses módulos entrar, a medição precisa ser
estendida ou o plano híbrido passa a cobrar menos do que devia, sem erro
nenhum. O aviso está no topo de `usage-metering.ts`, que é onde quem for mexer
vai ler.

---

## D8 · Crédito transportado entre ciclos, não devolvido

Crédito a favor do cliente (cancelamento maior que as vendas do ciclo) fica
como saldo e abate a fatura seguinte.

**Por quê.** Fatura negativa não existe no Asaas, e estorno de dinheiro é
operação financeira que exige autorização humana. Saldo é reversível e
auditável.

**Custo.** Cliente que cancela o serviço com saldo a favor precisa de um
caminho manual para receber. Está registrado em `BLOCKERS.md` como decisão
comercial pendente.

---

## D9 · Nota fiscal nunca é barrada por cota

`fiscal-quota.ts` conta e cobra o excedente, mas não bloqueia a emissão.

**Por quê.** Nota barrada é venda barrada: o comerciante fica impedido de
faturar e com fila no caixa. O prejuízo de um documento excedente é de
centavos; o de uma venda perdida é do tamanho da venda, e o da confiança
perdida é maior.

**Custo.** Cliente pode estourar muito a franquia num mês ruim e tomar uma
fatura alta. Mitigação: aviso antes da fatura, não depois.

---

## D10 · SQL cru sempre qualificado pelo schema

Todo `$queryRaw` passa por `T()` de `lib/endurance/sql.ts`.

**Por quê.** O `?schema=` da connection string vale para o Prisma Client mas
**não** define o `search_path` da sessão no pooler do Neon, que fica em
`"$user", public`. Sem qualificar, `FROM "Sale"` resolve em `public."Sale"` —
outra tabela, vazia. Já causou um bug em produção (dashboard vazio), e voltou a
morder durante esta reestruturação: a primeira versão de
`scripts/check-medicao.mts` comparava zero com zero e reportava "confere".

**Custo.** Nenhum relevante. É disciplina, não trade-off.

---

## D11 · Idempotência do fechamento é do banco, não do código

Índice único em `Invoice(organizationId, cycleKey)`. O código tenta e trata a
recusa; a garantia é do Postgres.

**Por quê.** O fechamento roda num cron que pode disparar duas vezes, e duas
instâncias serverless podem fechar a mesma organização no mesmo segundo.
`findFirst` antes de `create` é verificação, não garantia — entre as duas
chamadas cabe outro processo.

**Custo.** O caminho de erro fica mais longo: P2002 pode vir do número da
fatura (repetir) ou do cycleKey (devolver a do outro processo). São tratados
separadamente porque a resposta certa é diferente.

---

## D12 · `forcar` tem de nomear o ciclo que fecha

`fecharCiclo(org, { forcar: "2026-07-29" })`, não `forcar: true`.

**Por quê.** Com booleano, duas chamadas forçadas seguidas cobravam **dois
ciclos**: a primeira fecha e gira o período, a segunda encontra um ciclo novo e
fecha esse também. O caminho do cron não tinha o problema (depois do giro a
guarda de tempo barra), mas quem apertasse "forçar fechamento" duas vezes no
suporte faturava o cliente duas vezes.

Medido contra o staging, não deduzido. Exigir a chave transforma a repetição em
recusa: na segunda chamada o ciclo corrente já é outro.

**Custo.** Chamador precisa descobrir a chave antes. É o ponto: a operação
perigosa passou a declarar o alvo.

---

## D13 · Número de fatura deriva do maior emitido, não da contagem

**Por quê.** `count()+1` não encontra o próximo número livre — encontra um que
pode estar tomado, e repetir a tentativa reconta e pede o mesmo. Com uma lacuna
na sequência (fatura apagada), a emissão trava para sempre. Aconteceu de
verdade: cinco tentativas, cinco colisões, exceção.

A repetição também incrementa um offset, para a sequência convergir.

**Custo.** `lib/endurance/billing-service.ts` ainda usa `count()+1` no caminho
de troca de plano — mesmo defeito latente, registrado em `BLOCKERS.md`.

---

## D14 · Recuperação de atraso: um ciclo por execução

Assinatura com ciclo vencido há meses tem um ciclo fechado por execução do
cron, até alcançar o presente.

**Por quê.** Ciclo consumido e não faturado é ciclo devido — pular é perder
receita, e não há critério honesto para escolher quais pular. Fechar todos numa
execução entregaria ao cliente um punhado de faturas no mesmo minuto.

**Custo.** Uma conta dormente reativada gera faturas de ciclos antigos ao longo
de vários dias. Aceitável; o alternativa (perdoar silenciosamente) é pior.

---

## D15 · Contador de franquia zera no fechamento, não no vencimento da janela

`fiscalDocsUsed` e `aiCreditsUsed` são zerados dentro da transação do
fechamento.

**Por quê.** As franquias são por ciclo. Com a fatura emitida, o ciclo acabou —
deixar o contador andando faria o documento do ciclo novo ser cobrado no
excedente do velho. O vencimento preguiçoso da janela continua existindo nos
módulos de cota, para o caso de a assinatura não ter fechamento.

**Custo.** Duas mecânicas de virada (preguiçosa e no fechamento) que precisam
concordar. Concordam porque as duas usam a mesma data de início de janela.

---

## D16 · Nome e preço na tela vêm dos termos, não do catálogo

`BillingView` carrega `planIdReal`, `planName` e `planPriceCents`;
`InvoiceView` carrega `planName`. Todos resolvidos por `condicoesDaAssinatura`.

**Por quê.** `asPlanId` normaliza plano desconhecido para `"starter"`, e
Flex/Growth/Scale não existem no catálogo TypeScript. A tela dizia **"Plano
atual: Teste, Grátis"** para quem está no Flex enquanto a prévia, que lê a
versão contratada, dizia R$ 149,90 — e o histórico mostrava "Teste" numa fatura
de R$ 171,76. Mentira visível, exatamente no número que o cliente confere.

É a D5 outra vez, por outro caminho: `asPlanId` é seguro para liberar acesso e
perigoso para qualquer coisa que o cliente leia como valor.

**Custo.** `loadBilling` faz uma consulta a mais (nomes dos planos faturados,
uma para todas as faturas). O comparativo de planos continua no catálogo
TypeScript — é a tarefa 1.10.

---

## D17 · Prévia e fatura compartilham o cálculo

`previaDoCiclo` chama `montarLinhas` do fechamento em vez de ter lógica
própria.

**Por quê.** Duas implementações do mesmo preço divergem na primeira mudança de
regra, e a divergência chega ao cliente como "o sistema me mostrou um valor e
cobrou outro" — que destrói a confiança no número em vez de só não informar.

**Custo.** Acoplamento entre um módulo de leitura e um de escrita. Aceito, e
guardado por um teste que compara os dois resultados.

---

## D18 · Administrador de plataforma vem do ambiente, não do banco

`PLATFORM_ADMIN_EMAILS` — lista de e-mails separados por vírgula. Vazio =
ninguém entra.

**Por quê.** Quem abre `/admin` precifica todos os clientes. Não existe
usuário sem organização no modelo de dados, então um papel de tenant não serve:
se `OWNER` bastasse, o dono de qualquer mercado abriria o painel, baixaria o
preço do próprio plano e faturaria a si mesmo R$ 0. A autoridade tem de vir de
fora do banco.

Exige também sessão válida e **e-mail verificado** — aqui o endereço é a
credencial, e sem a confirmação alguém que cadastrasse uma conta com o e-mail
de um administrador herdaria o painel.

**Custo.** Promover alguém exige mexer em variável de ambiente, e na Vercel um
redeploy. É lento de propósito: a lista deve mudar raramente. Quem edita
variáveis de ambiente já podia trocar a chave do banco — não é porta nova.

---

## D19 · O painel conta assinaturas pelo SLUG, não pela relação

`listarPlanosAdmin` usa `groupBy(["plan"])`, não
`_count: { subscriptions: true }`.

**Por quê.** A relação `Plan.subscriptions` passa por `Subscription.planRefId`,
e **nada no sistema preenche esse campo** — contratação, troca de plano e seed
gravam `Subscription.plan` (o slug), que é o que `condicoesDaAssinatura` lê
para cobrar. Pelo `_count` o painel mostrava **"0 assinatura(s)" em todos os
planos**, inclusive no Professional, que tinha duas organizações no staging.

É pior que um número errado: é o número que alguém olha antes de aposentar um
plano. Encontrado na verificação no navegador; typecheck, testes e build
passavam com ele.

---

## D20 · Versão em vigor não se edita

Editável só o **rascunho**: início no futuro E nenhuma assinatura apontando
para ela. Verificado na tela, na rota e de novo na action, contra o banco.

**Por quê.** Reprecificar sem deploy é o objetivo da etapa; mudar o preço de
quem já é cliente por engano é o risco que ela cria. Editar uma versão vigente
faria o cliente que assinou às 10h e o que assinou às 15h terem preços
diferentes sob o mesmo número de versão — que é exatamente o que a versão
deveria provar. Reajuste é versão nova, com data.

A anterior é encerrada com `effectiveTo` igual ao início da nova, não com a
data de hoje: uma lacuna entre as duas faz contrato novo nascer sem
`planVersionId` e cair no catálogo TypeScript — que é como o Flex vira
"Teste, grátis" (D16).

---

## D21 · O painel lê pelo papel dono (`prismaAdmin`)

**Por quê.** `Subscription` e `Invoice` estão sob RLS. O administrador tem
sessão, e `getSession` carimba o escopo na organização DELE — pelo client
normal o painel contaria só os contratos e faturas da própria organização do
administrador e mostraria zeros plausíveis, sem erro nenhum.

**Custo.** O isolamento aqui não é garantido pelo banco: são o `where` e a
guarda de `platform-admin`. Mesmo trato que cron e webhook já fazem, pelo
mesmo motivo — este código atravessa empresas de propósito. Nenhuma consulta
destes módulos recebe id de organização vindo de fora.

---

## D22 · Trava de excedente contra o custo do fornecedor

`conferirExcedente` recusa preço abaixo do custo por documento e avisa abaixo
de 2× o custo.

**Por quê.** Sem ela o painel aceita cadastrar excedente de R$ 0,10 contra um
custo de R$ 0,125, e cada nota acima da franquia passa a dar prejuízo —
silenciosamente, porque nada comparava as duas pontas. Trava verificável no
lugar de uma frase num comentário.

Entre o custo e os 2× é aviso, não erro: pode ser decisão comercial
deliberada, e o painel não decide no lugar de quem vende. Sem contrato
cadastrado, não há com o que comparar e não se inventa piso.

---

## D23 · Uma vitrine só, lida do banco, com recuo ao catálogo

`plan-showcase.ts` alimenta `/precos`, o JSON-LD e o onboarding. `plan-store`
é a mesma fonte que precifica a fatura.

**Por quê.** A vitrine é a OFERTA — a parte com valor jurídico. Enquanto ela
lia o catálogo TypeScript e a cobrança lia o banco, o visitante via
"Professional, R$ 149,00", assinava, e era faturado em Flex a R$ 149,90 mais
0,5% do faturamento.

**O recuo.** Banco vazio *ou indisponível* → catálogo TypeScript. Página de
preços em branco perde o visitante; desatualizada ainda converte. Hoje o recuo
é concreto: as migrações do catálogo não estão em produção (B1), `Plan` não
existe lá, e sem o recuo o build do Next caía ao pré-renderizar a home. A
origem fica em `PlanoVitrine.origem`, então não é silencioso.

**Plano publicado sem versão vigente é excluído, não recuado:** um card sem
preço é uma oferta sem preço.

---

## D24 · O percentual aparece ao lado do número grande, nunca em rodapé

Em `/precos`, no onboarding e na tela de confirmação do cartão, a parte
variável tem o mesmo peso visual da fixa, e o teto vem junto.

**Por quê.** Quem lê "R$ 149,90/mês" e recebe R$ 249,90 porque vendeu
R$ 20.000 tem razão em reclamar. E o teto acompanha o percentual porque é o
que torna o percentual aceitável — sem ele o cliente não sabe o pior caso.

Um texto só (`precoEmTexto`) escreve o preço nos três lugares. Escrever à mão
na tela de pagamento já rendeu **"0,%"** em vez de "0,5%", no instante
anterior a digitar o cartão.

---

## D25 · A assinatura nasce amarrada à versão vendida

`termosParaContratar` devolve a `PlanVersion` vigente, e `contratarComCartao`
grava `planVersionId`.

**Por quê.** Sem isso o contrato aponta para lugar nenhum e a cobrança recai
no catálogo TypeScript, onde Flex não existe — o cliente pagaria R$ 149,90 e o
portal diria "Plano atual: Teste, grátis" (D16). É também o que faz um
reajuste futuro não alcançar quem já assinou.

`termosParaContratarComRecuo` existe para ambiente sem catálogo no banco
(instalação nova, teste, janela entre deploy e seed) e devolve
`planVersionId` nulo — quem grava precisa aceitar isso.

---

## D26 · Promessas públicas corrigidas para o que o produto faz

`/precos` e `/termos` diziam **"7 dias gratuitos, sem cartão de crédito"** e
**"cobrança mensal ou anual com 2 meses de bonificação"**.

Nenhuma das duas é verdade: o cadastro exige cartão no passo 5, e não existe
cobrança anual em lugar nenhum do código. A primeira contradiz o fluxo que o
visitante encontra minutos depois; a segunda estava nos **Termos de Uso**.

Reescritas para o que o sistema faz: cartão no cadastro, nada cobrado nos 7
dias, cancelamento até o 7º dia sem cobrança, mensal apenas, e menção
explícita à participação no faturamento com teto.

**Para o dono do produto:** a correção foi de FATO, para parar de prometer o
que não se entrega. Se a intenção comercial era mesmo trial sem cartão ou
plano anual, o conserto é no produto, não no texto.


---

## D27 · A versão é capturada no checkout, não na confirmação do pagamento

`Subscription.pendingPlanVersionId`, gravado por
`createExternalSubscription` e consumido por `applyGatewayEvent`.

**Por quê.** Entre o cliente abrir o checkout e o gateway confirmar podem
passar minutos ou dias. Com o catálogo configurável (1.8), um reajuste pode
entrar em vigor nesse intervalo — e resolver a versão na confirmação
promoveria o contrato para um preço que o cliente nunca viu. A versão é parte
da oferta, e a oferta é do momento do aceite.

**Recuo.** Nulo = contrato anterior a esta mudança, ou plano do catálogo
TypeScript. A promoção então resolve a versão vigente, que é o comportamento
de antes. Se a versão capturada sumiu do banco, também recua em vez de travar
a ativação de um cliente que já pagou.

**Migração aditiva e anulável**, aplicada só no staging.

---

## D28 · Subida ou descida se decide por PREÇO, não por posição na lista

`sentidoDaTroca` compara a parte fixa do plano de destino com o preço atual.

**Por quê.** O plano ATUAL pode não estar na vitrine: quem está num plano
`legacy` não o vê entre as opções, `indexOf` devolve -1, e toda troca vira
"fazer upgrade". Visto na tela: um cliente do Business (R$ 349,00) recebia
**"Fazer upgrade" no Flex de R$ 149,90** — uma descida, com o botão
chamando-a de melhoria.

Compara-se a parte fixa porque é o compromisso mensal garantido. O percentual
de um híbrido depende do faturamento e não é comparável de antemão; quem
precisa dessa conta tem a prévia do ciclo logo acima, na mesma tela.


---

## D29 · Uma implementação só para o número da fatura

`invoice-number.ts`, derivando do MAIOR número emitido, usada pelo
fechamento de ciclo e por `billing-service`.

**Por quê duas eram um problema.** As duas escreviam na mesma sequência
`(organizationId, number)` com regras diferentes: uma derivava do máximo, a
outra fazia `count() + 1`. Basta uma fatura emitida pela primeira regra para
a contagem da segunda ficar abaixo do último número usado — e aí ela pede
para sempre um número já tomado.

**E por que `count() + 1` não convergia.** A repetição recalculava a mesma
contagem e pedia o mesmo número. Cinco tentativas, cinco recusas do índice
único, exceção: a emissão parava de funcionar para aquela empresa e não
voltava sozinha. Agora a tentativa entra como `offset`.

**O que fica registrado e não corrigido:** a ordenação é lexicográfica e o
sufixo tem 4 dígitos, então passando de 9.999 faturas numa empresa num ano a
sequência recomeçaria e o índice travaria a emissão — de forma visível. Dez
mil faturas de assinatura por empresa por ano não é o problema deste produto;
se um dia for, o conserto é aumentar o sufixo.


---

## D30 · O catálogo comercial tem pré-voo próprio

`scripts/check-catalogo.mts`, só leitura, no mesmo formato dos outros
`check-*.mts`: aponta para um banco e responde se o que está à venda ali é
vendável.

**Por quê separado dos testes.** Os testes provam que o código calcula
certo. Eles não provam nada sobre os DADOS do banco para onde o deploy vai —
e é lá que o catálogo mora desde 1.8. Plano publicado sem versão vigente,
excedente fiscal abaixo do custo do fornecedor, assinatura cujo plano não
resolve termos: nada disso é bug de código, é estado de banco, e todos os
três passam por 953 testes verdes.

**O que ele recusa**, em ordem de gravidade: vitrine vazia; vitrine no recuo
ao catálogo TypeScript (sinal de que o banco não tem catálogo publicado ou
está inacessível — foi exatamente o que derrubou o build em B1); plano
`active` sem versão vigente, que faria um contrato nascer sem preço;
`fiscalOverageCents` abaixo do custo por documento do fornecedor, que dá
prejuízo a cada nota acima da franquia; assinatura sem termos resolvíveis,
que o fechamento não saberia cobrar; e duas versões vigentes do mesmo plano
ao mesmo tempo, que torna o preço indeterminado.

**Para que existe agora.** É a conferência a rodar nos dois lados do deploy
de produção (B1), antes de aplicar as migrações do catálogo e depois. Rodar
contra produção é seguro: não cria plano, não emite fatura, não cobra, não
toca assinatura.


---

## D31 · A auditoria do catálogo tem tabela própria, e o ator é o e-mail

`PlatformAuditLog`: sem `organizationId`, escrita com `prismaAdmin`, lida em
`/admin/auditoria`.

**Por que não dava para continuar em `ActivityLog`.** Ela é por organização, e
o catálogo comercial não pertence a empresa nenhuma. Gravar ali escrevia na
organização DO ADMINISTRADOR, com duas consequências: a auditoria comercial
passava a depender de alguém lembrar em qual tenant ele tinha conta, e a
trilha de uma empresa CLIENTE ficava com entradas que não são dela. Isso não
era teórico — no staging dava para ler, na tela do cliente, "flex v2 ·
mensalidade 15990 cents · 50 bps", classificado como "Outros".

**Por que o ator é o e-mail.** É o e-mail que autoriza aqui
(`PLATFORM_ADMIN_EMAILS`), não a linha de `User`. O id vai junto quando
existe, mas "quem mudou o preço" não pode deixar de ter resposta porque o
usuário foi removido do banco depois.

**O que a tela não faz:** apagar. Trilha que o próprio operador limpa não é
trilha. O detalhe guarda centavos e bps crus, do jeito que foram gravados —
um valor formatado esconderia um arredondamento, que é exatamente o que se
vai querer conferir.

**Best-effort, igual a `logActivity`:** falhar ao auditar não pode derrubar a
action depois de a versão estar gravada. O administrador tentaria de novo e
criaria uma segunda versão do plano.


---

## D32 · Tabela global tem três formas de política, e nenhuma é "sem política por esquecimento"

O gerador de RLS passou a conhecer, além de "tem organizationId" e "herda do
pai", mais duas formas — porque três tabelas criadas em 1.8 e 1.10 caíram no
limbo e saíam como **"SEM COBERTURA · precisa de decisão"**:

**Catálogo público** (`Plan`, `PlanVersion`): `FOR SELECT USING (true)`,
sem `WITH CHECK`. `/precos` mostra esses dados a quem nem tem conta, então
negar a leitura seria negar a própria página de preços. Escrita fica sem
política nenhuma: reprecificar passa obrigatoriamente pelo papel dono, que é
por onde o painel entra.

**Só plataforma** (`PlatformAuditLog`, `FiscalSupplierContract`): RLS ligado
e FORÇADO, **política nenhuma**. Não é esquecimento — é a forma de negar. Sem
política, nenhuma linha satisfaz a cláusula e `endurance_app` lê zero, mesmo
com o GRANT que as DEFAULT PRIVILEGES dão a toda tabela nova. É diferente de
`SEM_DONO`, que fica FORA do RLS porque precisa ser lido antes de haver
sessão; aqui o objetivo é o oposto.

O custo por documento do fornecedor entrou nessa segunda lista porque é o
**piso da nossa margem**: um cliente que o lesse saberia exatamente quanto
sobra para nós em cada nota dele. Consequência direta: `fiscal-supplier.ts`
passou a ler com `prismaAdmin` — antes lia com o papel restrito e, com RLS
ligado, teria respondido "sem contrato cadastrado" em silêncio.

`check-rls.mts` ganhou os ataques 8 e 9 (trilha e custo invisíveis ao papel do
app) e um controle: o catálogo continua legível e **não** gravável.


---

## D33 · A parte variável do híbrido tem linha própria na fatura

`kind: "participacao"`, separada de `assinatura`.

**Por quê.** B9 diz que os 0,5% são calculados, entram na fatura e nunca são
cobrados — a assinatura recorrente do gateway carrega só o valor fixo. O
problema não é só a receita que não entra: é que ela não entra **em
silêncio**. A fatura existe, está certa, e o caixa simplesmente não recebe.

Para somar essa receita era preciso ou ler a descrição da linha ("Participação
no faturamento…"), que quebra no dia em que alguém melhora o texto, ou
recalcular dos bps — que divergiria da fatura sempre que o teto do plano
tivesse cortado a parte variável. Painel que discorda da fatura recebida pelo
cliente é pior que painel sem o número.

**Onde aparece.** `/admin/faturas` soma as linhas desse kind e, quando o total
é maior que zero, abre a tela com um aviso dizendo quanto foi faturado e não
cobrado. Hoje é R$ 0,00: nenhum contrato híbrido existe. O aviso existe para o
dia em que o primeiro Flex for vendido.

**Risco de compatibilidade: nenhum.** Não há uma única `InvoiceLine` gravada
em nenhum ambiente — conferido no staging antes de mudar o tipo. As faturas
antigas são anteriores ao fechamento por linhas.


---

## D34 · O ensaio de restore dá veredicto, e se recusa a mirar o banco vivo

`scripts/ensaio-restore.mts`. Só leitura; não aponta `DATABASE_URL`, não
promove branch, não escreve.

**Por que um script e não um checklist.** O runbook mandava restaurar em
branch e "comparar as contagens com produção" — à mão, na pressa de um
incidente, com `scripts/health-db.mjs`, que **nunca existiu**. A instrução do
teste trimestral era inexecutável, o que é a forma mais silenciosa de um
backup não ser testado.

**O que ele responde**, nesta ordem: migrações todas aplicadas; tabelas
críticas povoadas (oito, não as 83 — relatório que ninguém lê não protege
ninguém); o RPO real em horas, que é o tamanho do buraco que ficaria; e se o
catálogo comercial resolve, porque um restore que volta sem preço deixa todo
cliente sem contrato.

**A recusa.** Se `RESTORE_URL` cair no mesmo endpoint de `DATABASE_URL` ou de
`ORIGEM_URL`, o ensaio para antes de ler qualquer coisa. O pooler conta como
o mesmo endpoint — `…-pooler.…` e `…` são o mesmo banco, e deixar passar
faria o ensaio conferir a origem contra ela mesma, o que passa sempre.

**A comparação com a origem é opt-in, em `ORIGEM_URL` própria.** Não se usa
`DATABASE_URL` para isso: o Prisma carrega o `.env` sozinho, e num repositório
cujo `.env` é o de produção a comparação sairia contra produção sem ninguém
ter pedido. São só `count(*)` — mas "sem ninguém ter pedido" é o que importa.


---

## D35 · O health check diz de ONDE vem o catálogo

`/api/health` passou a responder, além de `db`, um campo `catalogo`.

**Por que existe.** A vitrine cai no catálogo TypeScript quando o banco não
responde pelo catálogo, e cai **em silêncio** — isso é deliberado (D23: a
página de preços no ar vale mais que um erro). O efeito colateral é que, de
fora, "catálogo do banco" e "recuo ao código" são indistinguíveis: `/precos`
responde 200 nos dois casos, com preços diferentes.

**Não é hipótese.** Em 07/12/2026, com as 7 migrações aplicadas em produção,
o seed confirmado e `check-catalogo.mts` dando 0 falhas contra o banco de
produção, a produção serviu os planos **legados** em `/precos` — sem um único
erro visível em lugar nenhum. A investigação levou meia hora e passou por
cache, commit errado, branch errada e RLS antes de chegar perto.

**Nível `info`, nunca `down`.** Recuo é degradação, não queda; marcar como
`down` faria o monitor de uptime externo acusar incidente de um site que está
de pé e vendendo.


---

## D36 · Há uma conferência que pergunta ao SITE, não ao banco

`scripts/check-vitrine-no-ar.mts`: busca `/precos` do site indicado e compara
com o que o banco publica — nomes e **mensalidades**.

**Por que os outros `check-*` não bastavam.** Todos perguntam ao banco. Em
07/12/2026 o banco estava certo (`check-catalogo.mts`: 0 falhas) e o site
servia os planos legados. Nenhuma conferência existente podia ver isso,
porque nenhuma olhava para o produto.

**O sintoma que ele nomeia.** Plano publicado ausente da página **e** plano
não publicado presente nela, ao mesmo tempo, é a assinatura do recuo ao
catálogo TypeScript — não é página desatualizada, é página lendo outra
fonte. O script diz isso em palavras em vez de deixar a dedução para quem
estiver lendo a saída às pressas.

**Compara preço, não só nome.** Nome igual com preço diferente é o caso que
mais machuca: a tabela parece certa e cobra errado.

**Confere também o JSON-LD da home**, separado de `/precos`, porque a home é
ISR: um reajuste leva até 5 minutos para chegar lá, e durante essa janela ela
anuncia o preço antigo respondendo 200. Preço errado numa página relida por
buscador vira resultado de busca errado — que sobrevive ao conserto. E
confere a regra de D24 pelo outro lado: plano híbrido **não** pode aparecer
no JSON-LD, porque schema.org não expressa "mais 0,5% do faturamento" e meio
preço é pior que preço nenhum.

Isto também não é hipótese: minutos depois do deploy, a home ainda anunciava
Professional 149, Business 349 e Enterprise 899 — o render de build, servido
dentro da janela de ISR — enquanto `/precos` já estava correta.

**Pergunta também ao app**, via o campo `catalogo` de `/api/health` (D35).
As outras seções inferem o recuo pelo SINTOMA — plano errado na página; esta
tem a resposta direta. Quando o deployment no ar ainda não traz o campo, é
AVISO e não falha: uma conferência que quebra por causa da versão publicada
deixa de ser usada justamente no dia do deploy.

É a conferência que fecha a volta depois de um deploy — a única que responde
"o visitante está vendo o preço certo?".


---

## D37 · Na tela do cliente, os centavos mandam

`loadBilling` passou a ler `totalCents` e só cair em `amount` quando os
centavos são zero — a mesma regra de `invoice-admin.valorEmCents`.

**Por quê.** `totalCents` é a verdade inteira que o motor de preço produz;
`amount` é um Decimal **derivado** dele no fechamento, e nada no banco força
os dois a concordarem. Lendo só `amount`, qualquer divergência futura aparece
como "o sistema me mostrou um valor e cobrou outro" — na tela que o cliente
tem na mão, que é o pior lugar possível.

**Por que o recuo continua obrigatório.** As faturas anteriores ao fechamento
por linhas têm `totalCents` zero e guardam o valor só no Decimal. Ler só os
centavos mostraria **R$ 0,00** nelas — foi exatamente o que aconteceu no
painel de administração antes do mesmo conserto, encontrado na verificação
no navegador.

A ordem é a mesma nos dois lugares, de propósito: painel e portal não podem
divergir sobre quanto uma fatura vale.

---

## D38 · Um espelho só é espelho se alguém comparar os dois lados

As três entradas legadas de `scripts/seed-catalogo-comercial.mjs` se declaram
"espelho do catálogo TypeScript". Não eram. O catálogo do seed saiu para um
módulo próprio, `scripts/catalogo-comercial.data.mjs`, e
`tests/unit/seed-catalogo.test.ts` passou a comparar as duas fontes campo a
campo.

**O que estava errado no banco** — semeado em staging e em produção:

| Plano | Campo | Banco | Contrato publicado |
|---|---|---|---|
| Professional | assento adicional | R$ 39,00 | **R$ 45,00** |
| Business | assento adicional | R$ 39,00 | **R$ 35,00** |
| Business | `adds` | sem `api.access` | **com** — é bullet anunciado |
| Enterprise | assento adicional | não vende | **R$ 25,00** |
| Enterprise | `adds` | com `api.access` | é do Business, por rank |
| Enterprise | `contactSales` | `true` | **`false`** |

**Por que ninguém foi cobrado errado.** Nenhuma dessas assinaturas estava
fixada em versão, então todas resolviam pelo catálogo TypeScript — o lado
certo. O defeito era silencioso por sorte, não por desenho.

**Por que ainda assim era grave.** Enquanto o banco contradiz o contrato,
FIXAR é impossível: fixar gravaria o número errado e repreciaria um contrato
existente pelas costas do cliente. A guarda de
`scripts/fixar-assinaturas-na-versao.mts` recusou todas as cinco assinaturas
de produção, e foi assim que o defeito apareceu. O painel também já exibia
termos legados errados.

**Por que o dado saiu para um módulo.** O seed abre conexão com o banco no
topo do arquivo: importá-lo de um teste rodaria o seed. Com o dado separado, a
conferência não toca em banco nenhum.

**O que o teste prova.** Rodando contra os valores antigos, ele falha em três
asserções — inclusive a que compara o número com o bullet que o cliente leu
antes de assinar (`"3 usuários (+R$45 por usuário extra)"`). A feature list é
o que tem valor contratual; o banco tem de concordar com ela, não o contrário.

---

## D39 · Corrigir erro de transcrição não é reajuste — e a janela fecha sozinha

`scripts/corrigir-espelho-legado.mts` edita versão **vigente**, que é
precisamente o que a regra do projeto proíbe ("versão vigente não se edita:
reajuste se faz criando a seguinte"). A exceção é estreita e o script a
impõe, em vez de confiar em quem o roda:

1. nenhuma `Subscription` aponta para a versão (nada fixado);
2. nenhuma `Invoice` aponta para a versão (nada faturado);
3. o valor novo vem de `PLAN_CATALOG`, não digitado no script;
4. só versão **vigente** de plano `legacy`;
5. ensaio por padrão; `--aplicar` exige `--ator=<e-mail>` e grava na trilha
   de plataforma, dentro da mesma transação que a correção.

Falhando qualquer uma, aquele plano é **pulado** com o motivo — e a saída
certa passa a ser a outra: criar a versão seguinte.

**A propriedade que torna isto seguro.** Uma versão que nunca precificou nada
não tem passado para reescrever: corrigi-la faz a versão dizer o que o
contrato sempre disse. E a janela **fecha por conta própria** — depois de
fixar as assinaturas no staging, o mesmo script passou a recusar Professional
e Business ("JÁ PRECIFICOU — 2 assinatura(s)"), sem que nada no código
mudasse. A guarda foi verificada nesse estado, não só no estado conveniente.

---

## D40 · "starter" não se fixa em versão, e isso não é lacuna

`starter` é o **card de teste**: derivado do Professional em
`lib/endurance/billing.ts` (`TRIAL_CARD`), mensalidade zero, `adds` vazio de
propósito. Não é plano vendido, não está no seed e não deve estar.

`fixar-assinaturas-na-versao.mts` pula toda assinatura em `starter` dizendo
isso com estas palavras, em vez do genérico "nenhuma versão vigente" — que
convidava o operador seguinte a "consertar" semeando um plano de R$ 0,00 no
catálogo comercial. Durante o teste as capacidades vêm da assinatura no plano
do teste; repetir isso numa versão criaria duas verdades sobre o mesmo
período gratuito.

---

## D41 · Com RLS, a ausência de erro não é prova de nada

`scripts/check-rls-sem-escrever.mts` verifica o isolamento em produção usando
só o dado que já está lá: conecta como `endurance_app` sem definir empresa na
sessão e confere que o banco devolve vazio onde tem de devolver vazio. Não
escreve, não apaga, não cria — por isso pode apontar para produção.

**Por que não usar `check-rls.mts` lá.** Ele é mais forte (onze ataques, uma
empresa tentando ler a outra), mas para isso CRIA duas empresas. Dado de teste
em produção fica lá para sempre e reaparece num relatório seis meses depois.

**O erro que a primeira versão deste script cometeu, e que vale guardar.** Ela
testava "o catálogo não é gravável" esperando que o `UPDATE` levantasse
exceção. Não levanta. Com política apenas `FOR SELECT`, o `UPDATE` do papel
restrito não ENCONTRA linha para alterar: volta **0 linhas afetadas, em
silêncio**. O script reprovou a configuração correta de produção e eu quase
reportei um vazamento que não existia.

A medida certa é o EFEITO — linhas afetadas, ou a linha realmente mudada —, e é
o que `check-rls.mts` já fazia. `INSERT` é o caso oposto: sem `WITH CHECK` ele
é recusado com erro, e aí a exceção é o resultado esperado. As duas metades da
mesma política se testam de maneiras diferentes, e confundi-las dá tanto falso
positivo quanto falso negativo.

---

## D42 · Convenção de framework não é chamada por código nosso — então o teste abre o arquivo

Quatro ligações da instrumentação do Sentry estavam ausentes, e as quatro
falhavam em silêncio com a DSN configurada: `onRequestError`,
`onRouterTransitionStart`, `app/global-error.tsx` e o `captureException` dentro
dos boundaries. Resultado: um painel de erros que parecia saudável porque não
recebia nada.

**A raiz é um tipo de defeito, não um descuido.** Nenhuma dessas quatro coisas
é chamada por código deste projeto. O Next chama `onRequestError` *se* o
arquivo de instrumentação o exportar; carrega o config do navegador *se* o
arquivo tiver aquele nome; usa `global-error.tsx` *se* ele estiver naquele
caminho. Não há função para testar — há convenção para cumprir. Teste de
comportamento não alcança isso.

Por isso `tests/unit/instrumentacao.test.ts` abre os arquivos e confere as
exportações, com o MESMO critério que o SDK usa (ele faz
`instrumentationFile.includes("onRequestError")`). É feio. É também a única
coisa que falha no CI em vez de falhar calado na produção.

**O que mantinha o defeito vivo não era a ausência de teste — era um
comentário.** `instrumentation.ts` afirmava que o SDK registrava o handler
automaticamente na v10. O SDK dizia o contrário, em todo build:

```
[@sentry/nextjs] Could not find `onRequestError` hook in instrumentation file.
```

Entre o comentário e o aviso do fornecedor, quem lesse o arquivo acreditava no
comentário. Comentário que afirma comportamento de biblioteca tem de citar
onde foi verificado, ou não ser escrito.

**Por que o boundary precisa reportar explicitamente.** O SDK captura erro NÃO
TRATADO. Um boundary do React, por definição, TRATA: pega o erro, troca a
árvore pela tela de falha, e o erro nunca chega ao `window.onerror`. Os três
boundaries deste projeto faziam `console.error` e nada mais — que no navegador
do cliente vai para lugar nenhum. `lib/report-error.ts` centraliza, e leva o
`digest` como extra, porque é o único identificador que o cliente consegue
repetir no suporte.

---

## D43 · Uma armadilha de export: o símbolo existe só num dos entries

`Sentry.captureRouterTransitionStart` é `undefined` num `require` de Node — o
package resolve para o entry do servidor, e lá ele não existe. Existe no entry
do navegador, que é o que importa, porque `instrumentation-client.ts` é
bundlado para o cliente.

Consequência prática: o teste óbvio

```ts
expect(typeof Sentry.captureRouterTransitionStart).toBe("function")
```

**reprova a configuração correta** e convida alguém a "consertar" removendo a
linha que faz o Next instrumentar navegação. O teste afirma o que dá para
afirmar de fora — que o SDK declara o símbolo no lado do cliente — e deixa a
prova de que ele chega ao bundle para o build, onde a ausência reimprime
"ACTION REQUIRED".

---

## D44 · O app responde em qual modo degradado está

`/api/health` passou a expor `storage`, `cache` e `observabilidade`, e
`lib/health.ts` ganhou os três checks.

**Por quê.** Storage, Redis e Sentry são opcionais de propósito: sem eles o app
funciona pior, não para. Essa escolha é certa para o cliente e traiçoeira para
quem opera — `BLOCKERS.md` passou **148 dias** afirmando que as três
credenciais faltavam, e as três estavam no Vercel. Ninguém mentiu: a única
forma de saber era abrir o painel de variáveis e ler linha por linha. É a mesma
classe de falha silenciosa que D35 resolveu para o catálogo comercial, e a
resposta é a mesma — o app diz de onde veio o que está usando.

Nível `info`, nunca `down`: a ausência não derruba nada, e um monitor de uptime
não pode acordar alguém por causa de um bucket ausente num app que está no ar e
vendendo. Testado em `tests/unit/health-dependencias.test.ts`, inclusive a
regra do nível e a de nunca exibir credencial — só o host do bucket.

Credencial pela metade conta como ausente, não como presente: é o pior estado,
porque o código cai no disco local enquanto quem vê "bucket definido" no painel
acha que está salvo.

---

## D45 · `s3Request`: um assinador, três métodos

A assinatura SigV4 estava embutida dentro de `putS3`. Saiu para
`s3Request(method, key, body?, contentType?)` porque o projeto passou a
precisar de LER e APAGAR — o diagnóstico de ida e volta precisa dos três para
provar que o bucket funciona, e a migração de XML precisa conferir o que subiu
antes de considerar o arquivo migrado.

**Por que não assinar nos chamadores.** Duas implementações de SigV4 divergem,
e assinatura divergente falha com `SignatureDoesNotMatch` — que não diz qual
das duas está errada. Por isso `scripts/check-storage.mts` usa o assinador da
aplicação em vez do próprio: um diagnóstico que assina por conta própria pode
aprovar uma assinatura que a aplicação não produz, ou reprovar um bucket que a
aplicação consegue usar.

**O que a extração podia quebrar, e está travado em teste:** o método entrando
no canonical request (sem isso a assinatura de um GET valeria para um DELETE),
GET e DELETE sem corpo (o `fetch` recusa `body` nesses métodos, e um
`Uint8Array` vazio ainda é um corpo), o hash do payload vazio não vazando de um
PUT anterior, e a URL pública devolvida pelo `putObject` — que antes vinha de
uma variável local do `putS3` e era o ponto mais fácil de quebrar sem que nada
reclamasse: a gravação continuaria funcionando e a URL viraria lixo.

---

## D46 · Best-effort só é aceitável com um caminho de volta

A captura do XML na emissão da NFC-e é best-effort, e continua sendo — está
certo. Quando o download roda, a nota JÁ está autorizada na SEFAZ. Falhar a
emissão porque o arquivo não baixou não desfaz o documento: o cliente perde a
venda E fica sem a nota que já existe.

**O que estava errado era a outra metade.** `r.xmlUrl` — o endereço do XML no
provedor — era usado uma vez e descartado junto com a resposta. `danfeUrl` era
gravado; o endereço do XML, não. Então o documento que falhasse o download
ficava sem cópia **e sem como buscá-la**, com uma linha de `warn` no log como
único vestígio. A obrigação é de 5 anos.

A regra que isto estabelece: **best-effort exige que a tentativa seja
repetível.** Um caminho que pode falhar silenciosamente tem de deixar gravado o
suficiente para alguém tentar de novo — senão não é best-effort, é perda de
dado com aparência de robustez.

Três peças: a coluna `xmlUrlProvider`, a gravação dela na emissão, e
`scripts/recapturar-xml-fiscal.mts`. E o nível do log subiu de `warn` para
`error`: nota autorizada sem cópia legal não é aviso.

**A segunda tranca, que importa tanto quanto a primeira.**
`fetchXmlContent` aprova qualquer texto que comece com `<` — uma página de erro
em HTML passa. Gravá-la como cópia legal produz o pior resultado possível: um
arquivo que parece guardado e não serve em fiscalização. Então
`xmlConfereComDocumento` exige que a **chave de acesso** daquele documento
esteja no conteúdo. A chave é o identificador único do documento autorizado; se
não está lá, não é aquele XML.

**Por que agora, se nunca aconteceu.** Produção e staging têm 7 documentos
autorizados, todos com cópia, todos em emissão simulada (`provider: ""`). O
defeito é latente: só morde com emissão real, que depende de B2. Fechá-lo hoje
custa uma coluna; fechá-lo depois de a emissão real começar custa passivo
fiscal sobre documentos que já saíram.

---

## D47 · 1.11 era uma migração de 40 KB — então a entrega mudou de forma

O plano previa "migração de XML para R2 + storage durável". Antes de mover um
byte, medi: produção tem **9 linhas de XML somando 40 KB**, num banco de 18 MB.
Os XMLs não estão em `public/` como o impedimento sugeria — estão em colunas
`String` do Postgres (`ImportedInvoice.xml`, `FiscalDocument.xml`).

Mover 40 KB para um bucket que ainda não foi verificado (B5), por uma migração
destrutiva de dado fiscal, seria trabalho com risco e sem retorno.

**Onde a conta começa a doer, com números.** O XML de NF-e real pesa 10–18 KB
(a média dos importados aqui é 14 KB). No plano Scale, 2.000 documentos/mês dão
~28 MB/mês por cliente, ~336 MB/ano. Com 50 clientes, ~17 GB/ano em Postgres —
e esses bytes viajam em todo backup e em toda branch do Neon. O momento de
migrar é **antes** de a emissão real começar, não agora.

**O que foi entregue no lugar, e por quê.** Medindo a mesma área, o defeito
real não era o volume: era a retenção. A cópia legal podia não existir, e o
endereço para buscá-la era descartado (D46). Isso é passivo fiscal; 40 KB em
Postgres é um arredondamento.

Então 1.11 fica 🔄 com o escopo explícito: `s3Request` já dá ao projeto o
ler/apagar que faltava, `check-storage.mts` prova o bucket quando houver
credencial em mão, e a migração dos corpos de XML entra quando houver volume —
com a ordem obrigatória de **subir, conferir byte a byte, e só então limpar a
coluna**, em passo separado e autorizado, conforme a restrição "não excluir XMLs
antes da validação da migração".

---

## D48 · Chromium serverless: a decisão é `@sparticuz/chromium`, e a implementação espera um deploy

B4 pede renderização de carrossel em serverless. Números verificados na
documentação do Vercel e em relatos recentes, não presumidos — a restrição do
escopo é explícita sobre não presumir capacidades de plataforma:

- limite de função: **250 MB** descomprimido (não os 50 MB de material antigo),
  com "large functions" até 5 GB em beta;
- `@sparticuz/chromium` ≈ **70 MB** — cabe com folga;
- memória recomendada: **≥ 1.600 MB**;
- a documentação do Vercel pareia sparticuz com `puppeteer-core`; o par com
  `playwright-core` é documentado pela comunidade, **não verificado para 2026**.

**`chromium-min` descartada.** Ela tira o binário do pacote e baixa um arquivo
hospedado por você a cada instância nova: troca 70 MB de pacote por latência de
cold start e por mais um artefato para manter no ar. Faria sentido se os 250 MB
não cabessem. Cabem.

**Por que a implementação não foi feita junto com a decisão.** B4 existe
exatamente porque código de renderização foi escrito sem nunca rodar no
ambiente de destino — `playwright` como devDependency, importado em runtime,
consumindo crédito de IA sem entregar. A troca por `playwright-core` + Chromium
serverless envolve cold start, memória e timeout que só um deploy revela, e o
par com playwright não está confirmado nas fontes. Escrever isso sem poder
provar repetiria o defeito original com um pacote diferente.

A sequência de verificação está em B4, e termina em Preview antes de tirar o
módulo de `indisponivel`.

**O que a decisão revela e é comercial, não técnico.** 1.600 MB por ~15 s a
cada carrossel tem custo de execução real, e o módulo cobra em créditos de IA.
Habilitar sem conferir se o crédito cobre a geração seria vender abaixo do
custo — a mesma conta de C1, e a mesma restrição do escopo: não habilitar
módulo comercialmente antes de validar seu funcionamento.

---

## D49 · O sistema sabia o que a conta deixa de fora e guardava para si

`vendasElegiveis` calcula, desde o início, as ressalvas da base do percentual —
o que ela comprovadamente não desconta. As ressalvas atravessavam
`previaDoCiclo` inteira, com teste de unidade cobrindo o campo, e **nunca
chegavam à tela**. O cartão de prévia passou a exibi-las.

**Por que isso não é detalhe de interface.** O plano Flex cobra 0,5% do
faturamento. "Qual faturamento, e o que não entrou no desconto" é a primeira
pergunta de quem recebe essa fatura. E a direção do erro é a pior possível: o
que não é descontado faz o cliente pagar **mais**. Numa base de R$ 10.000 com
R$ 1.000 devolvidos sem registro, são R$ 5,00 cobrados a mais — pouco em
absoluto, muito em confiança, porque o cliente consegue fazer essa conta e nós
não a tínhamos contado.

As constantes `LIMITACAO_*` deixaram de ser privadas e viraram export com
`LIMITACOES_DA_BASE` como única lista que a medição usa. Duas fontes para o
mesmo texto é como a redação da tela e a do relatório se separam.

**O teste que escrevi primeiro estava errado, e vale guardar o motivo.** Ele
afirmava sobre um array literal escrito dentro do próprio arquivo de teste — e
por isso não podia falhar quando o módulo mudasse. Teste que não pode falhar é
pior que teste nenhum, porque ocupa o lugar de um. A versão correta importa as
constantes reais e confere, por leitura de arquivo, que o cartão renderiza
`p.limitacoes` sob a condição certa. Removi o bloco do cartão para confirmar
que as duas asserções falham.

**O que ficou sem verificação visual, e por quê.** Para ver o cartão na tela é
preciso um tenant em plano HÍBRIDO: nenhum do staging está em Flex, e pôr um
desfaria a fixação de versão que acabou de ser aplicada lá. Criei um tenant
descartável em Flex, confirmei que `previaDoCiclo` devolve
`temPercentual: true` com as 2 ressalvas, mas a página real não renderiza para
ele — falta o estado de onboarding que o layout do espaço exige — e o apaguei.
Então o que está provado é o dado chegando às props e o cartão consumindo-o;
o visual do bloco âmbar não foi conferido em navegador. As classes seguem o
padrão já usado no mesmo arquivo.

---

## D50 · C3 medido: exposição de R$ 0,00 hoje, e continua sendo decisão de produto

Antes de mexer em C3 (devolução de venda não registra valor), medi. Produção e
staging: **zero** movimentações `devolucao_cliente`. 41 vendas, R$ 1.907 de
faturamento, e as únicas baixas são 2 de `perda`.

Também testei a hipótese de que o valor seria reconstruível a partir do
movimento de estoque — `StockMovement` tem produto e quantidade, e o produto
tem preço. **Não é:** `devolucao_cliente` é razão MANUAL, lançada pelo
operador, sem vínculo com a venda de origem. Não há item, não há preço
praticado, não há `refId` apontando para `Sale`. A hipótese estava errada, e
verificá-la custou menos que construir sobre ela.

Então C3 permanece decisão de produto, como estava: registrar devolução com
valor exige decidir o fluxo no PDV (estorno parcial? nota de devolução? crédito
em conta?) e mexe em estoque e fiscal.

**A ordem de grandeza, para a decisão ter número.** No Scale, um varejo com
R$ 200.000/mês e 5% de devolução tem R$ 10.000 devolvidos; 0,5% disso é R$ 50
por mês cobrados a mais, por cliente. Não é catastrófico — e no Flex o teto de
R$ 599,90 limita o estrago —, mas é dinheiro do cliente, e por isso a ressalva
na tela (D49) é o mínimo enquanto a decisão não existir.

---

## D51 · Cobrança avulsa: o resto da fatura vira UMA cobrança, separada da assinatura

**Contexto (1.9).** A assinatura recorrente do gateway carrega um valor fixo —
a mensalidade. O fechamento produz uma fatura com mais coisa: participação,
excedentes, adicionais, menos crédito. Nada levava esse resto ao gateway (B9).

**Decisão.** Uma terceira operação no contrato, `chargeInvoice`, cobra um valor
calculado e avulso vinculado à fatura. O valor é **o total menos as linhas
`assinatura`** (`valorAvulsoCents`), porque a mensalidade já é cobrada pela
recorrência. Subtrair do total, em vez de somar as linhas variáveis, mantém o
teto e o crédito aplicados exatamente como na fatura que o cliente recebeu.

**Referência externa própria: `invoice:<id>`.** O webhook aplicava o evento de
qualquer pagamento na ASSINATURA, lendo a referência como `orgId`, e "active"
renova o período. Com a mesma referência, pagar a participação giraria o ciclo
do cliente, e um atraso nela marcaria a conta inteira como inadimplente. O
prefixo separa os dois caminhos no webhook, antes de qualquer coisa tocar a
assinatura; há teste da rota travando isso.

**Três travas contra cobrança dupla.** (1) `gatewayChargeId` gravado na fatura;
(2) reserva por update condicional (`chargeClaimedAt`) antes de chamar o
gateway — duas execuções do cron não passam juntas; (3) o adaptador consulta o
gateway pela referência antes de criar, o que cobre o processo que morre entre
o gateway aceitar e o id ser gravado. Se a consulta falhar, o adaptador **não
cria às cegas**: devolve erro e tenta na próxima execução. Reserva com mais de
15 minutos sem id é liberada — seguro justamente por causa da trava 3.

**Desligado por padrão.** `BILLING_CHARGE_INVOICES=true` liga. Publicar o código
não cobra ninguém; ligar é decisão. E mesmo ligado, só entram faturas emitidas
nos últimos 35 dias: ligar num ambiente com pendentes antigas cobraria meses de
uma vez, sem aviso.

**Forma de pagamento: `UNDEFINED`.** O cliente escolhe Pix, boleto ou cartão no
link, e o Asaas envia o aviso. Não há débito automático no cartão porque o
token do cartão, devolvido na criação da assinatura, **nunca foi gravado**
(`CreateSubscriptionResult.cardToken` não tem coluna). Guardá-lo e debitar
sozinho é melhoria possível, não pré-requisito.

**Valor mínimo, medido.** No sandbox do Asaas (08/12): R$ 4,99 é recusado com
"O valor mínimo… é R$ 5,00"; R$ 5,00 é aceito. Abaixo disso a fatura não é
cobrada e fica com `chargeSkipReason = "abaixo_do_minimo"`. Se o valor é perdoado
ou acumulado para o ciclo seguinte é decisão comercial (C4).

**Prazo de pagamento: 5 dias.** Constante (`PRAZO_DE_PAGAMENTO_DIAS`), registrada
em C4 para confirmação.

**RLS.** O serviço roda fora de sessão: descobre a empresa com `prismaAdmin` e
faz o resto dentro de `comEscopo`, o padrão de cron e webhook em `db.ts`.

**Verificado de verdade, não só em mock.** `scripts/verificar-cobranca-avulsa.mts`
roda o caminho inteiro contra staging + sandbox — fechamento, cobrança,
segunda tentativa recusada, uma única cobrança no gateway com o valor certo,
evento de pagamento marcando a fatura paga com a assinatura intocada — e apaga
tudo no fim. 16 verificações, 0 falhas. Recusa rodar contra o banco do `.env`
(produção) e contra Asaas que não seja sandbox.

---

## D52 · Com gateway, o crédito do cliente não abate a mensalidade

**O defeito.** O fechamento aplicava crédito até o total da fatura,
inclusive a mensalidade fixa — o teste afirmava "crédito de R$ 200 zera uma
fatura de R$ 149,90". Sem gateway, correto. Com gateway, a mensalidade é
cobrada pela assinatura recorrente, que não aceita abatimento por ciclo: a
fatura diria R$ 0,00 e o Asaas cobraria R$ 149,90. O cliente pagaria o que a
fatura diz que ele não deve.

**Decisão.** Quando a assinatura tem `asaasSubscriptionId`, o crédito abate só a
parte avulsa (`valorAvulsoCents` da fatura sem crédito). O que sobra continua
como saldo — o invariante "crédito não se perde" vale; ele só espera um ciclo
com parte avulsa. Sem gateway, nada muda: a fatura é a única verdade.

**Por que não reduzir a cobrança recorrente do mês.** O Asaas permite alterar o
valor de uma cobrança já gerada pela assinatura, mas a mensalidade é cobrada
no início do período e a fatura fecha no fim — mexer na cobrança de um ciclo
com o crédito de outro misturaria dois períodos numa só cobrança, e cartão já
confirmado não tem valor alterável. A regra acima é local, testável e não
depende de estado do gateway.

---

## D53 · O período da assinatura é do fechamento de ciclo, não do webhook

**O defeito.** `applyGatewayEvent("active")` sem plano pendente girava o período
(`currentPeriodStart = agora`, fim = +1 mês) a cada mensalidade paga. A
mensalidade recorrente vence na virada do ciclo. Se a confirmação chegasse
antes do cron `close-cycles` (05:00 UTC), o período ia para o mês seguinte, o
cron via "ciclo em andamento" e **o ciclo que acabou nunca era fechado**:
participação e excedentes daquele mês sumiam sem fatura. Achado ao ligar a
cobrança avulsa (D51), que depende do ciclo fechar.

**Decisão.** Com a assinatura já cobrável (`active` ou `past_due`), o pagamento
confirma o status e encerra a carência, e **não toca no período** — o giro é do
fechamento, que roda todo dia (`vercel.json`). Só o PRIMEIRO pagamento (saindo
de `trialing`, `incomplete` ou `canceled`) abre o período pago: manter o período
do teste faria o cron fechar um "ciclo" do teste grátis e cobrar participação
sobre as vendas dele.

**Verificado que nada dependia do giro pelo webhook:** `currentPeriodEnd` não
bloqueia acesso em lugar nenhum; serve à exibição e à medição.

---

## D54 · O cron de fechamento não funcionaria com o RLS ligado

**O defeito.** `fecharCiclosVencidos` listava as assinaturas vencidas com o
`prisma` comum, sem escopo de empresa. Com `DB_RLS=on` o app conecta pelo papel
restrito, e consulta sem escopo devolve **zero linhas**: o cron fecharia nenhum
ciclo, sem erro nenhum. E `fecharCiclo` usava `prisma.$transaction`, que sob RLS
perde o escopo operação a operação (medido em `db.ts`) — a fatura e o giro do
período poderiam não cair juntos.

**Decisão.** Mesmo padrão de cron e webhook em `db.ts`: o laço descobre as
empresas com `prismaAdmin`, cada fechamento roda em `comEscopo`, e a transação é
`orgTx`. Com o RLS desligado nada muda — `prismaAdmin` é o mesmo objeto e
`orgTx` é um `$transaction`.

**Provado contra o banco, não só em mock.** `DB_RLS=on npx tsx
--env-file=.env.staging.local scripts/verificar-cobranca-avulsa.mts` mostra o
papel restrito sem escopo enxergando 0 assinaturas vencidas (o cron antigo), o
papel dono enxergando 1 (o novo), e o fechamento + cobrança completos pelo
papel restrito. É um dos itens que faltavam para a virada do RLS em produção
(B7).

---

## D55 · A verificação do bucket roda onde a credencial está

**O impasse.** B5 dizia: as `STORAGE_S3_*` existem na Vercel, mas ninguém
provou que o bucket grava. O `check-storage.mts` prova — só que precisa das
variáveis, e a Vercel não as devolve (`vercel env pull` vem vazio para
variável sensível). Copiá-las para uma máquina seria mover credencial para
resolver um diagnóstico.

**Decisão.** Levar o diagnóstico até a credencial, e não o contrário. A lógica
virou `lib/storage-check.ts` e ganhou um cron semanal,
`/api/cron/storage-check`, protegido pelo `CRON_SECRET` como os outros. O
script continua existindo e usa a mesma função — uma implementação só.

**Por que semanal e não uma vez.** A pergunta "o bucket funciona?" não tem
resposta permanente: a chave pode ser revogada e o bucket pode mudar de conta
depois do primeiro teste. Uma gravação de algumas dezenas de bytes por semana,
apagada na hora, é o custo de saber.

**O que a rota não devolve.** Nem o caminho do objeto nem o detalhe da falha,
que pode conter o endpoint da conta. Isso vai para o log; a resposta diz só se
passou e em que etapa parou.

---

## D56 · Webhooks PIX e WhatsApp ficariam cegos com o RLS ligado

**O achado (varredura das entradas sem sessão, 08/12).** Toda rota autenticada
abre o escopo no `getSession`; a API v1 abre no `apiAuth`; os crons e o webhook
do Asaas já usavam `prismaAdmin` + `comEscopo`. Sobraram dois webhooks que
usavam o client do app sem escopo:

- `/api/pix/webhook` → `getChargeByProviderRef` com `prisma`: sob RLS devolvia
  nulo e **todo PIX pago pelo PSP virava "cobrança ausente"**, resposta 200.
- `/api/whatsapp/webhook` → `updateMessageStatusByRef` com `prisma.updateMany`:
  alcançava 0 linhas e o status de entrega parava de andar.

Nenhum dos dois dava erro — o mesmo tipo de defeito silencioso de D54.

**Decisão.** O padrão de D54: a busca que DESCOBRE a empresa vai pelo papel
dono (`prismaAdmin`, por `providerRef`); o trabalho roda em
`comEscopo(empresaDona)` pelo client do app, e o `updateMany` do WhatsApp
filtra também por `organizationId`. Com o RLS desligado nada muda.

**Junto, porque mexia na mesma linha:** o status de entrega só anda para a
frente (`STATUS_ANTERIORES`). A Meta não garante ordem; um `delivered`
atrasado rebaixava a mensagem já lida a "entregue".

**Provado contra o banco, pelo papel restrito:**
`DB_RLS=on npx tsx --conditions=react-server --env-file=.env.staging.local scripts/verificar-webhooks-rls.mts`
reproduz os dois defeitos antigos (0 linhas) e o conserto (9 conferências,
0 falhas), inclusive que outra empresa não consegue alterar a cobrança.

---

## D57 · Dependências: `npm audit fix` dentro da faixa, sem versão maior

**Medido em 08/12** (`npm audit --omit=dev`): 20 vulnerabilidades, 2
críticas. A do `next` 15.5.19 incluía três execuções remotas de código sem
autenticação (otimização de imagem com AVIF/SVG; servidor Windows), confusão
de cache entre requisições e negação de serviço por Server Actions. A do
`@sentry/nextjs` era crítica por dependência.

**Decisão.** `npm audit fix` **sem** `--force`: só o `package-lock.json` muda,
tudo dentro das faixas que o `package.json` já declarava. `next` 15.5.29,
`@sentry/nextjs` 10.78.0, `zod` 4.6.7; o resto transitivo. Depois: typecheck
limpo, 1.125 testes, build de produção ok, e o build servido contra o staging
(`/api/health`, `/precos`, `/entrar`, `/onboarding`, `/status`, `/termos`,
`/sitemap.xml` em 200, sem erro no servidor nem no console).

**O que sobrou, e por que fica:** 11 itens (6 altos, nenhum crítico), todos
de ferramenta de build: o `postcss` embutido no `next` e o `@prisma/config`
da CLI do Prisma (`effect`, `deepmerge-ts`). Eles processam arquivos do
próprio repositório no build, nunca entrada de usuário em tempo de execução.
A correção exige versão maior — Next 16 e Prisma 7 —, que é migração com
quebra de API e merece etapa própria, não carona num `audit fix`.

**Só entra no ar com o próximo deploy autorizado.**

---

## D58 · A suíte E2E roda no staging, nunca no banco do `.env`

**O achado (08/12).** O `playwright.config.ts` carregava o `.env` — que neste
projeto é PRODUÇÃO — e o teardown apaga toda organização cujo dono tem e-mail
`@e2e.endurance.test`. Um `npm run test:e2e` cadastrava empresas em produção
e depois as apagava lá. Além disso: `reuseExistingServer: true` na porta 3000
faria a suíte escrever através de qualquer `npm run dev` aberto (que lê o
`.env`), e o servidor de teste herdava do `.env` tokens reais de Focus NFe e
Mercado Pago.

**Decisão.**
- `tests/e2e/banco-alvo.ts` carrega `.env.staging.local` antes do `.env` e
  **recusa** (no config e de novo no teardown, que é o passo que apaga) se o
  host do banco for o do `.env`. `DATABASE_URL` no processo continua mandando,
  para apontar outro banco de teste.
- Servidor próprio na porta 3400, sem reaproveitar.
- Tokens de Focus, Mercado Pago e WhatsApp zerados no servidor de teste.

**A suíte estava parada desde o cadastro em cinco etapas.** O helper ainda ia
de "Ir para a plataforma" direto ao espaço; hoje a conta nasce `incomplete` e
só entra depois de plano + cartão, e sem gateway a etapa do cartão recusa
("Gateway de cobrança não configurado"). Os 12 specs falhavam no cadastro.
Agora o cadastro passa pelas cinco etapas com o cartão de teste do **sandbox**
do Asaas. A chave só chega ao servidor se for `$aact_hmlg` com
`ASAAS_ENV=sandbox`, lida direto do arquivo e repassada como
`ASAAS_API_KEY_B64` — o `loadEnvConfig` do Next expande `$aact_…` como
variável e a esvazia. O teardown cancela no sandbox as assinaturas criadas
antes de apagar as empresas.

**Por que sandbox e não pular a etapa escrevendo no banco:** o cadastro com
cartão é o único caminho para uma conta ficar utilizável (AGENTS §6.1). Um
atalho direto no banco faria a suíte passar com o caminho de verdade quebrado.

---

## D59 · Reemitir depois de cancelar arquiva a nota cancelada (ABR-02)

**O defeito.** `FiscalDocument.saleId` é único — uma venda, um documento. A
emissão (NFC-e real, NFC-e simulada e NF-e) gravava com `upsert` por
`saleId`; numa venda cuja nota tinha sido cancelada, a reemissão escrevia por
cima. Chave, XML, protocolo, motivo e data do cancelamento sumiam. São
documentos que a empresa precisa guardar por 5 anos e que o fisco pode pedir.
Hoje não há nota real em produção (B2), então nada se perdeu ainda.

**Por que não tirar o `@unique`.** Seria a forma "certa" no modelo, mas é
migração não-aditiva (remove restrição) e mexe em toda leitura
`sale.fiscalDoc`, que assume um documento por venda — PDV, DANFE, financeiro,
conciliação. O risco não cabe no problema.

**Decisão.** Tabela nova, aditiva, `FiscalDocumentArchive`: cópia integral da
linha cancelada, com `originalId`, `substituidoEm` e `substituidoPorChave`.
Toda gravação de emissão passa por `gravarDocumentoFiscal`
(`fiscal-archive.ts`): numa transação `orgTx`, arquiva se a linha atual
estiver cancelada e só então faz o `upsert`. Se a cópia falhar, a nova
emissão não é gravada. `saleId` no arquivo sem chave estrangeira: a cópia
legal não vai embora se a venda for apagada.

**RLS na própria migração.** Os privilégios padrão do schema dão `SELECT` ao
`endurance_app` em toda tabela nova; sem política, o arquivo nasceria legível
por qualquer empresa até alguém rodar `apply-rls`. A migração cria a política
quando a função `current_org` existe, e `001-org-isolation.sql` foi
regenerado (84 tabelas).

**Efeito na medição (D6), desejado:** a nota cancelada e reemitida deixa de
descontar o faturamento, porque a venda continuou de pé — a medição lê só
`FiscalDocument`. Caso de borda aceito: cancelada num ciclo e reemitida no
seguinte, o primeiro ciclo já foi faturado com o desconto.

**Provado no staging pelo papel restrito:**
`DB_RLS=on npx tsx --conditions=react-server --env-file=.env.staging.local scripts/verificar-arquivo-fiscal.mts`
— 11 conferências, 0 falhas (política existe, cópia integral, medição,
isolamento entre empresas e sem escopo).

**Produção:** a migração `20261208120000_arquivo_de_documento_fiscal_substituido`
entra no mesmo `migrate deploy` das outras pendentes, ANTES do push.

---

## D60 · Agenda e Comissões do salão: o motor já existia, faltava a tela

**O achado.** O ramo salão está fora da oferta (`available: false`) porque os
6 módulos dele estavam "em desenvolvimento". Mas o motor da agenda
(`agenda.ts`: conflito de horário, bloqueios, recorrência, lista de espera,
WhatsApp de confirmação) e o de comissões (`commissions.ts`) sempre foram
genéricos — o próprio comentário da agenda dizia servir ao salão. O que
prendia à clínica era só a TELA: rota `agenda_consultas` fixa no código,
"Paciente" na lista de espera, "Consulta, sessão…" no serviço, declaração de
comparecimento, e a coluna de registro em conselho (CRM/CRN) nas comissões.
A própria `permissions.ts` dizia: quando a agenda do salão ganhar tela, mapear
para a permissão de agenda.

**Decisão.** Uma tela, dois vocabulários — não uma cópia:
- `lib/endurance/agenda-perfil.ts` (puro): rota, quem é atendido, exemplo de
  serviço e se há declaração de comparecimento, por módulo.
- `agenda_consultas/agenda-modulo.tsx`: a página virou componente com
  `moduleId`; `m/agenda_consultas` e `m/agenda` são rotas finas sobre ele.
  Os componentes de cliente recebem o perfil (padrão = clínica, então nada
  muda para quem já os usava).
- As ações já exigiam a permissão `agenda.manage`, não o módulo — servem às
  duas; revalidam as duas rotas. `agenda` passa a exigir `agenda.manage`.
- `m/comissoes`: o mesmo relatório da clínica, sem a coluna de conselho
  (`CommissionsPanel` ganhou `mostrarRegistro`).
- Busca global aponta para a agenda que o espaço tiver (`rotaDaAgenda`).

**O que NÃO mudou, de propósito:** o ramo salão continua fora da oferta.
Agenda e comissões não fazem um salão sozinhas — comanda, fidelidade e
lembrete automático seguem em obra. Abrir a venda do ramo é decisão comercial.

**Provado pela interface, no staging:** `tests/e2e/salao-agenda-comissoes.spec.ts`
— salão agenda um corte de R$ 80,00, conclui, define 40% e vê R$ 32,00 de
comissão; e a clínica continua com "Paciente", "Consulta, sessão…" e a própria
rota (regressão da tela compartilhada).

---

## D61 · Recibo de atendimento: o módulo "Em desenvolvimento" que clínicas já pagantes viam

**Por que este antes dos módulos do salão.** O salão está fora da oferta; a
clínica, a nutrição e a psicologia estão À VENDA, e o módulo "Emissão de
recibo" aparecia para elas como "Em desenvolvimento". Recibo de consulta é o
documento que o paciente pede para a dedução de saúde no Imposto de Renda.

**Decisão.** Um tipo novo no catálogo de documentos, não uma rota solta:
`recibo-atendimento`, com `chave: "atendimento"` — o id da rota é o do
ATENDIMENTO, não o do paciente. Documento de atendimento fica fora de
`documentsFor` (que monta links com o id do paciente) e da impressão em lote
(que junta documentos do mesmo paciente).

- **Só de atendimento concluído e com valor.** Agendado, faltou ou sem preço
  devolve 404: recibo de atendimento que não aconteceu é documento falso. A
  lista do módulo (`recibos.ts`) usa a mesma regra, para nunca oferecer o que
  a impressão recusaria.
- **Conteúdo para a dedução:** quem pagou (nome, CPF quando cadastrado), valor
  em algarismos e por extenso, serviço, data e profissional; CNPJ de quem
  recebe vem do timbre (Estabelecimento), o registro no conselho vem da
  assinatura. Sem CNPJ, um aviso NA TELA (não impresso) diz onde preencher.
- **Assina o profissional do atendimento**, não quem está imprimindo.
- **Valor por extenso** (`valor-por-extenso.ts`) em centavos inteiros, com os
  casos que costumam sair errados travados em teste ("mil e duzentos" ×
  "mil duzentos e trinta", "um milhão de reais", "cem" × "cento e um").
- Saída por dois caminhos: o módulo `m/recibo` (atendimentos do período) e o
  botão "Recibo" no atendimento concluído da agenda. Permissão:
  `agenda.manage` (quem opera a agenda emite).

**Achado registrado, não corrigido aqui — fuso horário.** A produção não tem
`TZ`; o servidor roda em UTC. A agenda grava e exibe a hora com o relógio do
servidor (`new Date(ano, mês, dia, hora)` nas ações), então gravação e
impressão concordam entre si — por isso o recibo usa os mesmos formatadores
dos outros documentos, e forçar Brasília só nele o deslocaria 3 h. Mas "hoje",
o início do dia e a exportação .ics dependem desse relógio. É ponto de análise
própria (BLOCKERS T5), não de remendo por tela.

**Provado pela interface, no staging:** `salao-agenda-comissoes.spec.ts`
(teste "clínica: atendimento concluído gera o recibo") — lista vazia antes,
atendimento de R$ 150,00 concluído, aparece no módulo, o documento sai com
"cento e cinquenta reais", serviço, paciente e profissional.

---

## D62 · Navegação entre módulos: a distância até o banco, consultas em fila e IA na abertura

**Como foi medido.** \`playwright.perf.config.ts\` + \`tests/perf/navegacao.spec.ts\`:
build de produção (\`next start\`) contra o staging, cadastro pela interface,
10 módulos clicados no menu, duas voltas; o tempo é medido DENTRO do navegador
(do clique até a tela nova sem área carregando). \`DB_QUERY_LOG=1\` conta as
consultas; \`DB_LATENCIA_SIMULADA_MS\` reproduz a distância da produção.
Cenários: A = código anterior com +100 ms por consulta (a produção de hoje:
função em Washington, banco em São Paulo, 115 ms medidos por ida e volta);
B = código novo, mesma latência; C = código novo sem latência extra (função
em São Paulo, \`gru1\`).

| | A (antes) | B (código) | C (código + região) |
|---|---|---|---|
| 1ª visita — média | 719 ms | 472 ms | **312 ms** |
| 1ª visita — mediana | 648 ms | 329 ms | 327 ms |
| volta — mediana | 661 ms | 333 ms | 326 ms |
| LCP da carga inteira | 904 ms | 688 ms | **352 ms** |
| JS compartilhado | 226 kB | 103 kB | 103 kB |

**Causas e o que foi feito.**
1. **Região.** \`x-vercel-id: gru1::iad1\` — a borda em São Paulo, a função em
   Washington, o banco em São Paulo: 115 ms por consulta. \`vercel.json\` passa a
   fixar \`regions: ["gru1"]\`. É a maior parte do ganho em produção (C).
2. **Consultas em fila.** \`loadModule\` (empresa → módulos → sessão), o layout do
   espaço (cinco esperas), Caixa (cinco em fila + um por caixa aberto: N+1),
   NFC-e (três blocos em fila, a lista esperando a contagem), Estoque,
   Relatórios, Financeiro, Fornecedores e Movimentações viraram uma ou duas
   ondas de \`Promise.all\`. Listas paginadas buscam a página pedida junto da
   contagem e só refazem se a página passar do fim.
3. **Somas feitas na memória.** O resumo do caixa trazia todas as vendas do
   turno com pagamentos; a DRE trazia todas as vendas do período com itens e o
   catálogo inteiro. Agora \`aggregate\`/\`groupBy\` e um \`SUM\` em SQL.
   \`scripts/verificar-agregados.mts\` confere os números contra o código
   anterior: 13/13 iguais nos dois.
4. **IA na abertura da tela.** Estoque, CRM, Relatórios, Precificação e
   Relatórios da clínica chamavam a IA em \`useEffect\` a CADA visita — gastando
   1 crédito do cliente e esperando o Gemini. Agora abrem com a análise
   automática (heurística, sem custo) e a IA só sob clique ("Analisar com IA ·
   1 crédito"). E o PDV cobrava crédito da sugestão mesmo quando a IA falhava e
   a heurística respondia — corrigido (\`sugerirComOrigem\`).
5. **SDK do Sentry no pacote de todas as telas.** ~130 kB comprimidos (com o
   Replay) baixados em cada carga, inerte sem DSN (o caso da produção). Import
   dinâmico só com DSN: 226 kB → 103 kB compartilhados.

**O que foi testado e DESFEITO.** O \`loading.tsx\` impõe um piso: com o
skeleton na tela, o React só revela o conteúdo 300 ms depois
(\`globalMostRecentFallbackTime + 300\`, no react-dom). Sem os \`loading.tsx\` a
navegação caiu para 130 ms — mas o roteador passou a travar a transição em
Compras (sempre) e em NFC-e (às vezes), sem erro, com o payload RSC íntegro.
Navegação que pode congelar em silêncio não vai para produção: os 54
\`loading.tsx\` voltaram. Os 300 ms do C são esse piso, não o servidor (28 ms
de média).

## D63 · NFC-e no ato da venda: fila de emissão fora da transação da venda

**Problema.** A venda do PDV não emitia nota. A NFC-e era um botão na tela
Fiscal, venda a venda — para o varejo, o fluxo esperado é a nota sair no
fechamento. E a emissão só deixava rastro quando dava certo: `FiscalDocument`
nasce na autorização (chave e número obrigatórios), então "pedida",
"processando", "rejeitada" e "SEFAZ fora" não existiam em lugar nenhum.

**Decisão.**

1. **A venda pede; a transmissão vem depois.** Com a emissão automática
   ligada, `finalizeSaleAction` grava a venda e, NA MESMA transação, uma linha
   `FiscalEmission` pendente (`solicitarEmissaoNaVenda`). A transmissão roda
   FORA da transação: o caixa chama `emitirNotaDaVendaAction` logo após a
   resposta e o operador já pode iniciar outra venda. A SEFAZ nunca segura nem
   desfaz uma venda; falha fiscal não duplica venda, pagamento ou estoque.
2. **Uma linha por venda é a trava contra duplicidade.** Só transmite quem
   "pega" a linha num `updateMany` condicional (status permitido + `updatedAt`
   inalterado, ou trava vencida há 2 min). Verificado: 5 processamentos
   simultâneos da mesma venda → 1 documento, 1 tentativa.
3. **Referência idempotente no provedor.** A mesma por tentativa (o id da
   venda, compatível com o que já foi emitido); reemissão depois de cancelar
   usa `<venda>-<n>` (`sequencia`), porque a ref antiga continua existindo lá
   como cancelada. A nota cancelada vai para o arquivo (D59).
4. **Falha transitória × falha que pede ação.** Provedor 5xx/429/408, rede,
   "processando" → `erro`, reenvio automático com espera crescente (1, 2, 5, 15,
   30, 60, 120, 240 min; depois só manual). Rejeição da SEFAZ e recusa do
   provedor (4xx) → `rejeitada`, sem reenvio automático. **Achado no teste real
   de homologação:** o Focus responde "CNPJ do emitente não autorizado" com 4xx
   e sem `status`; o adaptador chamava isso de `erro` e reenviaria oito vezes.
   Agora 4xx é recusa (`transitorio()` no adaptador).
5. **Retomada sem infraestrutura nova.** O que ficou para trás (navegador
   fechado, SEFAZ fora) é retransmitido ao abrir o PDV ou a central fiscal, em
   `after()` (não atrasa a página), e por um cron diário `fiscal-retry` como
   rede de segurança. Diário porque o plano atual da Vercel só aceita cron
   diário; num plano que aceite, `*/10 * * * *`.
6. **Emissão automática é opt-in** (`FiscalConfig.nfceAutomatica`, padrão
   desligado), e só liga com o cadastro apto (`pendenciasParaEmitir`): ligar
   incompleto encheria a fila com uma rejeição por venda. Desligada, o caixa
   tem "Emitir NFC-e" com um clique após a venda.
7. **"CPF/CNPJ na nota?"** (`Sale.consumerDoc`) sem cadastrar cliente,
   validado pelo dígito verificador ANTES de gravar a venda. CNPJ → NF-e (55);
   sem documento ou CPF → NFC-e (65). O digitado vence o cadastro do cliente.
8. **Histórico fiscal** (`FiscalEvent`): solicitada, transmitida, reenvio,
   autorizada, rejeitada, erro, cancelada — com quem e quando. Sem FK para a
   venda, como o arquivo de notas.
9. **NF-e simulada recusada em produção.** `emitNfe` montava um documento
   simulado "autorizado" mesmo com a empresa em Produção ou com provedor real.
   Agora recusa com mensagem clara: a NF-e real (modelo 55) ainda não existe.

**Contingência — o que foi feito e o que NÃO.** A venda segue com a SEFAZ fora
e a nota é transmitida quando ela volta (fila + reenvio). Isso NÃO é a
contingência offline legal da NFC-e (tpEmis 9, emitida e assinada no ato e
transmitida em até 24 h): ela exige assinar o XML com o certificado do
cliente, que fica no provedor, e o suporte do provedor a esse modo não foi
confirmado. Registrado em BLOCKERS (B13). Até lá, o tempo sem nota é o tempo de
indisponibilidade da SEFAZ/provedor, visível na central.

**Verificação.** `scripts/verificar-nfce-pdv.mts` no staging: 38/38 (inclui
uma NFC-e real enviada ao Focus em homologação, sem valor fiscal: rejeitada
por "CNPJ do emitente não autorizado", classificada certo). 36 testes novos.
E2E `nfce-no-pdv.spec.ts`.

## D64 · Auditoria do PDV: cancelamento de venda, caixa obrigatório e dinheiro em centavos

Auditoria funcional do PDV com testes reais (staging, sandbox, homologação).
O que mudou e por quê:

1. **Cancelamento de venda concluída — não existia.** O motivo de estoque
   `cancelamento_venda` estava no catálogo e nada o usava. Agora
   `cancelarVenda` (permissão nova `pdv.cancel`, Administrador e Gerente):
   cancela a NFC-e na SEFAZ ANTES (se falhar — fora do prazo — nada é
   desfeito; o caminho é devolução), depois numa transação: marca a venda
   (condicional: dois cliques cancelam uma vez), devolve o estoque pelo razão,
   cancela os recebíveis (`status: "cancelado"`, que não entra em nenhuma
   soma), tira a nota da fila e, se o caixa da venda já foi fechado, registra
   a devolução em dinheiro como sangria no caixa ABERTO de quem cancela — o
   fechamento gravado não muda. Cartão/PIX: o sistema diz quanto estornar;
   não estorna sozinho (não há integração de estorno).
2. **Venda cancelada fica no banco e sai das contas.** `Sale.canceledAt`. A
   extensão do soft delete em `lib/db.ts` passou a filtrar `canceledAt: null`
   nas leituras EM LOTE de `Sale`, `SaleItem` e `SalePayment` (findMany,
   findFirst, count, aggregate, groupBy) — relatórios, painel, caixa, DRE,
   ranking de produtos, reposição, CRM. Leitura por id/token não é filtrada
   (recibo, nota, idempotência). Os 5 SQL crus ganharam
   `s."canceledAt" IS NULL`. Para ver canceladas: `canceledAt` no where.
3. **Medição da cobrança.** O bruto inclui a venda cancelada (aconteceu no
   ciclo); o desconto entra no ciclo do cancelamento — o modelo da nota (D6).
   Venda cancelada COM nota já é descontada pela nota cancelada; só a SEM nota
   é somada à parte (`fiscalDoc: { is: null }`), senão descontaria em dobro.
   A ressalva "venda desfeita sem nota não é descontada" deixou de valer.
4. **Caixa obrigatório.** Venda sem caixa aberto entrava com
   `cashSessionId` nulo — fora de qualquer fechamento (41 vendas assim em
   produção, 42 no staging). Agora é recusada (`CAIXA_FECHADO`), com
   "Abrir caixa" no próprio PDV. O caixa é relido DENTRO da transação: fechado
   por outro terminal no meio, a venda não entra num caixa já conferido.
5. **Um caixa aberto por operador** — índice único parcial (migração
   `20261209180000_auditoria_pdv`). Abrir lia e depois criava: dois cliques
   abriam dois caixas. Fechar é condicional (fechar duas vezes não regrava).
6. **Dinheiro em centavos inteiros** (`sale-rules.ts`). A folga
   `pago + 0,01 < total` aceitava R$ 9,99 por uma venda de R$ 10,00: venda com
   total 10,00, recebível e gaveta com 9,99. Agora sem folga. O mesmo para
   cartão/PIX acima do total e o valor do PIX.
7. **Token de venda de outra empresa** devolvia a venda dela. Confere a
   empresa. A vinculação da cobrança PIX à venda ficou condicional
   (`saleId: null`) dentro da transação.
8. **Resposta perdida / página recarregada.** O PDV mostrava NADA quando a
   finalização falhava na rede. Agora avisa e mantém o token: finalizar de
   novo devolve a mesma venda (provado no E2E com a resposta descartada
   depois de gravar). O carrinho, o token e a cobrança PIX vão para o
   `localStorage`; recarregar recupera a venda — e avisa se o PIX JÁ foi pago.
9. **Horário dos documentos.** Recibo, DANFE, recibo por WhatsApp, lista de
   NF-e e histórico de fornecedor formatavam a hora sem fuso: com o servidor
   em UTC, o cupom impresso saía 3 h adiantado. `timeZone: America/Sao_Paulo`.
10. **Histórico de vendas** no módulo Caixa (do dia, com filtro de data, só as
    próprias sem `sales.view_all`), com cancelamento e recibo marcado
    "Venda cancelada".
11. **Regra da venda mudou de lugar** — `lib/endurance/sale-service.ts`
    (`registrarVenda`); a action ficou com autorização e revalidação. Assim a
    concorrência e a integridade são testadas direto contra o banco.
12. **Verificadores de segurança voltaram a rodar.** `check-auth`,
    `check-ataques` e `check-ataques2` quebravam ao importar `next/navigation`
    fora do Next. `scripts/_next-shim/register.mjs` troca `next/navigation` e
    `next/headers` por stubs só nos scripts (`--import`).

**Fica de fora, por depender de decisão:** limite de desconto por perfil
(hoje qualquer operador dá até 100%, registrado na venda), acréscimo/taxa de
serviço, troca e devolução com valor (C3). Ver B14.

## D65 · Compras: quadro, documento de entrada, DF-e pelo Focus e conferência a três vias

**Integração fiscal escolhida: Distribuição de DF-e pelo Focus NFe** — o mesmo
provedor da emissão. Documentação conferida em 10/12/2026: `GET
/v2/nfes_recebidas?cnpj=&versao=` (100 por vez, `X-Max-Version` para a
próxima consulta), `GET /v2/nfes_recebidas/{chave}.xml`, `POST
/v2/nfes_recebidas/{chave}/manifesto` (ciencia, confirmacao, desconhecimento,
nao_realizada), `GET /v2/ctes_recebidas`. Recebimento de NF-e, CT-e e NFS-e
Nacional está incluso nos planos Solo/Start/Growth/Enterprise do Focus; **cada
documento recebido conta como uma unidade da franquia** (B15). Chamada real à
homologação confirmou caminhos e o tratamento de erro ("CNPJ do emitente não
autorizado" → recusa, não queda). Integrar direto na SEFAZ (DistDFeInteresse
com A1, controle de NSU) foi descartado: exigiria guardar o certificado do
cliente no ENDURANCE — hoje ele vai só ao provedor e nunca é gravado.

**Modelo.** Um documento de entrada (`ImportedInvoice`, único por empresa +
chave) para os três caminhos — XML importado, DF-e capturado, chave digitada —
com itens (`ImportedInvoiceItem`) vinculados a produto. Etapas: faturado →
recebido → conferido (ou descartado). O quadro lê de onde o dado já mora:
solicitações, pedidos (inclusive `aguardando_aprovacao`) e documentos.

**Estoque e dinheiro só na conclusão da conferência**, numa transação, uma vez
por documento (`updateMany` condicional na etapa): entrada pelo razão no local
de quem recebeu, custo médio ponderado, saldo do pedido, títulos pelas
duplicatas da nota com chave única (empresa, nota, parcela). Capturar ou
receber não mexe em nada. Avaria não entra. Nota cancelada depois da entrada
fica bloqueada para revisão — estorno não é automático.

**Conferência** (`purchase-rules.ts`, pura): item sem produto (sempre bloqueia),
faltante/excedente, fora do pedido, acima do saldo, preço acima do pedido,
frete maior, desconto menor, avaria; tolerâncias em pontos-base; a empresa
decide se divergência de quantidade/valor bloqueia. Divergência de valor
aceita gera título com pagamento BLOQUEADO (`markEntryPaid` recusa).

**Código do fornecedor ↔ produto**: vincular um item grava
`ProductSupplier.supplierSku`; a próxima nota casa sozinha (vínculo do
fornecedor → GTIN → código interno).

**Pedido sugerido**: mesmo fornecedor, sobreposição de produtos + valor.
Vínculo automático só com ≥ 85% de compatibilidade; abaixo, sugere.

**Aprovação de PEDIDO configurável** (`PurchaseSettings`, `PurchaseApprover`,
`PurchaseOrderApproval`): liga/desliga, automática até X, N aprovadores
diferentes, limite por aprovador, histórico; "ajuste" zera as aprovações.
Pedido pendente não pode ser enviado nem confirmado (bloqueio no serviço).
Ligar a aprovação exige `purchasing.workflow` (mesma regra comercial que já
cobrava "fluxo com alçada"); o resto do módulo é de todos os planos.

**Captura**: incremental por versão; automática no máximo de hora em hora (ao
abrir o quadro, em `after()`, e cron diário `dfe-sync`), manual a cada 10 min.
Ciência automática é opcional (libera o XML, não reconhece a operação);
confirmação e recusa só por clique de quem tem `fiscal.manage` com e-mail
verificado. Desconhecimento/não realizada descartam o documento.

**Defeitos do que já existia, corrigidos:**
1. Importação de XML somava direto em `Product.stock` — fora do razão e do
   saldo por local; o PDV não vendia o que entrava. Agora passa pelo núcleo.
2. Conta a pagar em dobro (recebimento do pedido + XML da mesma compra).
   Títulos ligam a pedido/nota; quem chega depois não gera de novo.
3. Recebimento não atualizava o custo — agora custo médio.
4. Pedido direto nascia "enviado", sem passar por aprovação nenhuma.

**Fora desta etapa (B15):** lote/validade e estoque bloqueado (tocam o PDV
inteiro), NFS-e municipal recebida (o Focus só tem a Nacional), webhook
`nfe_recebida` do Focus (precisa de endpoint público com segredo — a consulta
incremental cobre), PDF do pedido já existia.

## D66 · RLS: o escopo da empresa vem do request, não da cadeia assíncrona

**Causa raiz do B7 (cadastro quebrado com `DB_RLS=on`).** `getSession` ligava o
escopo com `AsyncLocalStorage.enterWith` depois de um `await` — e esse escopo
NÃO volta para quem chamou (provado em `tests/unit/escopo-request.test.ts`).
Toda consulta feita depois de `await getSession()` saía sem empresa e o RLS
devolvia vazio, sem erro. O sintoma mais visível era o cadastro terminar num
404; o efeito real seria o app inteiro em branco ao ligar o RLS.

Agravado por duas coisas: o `Promise.all` do layout e do `loadModule` (D62)
punha a consulta da empresa em paralelo com a sessão, e o `cache()` do React
em `getWorkspace` guardava o `null` para o request inteiro (página e layout
renderizam em paralelo no Next).

**Conserto.**
1. As extensões de RLS em `lib/db.ts` (modelo e SQL cru), sem escopo
   explícito, pegam a empresa do PRÓPRIO REQUEST: cookie de sessão com o JWT
   assinado verificado (`escopoDoRequest`, mesma fonte do `getSession`).
   `comEscopo`/`orgTx` continuam tendo precedência (crons, webhooks). Fora de
   request, `cookies()` lança e nada muda.
2. `getWorkspace` descobre a empresa pelo slug com `prismaAdmin` (padrão do
   login): só lê nome, ramo e módulos; o acesso continua decidido por
   `requireOrgAccess` no layout.
3. Layout e `loadModule`: sessão antes, o resto numa onda (sem custo extra).
4. Telemetria de IA grava dentro do escopo da empresa (ou sem escopo no
   onboarding, antes da empresa existir).

**Prova.** Suíte E2E inteira com `DB_RLS=on` no staging: 18/18, nenhuma
violação de política no log. `check-rls`, `check-rls-app` e
`verificar-webhooks-rls` sem falhas. A virada em produção continua sendo só
configuração (B7).

## D67 · Lotes, validade e estoque bloqueado — pelo razão que já existia

**Lotes.** `ProductLot` (produto × local × lote, com validade). O razão
(`applyStockMovement`) acompanha: entrada com lote soma no lote; saída — venda,
transferência, ajuste — consome os lotes do local pela validade (FEFO), depois
pelos mais antigos. Estoque anterior sem lote continua válido: se os lotes não
cobrem a saída, o resto sai do saldo "sem lote", sem erro. O total continua em
`ProductStock`. Lote e validade vêm do `<rastro>` da NF-e (nLote/dVal) ou são
digitados no recebimento. Painel "Validade próxima" no Estoque (30 dias).

**Estoque bloqueado.** Um local `bloqueado` ("Em conferência"), criado sob
demanda. Com a opção "entrada antecipada" ligada nas regras de compras, o
recebimento põe a mercadoria lá (conta no saldo, não vende); a conclusão da
conferência transfere para o local de venda (o que sobrar no bloqueado sai
como ajuste; o que passar entra); descartar o documento devolve o que estava
em conferência. Proteções: o local bloqueado nunca é local de operação
(`resolveUserLocation`, atribuição na Equipe), não aparece nos seletores
(`activeLocations`) e não aceita transferência manual — só a conclusão libera.
O custo médio na liberação não conta duas vezes o saldo bloqueado.

**Limitação registrada:** o cancelamento de venda devolve o estoque sem lote
(a venda não guarda de qual lote saiu); a devolução cai no saldo "sem lote".

**Verificação:** `verificar-compras.mts` 113/113 (rastro, bloqueado × local de
venda, transferência recusada, liberação, FEFO, painel, descarte); unitários
de FEFO e entrada com lote; `check-estoque`, `check-conferencia`,
`verificar-pdv` sem falhas.

## D68 · Entrega em partes: nota × recebimento pelo pedido, por quantidade

**Defeitos (reproduzidos no staging antes do conserto).** Pedido entregue em
duas notas gerava título só da primeira. Mercadoria recebida pelo pedido
entrava de novo no estoque quando a nota era conferida.

**Regra.** `entradasDoPedido` soma, por produto, o que entrou, o que as notas
já cobraram e o que foi recebido SEM nota. Se há saldo sem nota, a conclusão
não adivinha: pergunta se a nota é da mesma carga (não lança nada, consome o
saldo) ou de outra entrega (lança estoque e títulos). A trava é uma linha do
pedido (`FOR UPDATE`): duas notas não consomem a mesma carga. No recebimento
pelo pedido, `unidadesACobrar` deixa de fora o que uma nota já cobrou.
Pedido já recebido, mas ainda sem nota, pode ser vinculado.

**Armadilha.** SQL cru sem `T("Tabela")` lê o schema `public`, onde existe uma
tabela homônima VAZIA: não dá erro, só devolve zero linhas (e não trava nada).

**Também:** pedido em rascunho ou reprovado é ajustável (aprovação antiga cai
na mesma transação), título travado tem botão de liberar, CT-e vira frete a
pagar, e XML de DF-e que falhou no download é tentado de novo.

**Limitação:** na "mesma carga" o título é o do recebimento (preço do pedido,
vencimento pelo prazo do fornecedor); as duplicatas da nota não o substituem.

## D69 · RLS × soft delete: a ordem das extensões do Prisma

**Defeito (medido no staging).** Com `DB_RLS=on`, o client do app devolvia
registros excluídos e contava vendas canceladas (caixa, painel, relatórios).
O Prisma chama os ganchos na ordem dos `$extends`; o do RLS vinha primeiro e
re-despachava a consulta em `base`, pulando o soft delete. Dentro de `orgTx`
não acontecia, o que escondia o problema. Com RLS desligado, nunca ocorreu.

**Correção.** `softDelete` antes de `escopoRls`. Regressão em
`check-rls-app.mts`. Os verificadores `check-*` agora abrem escopo e valem nos
dois modos. A trava do E2E também confere `DATABASE_URL_RLS`, que antes podia
ser completada pelo `.env` (produção).

## D70 · Compras: o que faltava da especificação

**Por quê.** Conferindo o pedido original item a item contra o código, havia
lacunas que a checklist dava como feitas.

- **Centro de custo** no pedido, na nota e no título. A nota herda o do pedido
  ao vincular; a escolha feita na nota prevalece.
- **Aprovação obrigatória** por centro ou categoria, mesmo abaixo do limite
  automático. **Aprovar em lote** chama `decidirPedido` um a um: as alçadas
  valem igual, e o que não cabe volta com o motivo.
- **Nota manual** (`origem = manual`, chave `MANUAL-fornecedor-série-número`):
  segue receber → conferir → concluir. Se a mesma nota chegar em XML ou DF-e
  depois, a conferência bloqueia (fornecedor + número), porque as chaves
  diferem e a unicidade não pegaria.
- **Condição de pagamento** comparada com as duplicatas: só avisa. Texto que
  não dá para interpretar não é comparado.
- **Painel por nota conferida** (`purchases-by-invoice.ts`): o painel somava
  só pedidos, e quem compra sem pedido via R$ 0.
- **Tabela paginada** por etapa; filtros por centro e produto.

**Fora:** NFS-e municipal, webhook do Focus, filtros nos gráficos de pedidos.

## D71 · Comercial separado de Suprimentos: orçamento e pedido de venda

**Separação.** `SalesQuote`/`SalesOrder` (vender para cliente) não tocam em
`Quotation`/`PurchaseOrder` (comprar de fornecedor): tabelas, serviços, telas,
permissão (`quotes.manage`) e grupo de menu próprios.

- **Situação.** "Expirado" é calculado (com o cliente + validade vencida), não
  gravado: não depende de cron. Toda mudança é `updateMany` condicional.
- **Conta** em `quote-rules.ts`, pura e em centavos, usada pela tela e pelo
  servidor. O servidor recalcula sempre; nome e código vêm do cadastro.
- **Impostos** são informativos (já incluídos no preço). O sistema não calcula
  tributo.
- **Faturar** usa `registrarVenda` (o mesmo do PDV) com `VendaInterna`, que só
  código do servidor monta: preço negociado, serviço sem estoque e forma "a
  prazo" com parcelas. O token da venda vem do pedido + tentativa: dois cliques
  dão uma venda. Cancelar a venda reabre o pedido.
- **Serviço** não gera NFC-e/NF-e (seria NFS-e): a emissão recusa.
- **PDF** por `lib/pdf/mini-pdf.ts`, sem dependência nova. Logo em PNG/JPEG;
  SVG e WebP saem sem logo.
- **Link público** `/orcamento/[token]`: 192 bits, limite por IP, só leitura;
  reabrir ou cancelar apaga o token.

**Armadilha (RLS).** Com o papel restrito, o Postgres não informa QUAL índice
colidiu (P2002 sem `target`). Não decida por `meta.target`.

## D72 · Painel de Compras: quadro que cabe na tela

Etapa vazia vira faixa fina entre 1024 e 1535 px; no celular, uma etapa por
vez. `FilterBar` (URL, etiquetas removíveis) serve Compras e Comercial.
Arrastar chama a mesma ação do botão ou abre o documento; nunca muda etapa
direto. `tailwind.config.ts`: transparência sobre cor de marca (`/10`) não
gerava CSS; agora gera.

## D73 · RLS: um só armazenamento de escopo no servidor Next

**Defeito (medido).** Dentro do servidor Next, `comEscopo` + `prisma` lia vazio
com `DB_RLS=on`: o Next carregava `db-rls.ts` mais de uma vez e cada cópia
tinha o seu AsyncLocalStorage. As telas logadas escapavam (acham a empresa
pelo JWT); as rotas SEM login não — webhooks de cobrança e PIX, crons de
resumo e o link público do orçamento. Os scripts não pegavam: neles só há uma
cópia. Com RLS desligado (o estado da produção hoje) nada disso acontece.

**Correção.** O AsyncLocalStorage fica em `globalThis`. Prova: o E2E do link
público do orçamento com `DB_RLS=on` (antes 404, agora 200).

**Lição.** Verificador de RLS em script não prova o comportamento dentro do
Next: o que roda sem sessão precisa de E2E com `DB_RLS=on`.

## D74 · Cadastro do cartão sem assinatura em dobro

**Defeito.** Se o Asaas demorava mais de 15 s, a resposta se perdia, o cliente
via "network" e tentava de novo. Nada guardava a assinatura já criada, então a
segunda tentativa criava OUTRA (e outro cliente no Asaas). As duas cobrariam.

**Correção** (`trial-cartao.ts`, adaptador do Asaas):
- Antes de criar, lista as assinaturas ATIVAS da empresa no gateway
  (`externalReference` = org). Com cartão e mesmo valor, reaproveita; as
  outras são canceladas. Sem conseguir listar, não cria às cegas.
- Resposta incerta (rede, tempo, 5xx): confere de novo, três vezes, antes de
  dizer que falhou. A mensagem diz ao cliente o que fazer.
- Uma tentativa por vez por empresa (trava de 30 s no rate-limit).
- Cliente do Asaas reaproveitado pela referência.
- Troca de plano cancela TODAS as outras ativas, não só a registrada.

**Armadilha (medida no sandbox).** O `nextDueDate` da assinatura aponta a
cobrança SEGUINTE; a primeira é gerada na criação. A data da primeira
cobrança sai de `/subscriptions/{id}/payments` (a pendente mais antiga).

**Verificação:** `verificar-assinatura-dupla.mts` (sandbox + staging) e
`contratacao-idempotente.test.ts`.
