# Plano de desenvolvimento — ENDURANCE

Escopo aprovado: reestruturação comercial, monetização, billing e otimização
operacional (direcionamento de 06/12/2026). Este arquivo é o planejamento e as
dependências. O andamento fica em `DEVELOPMENT_PROGRESS.md`.

## Modelo comercial aprovado

| Plano | Mensalidade | Variável | Teto | Docs fiscais | Usuários |
|---|---|---|---|---|---|
| **Flex** | R$ 149,90 | 0,5% do faturamento | R$ 599,90 | 200 | 3 |
| **Growth** (recomendado) | R$ 399,90 | — | — | 1.000 | 5 |
| **Scale** | R$ 699,90 | — | — | 2.000 | 15 |

- Documento fiscal excedente: **R$ 0,25**.
- Planos legados (Professional, Business, Enterprise) preservados para
  contratos existentes, marcados `legacy`.
- Teto limita a **assinatura**, não a fatura: excedentes e adicionais entram por
  fora. Ver `TECHNICAL_DECISIONS.md`.

## Fases

### Fase 0 — Parar de oferecer o que não entrega ✅

Catálogo de módulos com situação comercial; 13 módulos sem tela marcados
`em_desenvolvimento`; Marketing `indisponivel` (renderização de carrossel
depende de `playwright`, que é devDependency e nunca funcionou em produção —
consumia crédito sem entregar). Refund de crédito no caminho de falha.

### Entrega 1 — Fundação de monetização

| # | Tarefa | Estado | Depende de |
|---|---|---|---|
| 1.1 | Motor de preço (centavos, bps, teto) | ✅ | — |
| 1.2 | Catálogo `Plan`/`PlanVersion` configurável e versionado | ✅ | 1.1 |
| 1.3 | Medição de uso (vendas elegíveis por ciclo) | ✅ | 1.1 |
| 1.4 | Fechamento de ciclo + fatura detalhada | ✅ | 1.1, 1.2, 1.3 |
| 1.5 | Franquia fiscal individual + pool global do fornecedor | ✅ | 1.4 |
| 1.6 | Consumo de IA unificado nos créditos | ✅ | 1.2 |
| 1.7 | Portal do cliente (fatura, consumo, plano) | ✅ | 1.4 |
| 1.8 | Painel administrativo (planos, versões, faturas) | ✅ | 1.2, 1.4 |
| 1.9 | Homologação Asaas (cobrança da fatura detalhada) | 🔄 | código + sandbox ✅; produção: publicar, migrar e ligar a chave — autorização (B9) |
| 1.10 | Landing e onboarding com os planos novos | ✅ | 1.2 |
| 1.11 | Migração de XML para R2 + storage durável | 🔄 | verificação do bucket agora roda no app (cron); falta publicar e ler o resultado (B5) |
| 1.12 | Redis (rate limit global) e Sentry | ✅ | credenciais já no Vercel; instrumentação corrigida (B6) |
| 1.13 | Backup diário + ensaio de restore | 🔄 | autorização para RODAR |

Legenda: ✅ concluído · 🔄 em andamento · ⬜ pendente · 🚫 bloqueado

1.9: as três peças (operação no contrato, stub, adaptador Asaas + cobrança no
cron) estão escritas e verificadas de ponta a ponta contra staging + sandbox,
com RLS desligado e ligado. A cobrança nasce DESLIGADA
(`BILLING_CHARGE_INVOICES`). Falta só o que é de autorização: publicar, aplicar
a migração aditiva em produção e ligar a chave. Regras comerciais em aberto:
C4. Ver D51–D54.

1.13: o ensaio (`scripts/ensaio-restore.mts`) está escrito e testado; rodá-lo
contra um branch de restore real consome recurso no Neon e depende de
autorização. Ver B8.

**Produção, em 07/12/2026:** banco migrado e catálogo semeado, código
publicado (`85bef9b`), vitrine conferida no ar com 0 falhas. Flex, Growth e
Scale estão à venda. Ver B1.

## Checklist consolidada (atualizada em 08/12/2026)

Marcado = feito e verificado (testes + staging/sandbox). Desde 08/12 tudo o
que está marcado está NO AR (`f01baae`), salvo onde diz o contrário.

