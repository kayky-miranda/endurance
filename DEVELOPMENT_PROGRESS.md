# Progresso — reestruturação comercial

Histórico de execução. Para retomar: leia o "Estado atual" e siga a primeira
linha ⬜ de `DEVELOPMENT_PLAN.md`.

## Estado atual

- **Branch:** `cartao-antes-do-teste`
- **Último commit:** ver `git log -1`
- **Baseline verde:** 818 testes, 85 arquivos, typecheck limpo, build ok
- **Em andamento:** 1.6 — consumo de IA unificado nos créditos do plano
- **Ambiente usado:** apenas staging. Produção não foi tocada (ver `BLOCKERS.md` B1)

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

### 06/12 · 1.6 Consumo de IA unificado 🔄

Em andamento.