### Plano aprovado
- [x] Fase 0 — módulos que não entregam deixam de ser vendidos
- [x] 1.1 Motor de preço
- [x] 1.2 Catálogo de planos versionado
- [x] 1.3 Medição de uso
- [x] 1.4 Fechamento de ciclo + fatura detalhada
- [x] 1.5 Franquia fiscal + pool do fornecedor
- [x] 1.6 Créditos de IA unificados
- [x] 1.7 Portal do cliente
- [x] 1.8 Painel administrativo
- [x] 1.9 Cobrança da fatura no Asaas — código e sandbox (no ar desde 08/12, desligada)
- [ ] 1.9 Cobrança da fatura no Asaas — produção (migrar, publicar, ligar `BILLING_CHARGE_INVOICES`)
- [x] 1.10 Landing e onboarding com os planos novos
- [x] 1.11 Verificação do bucket rodando no app (no ar desde 08/12)
- [ ] 1.11 Ler o resultado do bucket depois de publicar (B5)
- [x] 1.12 Redis e Sentry
- [x] 1.13 Ensaio de restore escrito e testado
- [ ] 1.13 Rodar o ensaio num branch do Neon (autorização, B8)

### Correções e entregas fora do plano (08/12, no ar em `f01baae`)
- [x] Hora da NFC-e no fuso de Brasília (publicado)
- [x] Tokens do Focus NFe validados (homologação e produção)
- [x] RLS: cron de fechamento, webhooks do PIX e do WhatsApp com escopo de empresa
- [x] Dependências: vulnerabilidades críticas do Next e do Sentry fechadas
- [x] Suíte E2E longe da produção e funcionando de novo (15/15 no staging)
- [x] Tela de assinatura mostra cartão e primeira cobrança
- [x] Landing deixa de anunciar Produção e Logística
- [x] Nota cancelada não é mais apagada ao reemitir (ABR-02)
- [x] Recibo de atendimento (clínica, nutrição, psicologia)
- [x] Agenda e Comissões do salão
- [x] Fuso horário: "hoje", gráficos, .ics e planilhas no horário de Brasília (T5)

### Falta — depende de você
- [x] `npx prisma migrate deploy` em produção — aplicado em 08/12, Fiscal voltou
- [x] Push e deploy — `f01baae` no ar em 08/12 (o 1º build falhou e não afetou o ar; ver AGENTS armadilha 14)
- [ ] Verificação do bucket (B5): roda sozinha no domingo, ou chamar com o `CRON_SECRET`
- [ ] Regras C4 e ligar `BILLING_CHARGE_INVOICES`
- [ ] Confirmar `ASAAS_ENV=production` + chave de produção + webhook no painel do Asaas
- [ ] Ligar o RLS na Vercel, primeiro no Preview (B7)
- [ ] `NEXT_PUBLIC_SENTRY_DSN` e os segredos dos webhooks de PIX e WhatsApp na Vercel
- [ ] Conta WhatsApp Business na Meta — destrava confirmação automática e lembrete (B12)
- [ ] Primeira NFC-e autorizada, com o primeiro cliente real (B2)
- [ ] Decisões comerciais: C1 créditos de IA · C2 saldo de quem cancela · C3 devolução de venda · C4 cobrança avulsa · C5 abrir salão e academia
- [ ] Restante do fuso (T5): formatação no navegador, empresas fora de Brasília, migrar horários gravados — precisa de janela

## Dependências externas

Registradas em `BLOCKERS.md`. **Atenção ao ler este resumo:** ele afirmou por
meses que faltavam Cloudflare R2, Upstash e Sentry, e as três credenciais
estavam no Vercel de produção desde o início. Agora `/api/health` responde em
qual modo o app está, em vez de alguém ter de abrir o painel de variáveis.

Resumo: tudo que exige credencial de terceiro (Asaas produção, Focus NFe
produção) e tudo que
exige autorização explícita (deploy em produção, cobrança real, emissão fiscal
real, migração destrutiva).

## Caminho crítico

```
1.1 → 1.2 → 1.4 → 1.7 ─┐
          ↘ 1.3 ↗       ├→ 1.9 (credencial)
            1.5 ────────┘
```

1.4 é o gargalo: 1.5, 1.7, 1.8 e 1.9 todos dependem de existir fatura
detalhada persistida. Por isso vem antes de qualquer tela.

## Critérios de aceite por tarefa

- **1.4** — fechar o mesmo ciclo duas vezes não gera duas faturas; a soma das
  linhas é igual ao total; crédito a favor do cliente é transportado para o
  ciclo seguinte; contador de franquia zera na virada.
- **1.5** — excedente individual cobrado acima do custo do fornecedor; pool
  global medido separadamente da franquia individual.
- **1.6** — crédito de IA debitado e estornado em falha; teto por versão de
  plano, não por constante no código.
- **1.7** — cliente vê fatura com linhas, consumo do ciclo e plano vigente.
- **1.8** — administrador cria versão nova de plano sem deploy; versão vigente
  não é editável.

## Compras — reestruturação (iniciada em 10/12/2026)

Referência funcional: Kanban de compras do Omie (Requisição → Pedido →
Aprovação → Faturado pelo fornecedor → Recebido → Conferido). Identidade e
arquitetura do ENDURANCE. Decisão de integração em D65.

### Fase 1 — Análise (✅ 10/12)

**Reaproveita:** solicitações (`requisitions.ts`, centro de custo,
prioridade), cotações, pedidos (`purchase-orders.ts`, PDF/WhatsApp/e-mail já
existem), recebimento parcial (`receiving.ts`, razão de estoque), importação de
XML (`invoice-import.ts`), vínculo produto×fornecedor com código do fornecedor
(`ProductSupplier.supplierSku`), sugestão de reposição (`replenishment.ts`),
indicadores (`purchasing-analytics.ts`), provedor fiscal Focus NFe com token
por empresa.

**Defeitos achados no que já existe (corrigir antes de construir em cima):**
- [x] Importação de XML dá entrada direto em `Product.stock`, fora do razão e
      sem saldo por local — o produto aparece com estoque e o PDV (que lê o
      saldo do local) não vende.
- [x] Conta a pagar em dobro: o recebimento do pedido gera uma e a importação
      do XML da mesma compra gera outra.
- [x] Recebimento não atualiza o custo do produto.

**Novo:** distribuição de DF-e (NF-e/CT-e emitidos contra o CNPJ), manifestação
do destinatário, documento de entrada com itens, vínculo nota↔pedido,
conferência a três vias com tolerâncias, aprovação de PEDIDO configurável por
empresa, Kanban, painel do fornecedor, dashboard ampliado.

### Checklist

- [x] F2 Kanban + tabela com contadores, filtros e busca
- [x] F3 Aprovação de pedido configurável (política, aprovadores com limite,
      várias aprovações, automática abaixo de X, histórico); pedido pendente
      não pode ser enviado ao fornecedor
- [x] F4 DF-e: adaptador Focus (`nfes_recebidas`, `ctes_recebidas`, XML,
      manifestação), sincronização incremental por `versao`, manual + diária,
      fornecedor sugerido, pedido compatível sugerido, cancelamento detectado
- [x] F4 Manifestação (ciência, confirmação, desconhecimento, não realizada)
      com permissão e e-mail verificado
- [x] F5 Recebimento a partir da nota (total/parcial, faltante, excedente,
      avaria) e por XML/chave
- [x] F5 Conferência pedido × nota × recebido com tolerâncias e bloqueio
- [x] F5 Código do fornecedor ↔ produto reaproveitado
- [x] F6 Entrada no estoque pelo razão, custo médio, saldo do pedido; uma vez
      por documento
- [x] F6 Contas a pagar pelas duplicatas da nota, ligadas a fornecedor/nota/
      pedido, sem duplicar; bloqueio de pagamento com divergência
- [x] F7 Painel do fornecedor (pontualidade, divergências, preços, volume)
- [x] F7 Dashboard de compras ampliado
- [x] F8 Testes: unitários, integração no staging, E2E, isolamento, volume
- [x] Solicitação: data de necessidade e fornecedor sugerido (11/12)
- [x] Pedido direto na tela de Pedidos (o formulário existia e nenhuma página o
      usava), com frete, desconto, previsão, condição e local de entrega;
      nasce em rascunho (antes nascia "enviado") (11/12)
- [x] Reposição → pedido por fornecedor + solicitação em um clique; estoque
      mínimo passa a contar (11/12)
- [x] Anexos/evidências em solicitação e recebimento — storage privado, rota com checagem de empresa (11/12)

**Pendente de fora (B15):** certificado A1 de cada cliente no Focus, ambiente
de produção, decisão de custo do documento recebido (C6).

- [x] Lotes e validade (rastro da NF-e, recebimento, FEFO na saída, painel de
      validade) e estoque bloqueado com entrada antecipada (11/12, D67)

**Fora desta etapa (B15):** NFS-e municipal recebida (o Focus só tem a
Nacional), webhook do Focus (exige endpoint público e segredo).
