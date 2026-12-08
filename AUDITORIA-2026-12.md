# Auditoria do ENDURANCE — dezembro de 2026

Data: 08/12/2026 · Versão auditada: `a8f8660` (no ar) · Autor: auditoria técnica assistida por IA

## Como ler este documento

Cada afirmação vem marcada pela origem:

- **[medido]** — rodei, consultei ou medi nesta auditoria (banco de produção só em leitura e agregado, staging, testes, produção pública).
- **[código]** — li no código-fonte, com o arquivo indicado.
- **[doc]** — vem dos documentos do projeto (`BLOCKERS`, `TECHNICAL_DECISIONS`, `DEVELOPMENT_PROGRESS`) e não foi verificado de novo.
- **[estimativa]** — opinião ou conta aproximada, com a premissa dita.
- **[externo]** — pesquisa na internet sobre concorrentes. Os números vêm de fontes de terceiros, com a data indicada. Confirme antes de usar comercialmente.

O pedido terminava em "## 14. Ent" (a mensagem chegou cortada). Este documento cobre as seções 1 a 13 e entrega o resumo executivo no topo. Se a seção 14 pedia um formato específico de entregável, diga qual e eu ajusto.

---

## Resumo executivo

**Estado real.** O ENDURANCE é um ERP **tecnicamente sério e bem disciplinado**: cerca de 99 mil linhas, 84 modelos, 58 migrações, 1.183 testes unitários, 12 suítes E2E e mais de 50 scripts que verificam o comportamento contra o banco real. Porém, **comercialmente ainda não foi validado**. Em produção hoje [medido]:

- 14 empresas cadastradas, 16 usuários e 5 assinaturas.
- Nenhuma assinatura de plano novo (Flex, Growth ou Scale). Todas são de planos antigos: 2 `past_due`, 2 `trialing` e 1 `active`.
- 1 venda nos últimos 30 dias, no valor de R$ 18,00.

Ou seja, ainda não existe cliente pagante usando o sistema no dia a dia.

**Pode ser vendido?** Sim, para um **piloto pago e acompanhado**: 3 a 10 lojas de varejo pequeno, com contato direto. **Ainda não** para venda aberta, em escala, sem acompanhamento. Os impedimentos são poucos e concretos (detalhes na seção 10):

1. **A NFC-e não sai no caixa** [código]. A venda do PDV não emite nota. A emissão é um botão separado na tela Fiscal (`fiscal-actions.ts` → `emitNfceAction(saleId)`, chamado só por `fiscal-client.tsx`). Para varejo, emitir no ato da venda é o fluxo esperado pelo cliente e pela fiscalização. É o maior buraco de produto para o segmento-foco.
2. **Nenhuma NFC-e real foi autorizada ainda** (B2) [doc]. O caminho existe e foi testado até o Focus, mas a primeira nota real depende do primeiro cliente com certificado A1.
3. **Cobrança em produção não confirmada** [doc]. Falta confirmar `ASAAS_ENV=production`, a chave e o webhook no painel. A parte variável do Flex está desligada (`BILLING_CHARGE_INVOICES`, B9) e as regras C4 estão pendentes.
4. **Créditos de IA dos planos são provisórios** (C1) [doc]: 150 / 500 / 1.200, marcados "provisório" no catálogo.
5. **O restore de backup nunca foi ensaiado** (B8) [doc]. Com dado de cliente, isso é risco de continuidade.

**Segurança.** O isolamento entre empresas **está íntegro na camada da aplicação** [medido: `check-isolamento` com 30 ataques barrados no staging, `check-permissoes` sem falhas]. A segunda camada (RLS no banco) está desligada e quebra o cadastro quando ligada (B7). Achados novos desta auditoria, ambos de severidade média:

- **o bloqueio de força bruta de senha por e-mail fica em memória** de cada instância serverless, então não vale em produção;
- **dois scripts de ataque (`check-ataques`, `check-ataques2`) não rodam mais**: quebram ao importar `next/navigation` fora do Next.

**Performance.** Resolvida hoje [medido]. Servidor e banco agora ficam em São Paulo; as consultas caíram de ~115 ms para 3–6 ms; a troca de módulo ficou em ~310 ms (antes ~720 ms). Detalhes na D62.

**Monetização.** O modelo vigente **não é** "R$ 149,90 + 1%". É [medido, catálogo de produção]:

| Plano | Mensalidade | Parte variável | Teto | Usuários | Docs fiscais |
|---|---|---|---|---|---|
| Flex | R$ 149,90 | 0,5% do faturamento | R$ 599,90 | 3 | 200 |
| Growth | R$ 399,90 | — | — | 5 | 1.000 |
| Scale | R$ 699,90 | — | — | 15 | 2.000 |

O Flex tem um problema de desenho: a partir de **R$ 50 mil/mês** de faturamento, ele custa mais que o Growth e entrega menos (seção 9).

**Nota geral de maturidade: 58/100** (seção 12). A engenharia está bem à frente do produto comercial: o código passa de 70 na maioria das dimensões, mas maturidade comercial, competitividade e validação com cliente ficam entre 25 e 40.

**As três coisas que mais mudam o jogo nos próximos 30 dias:**

1. Emitir NFC-e direto do PDV, com contingência.
2. Fechar a cobrança real (Asaas em produção, C1 e C4).
3. Colocar 3 a 5 lojas piloto operando de verdade e medir o uso.

---

## 1. Mapeamento do sistema

### 1.1 Números do projeto [medido]

| Item | Valor |
|---|---|
| Linhas de código (`app/` + `lib/`) | ~98.800 |
| Arquivos de domínio (`lib/endurance/`) | 187 |
| Arquivos de rota/UI (`app/`) | 386 |
| Modelos Prisma | 84 |
| Migrações | 58 |
| Testes unitários | 1.183 em 114 arquivos (verdes em BRT e UTC) |
| Suítes E2E (Playwright) | 12 |
| Scripts de verificação e operação | 58 |
| Marcações TODO/FIXME | 144 |

### 1.2 Nichos (ramos) [código: `lib/endurance/catalog.ts`]

| Ramo | À venda | Situação |
|---|---|---|
| Mercado / Varejo | Sim | Ramo-foco, o mais completo |
| Nutricionista | Sim | Agenda, prontuário, anamnese, planos alimentares, recibo |
| Clínica / Consultório | Sim | Mesmo motor clínico |
| Psicologia | Sim | Mesmo motor clínico |
| Cabeleireiro / Salão | **Não** (C5) | Agenda e Comissões prontas (D60); faltam Comandas, Fidelidade, Estoque de produtos e Lembrete |
| Academia | **Não** (C5) | Alunos, Treinos e Avaliação existem; faltam Mensalidades, Planos, Equipamentos e Acesso por QR |

Em produção existem 2 empresas de academia e 1 "outro" cadastradas antes do fechamento desses ramos [medido].

### 1.3 Classificação das funcionalidades

Legenda:

- **V** = implementada e validada (teste + verificador contra banco real ou E2E);
- **M** = implementada, precisa de melhorias;
- **P** = parcialmente implementada;
- **NV** = implementada, não validada de ponta a ponta;
- **N** = não implementada;
- **C** = com problema crítico.

| Área | Funcionalidade | Classe | Evidência |
|---|---|---|---|
| Cadastro | Cadastro em 5 etapas, com IA classificando o ramo e cartão antes do teste | V | E2E no staging + sandbox Asaas (D58) |
| Cadastro | Cadastro com RLS ligado | **C** | Falha em `helpers.ts:93`; política de `AiUsage` viola (B7) |
| Acesso | Login, 2FA, convite, recuperação de senha, verificação de e-mail | V | `check-auth`, E2E |
| Acesso | Bloqueio de força bruta por e-mail | **M** | Em memória por instância (seção 3) |
| Acesso | Perfis e permissões granulares (RBAC) | V | `check-permissoes` sem falhas [medido] |
| PDV | Venda com estoque, recebíveis, caixa e PIX numa transação só | V | `pdv-actions.ts:219` (`orgTx`), `check-caixa`, `check-estoque` |
| PDV | Emissão de NFC-e no ato da venda | **N** | Só pela tela Fiscal |
| PDV | Venda sem caixa aberto | **M** | Aceita, com `cashSessionId: null` (`pdv-actions.ts:225`); a venda fica fora de qualquer fechamento |
| PDV | Leitor de código de barras (câmera) | NV | `@zxing` presente; sem E2E com câmera |
| PDV | Sugestão de venda cruzada (IA + heurística) | V | Corrigido hoje: só cobra crédito quando a IA responde |
| PDV | Devolução de venda com valor | **N** | Só movimenta estoque (C3) |
| Caixa | Abertura, suprimento, sangria, fechamento, multi-operador | V | `check-caixa`, `verificar-agregados` 13/13 [medido] |
| Estoque | Razão de movimentações, saldo à prova de concorrência, transferências, conferência, alertas | V | `check-estoque`, `check-conferencia` |
| Estoque | Sugestão de reposição | M | Heurística; IA só sob pedido |
| Produtos | Cadastro, importação CSV, etiquetas, precificação | V/M | Importação validada; precificação com IA sob pedido |
| Compras | Solicitação → aprovação → cotação → pedido → recebimento | V | `check-compras`, E2E |
| Compras | Importar XML de NF-e de fornecedor (estoque + contas a pagar) | V | `invoice-import`, D59 |
| Fornecedores | Cadastro completo, contatos, histórico | V | — |
| Clientes/CRM | Cadastro, perfil, campanhas sugeridas | M | As campanhas só sugerem texto; não há envio |
| Financeiro | Contas a pagar/receber, baixa, vencidos | V | — |
| Financeiro | Fluxo de caixa e DRE simplificada | V | `verificar-agregados` [medido] |
| Financeiro | Conciliação por OFX | V | `check-conciliacao` |
| Financeiro | Integração bancária automática (Open Finance) | N | — |
| Fiscal | NFC-e via Focus NFe (homologação) | NV | Chegou ao Focus; nenhuma autorização real (B2) |
| Fiscal | NFC-e simulada | **M** | Grava `status = autorizada` com `provider = ""` (`fiscal-service.ts:420`). A UI marca como simulada, mas o dado bruto diz "autorizada"; em produção há 7 assim [medido] |
| Fiscal | NF-e (modelo 55) | P | `nfe-service.ts` existe; sem validação real |
| Fiscal | NFS-e (serviços, para clínica e salão) | N | Relevante para os ramos de saúde |
| Fiscal | Certificado A1, CSC, prontidão, janela de cancelamento | V | `check-fiscal` |
| Relatórios | Vendas, fluxo de caixa, insights (heurística + IA sob pedido) | V | — |
| Marketing | Carrossel com IA | **C → desligado** | `playwright` em runtime nunca funcionou no serverless (B4); vendido como indisponível |
| WhatsApp | Envio pela Meta Cloud API, webhook | P | Depende da conta Meta (B12); lembrete e confirmação ainda não são vendidos |
| PIX | Cobrança dinâmica pelo Mercado Pago + webhook | NV | Adaptador e webhook existem; segredo do webhook pendente na Vercel |
| IA | Assistente "Mr. Chippy" com 9 ferramentas que consultam o banco | M | Escopado pela empresa; cobrado em crédito |
| IA | Classificação do ramo no cadastro | V | E2E |
| IA | Análise clínica, evolução, resumo de anamnese, revisão de texto | NV | Sem verificação de qualidade das respostas |
| Saúde | Agenda, prontuário, anamnese, evolução, prescrição, exames, recibo, `.ics` | V/M | E2E nos ramos de saúde; fuso corrigido (T5) |
| Salão | Agenda e comissões | V | D60 (ramo não vendido) |
| Academia | Alunos, treinos, avaliação | M | Ramo não vendido; sem mensalidade |
| Assinatura | Planos versionados, fechamento de ciclo, fatura detalhada, portal do cliente | V | `check-fechamento` |
| Assinatura | Cobrança da parte variável | NV | Código + sandbox ok; desligada em produção (B9) |
| Assinatura | Cobrança real no Asaas (produção) | NV | Configuração não confirmada |
| Plataforma | Painel administrativo (planos, versões, faturas, auditoria) | V | `PlatformAuditLog` (T2) |
| Plataforma | API pública v1 (vendas, produtos, clientes) com chave e limite | M | Sem documentação pública para o cliente |
| LGPD | Exportar meus dados, excluir conta, termos, privacidade, consentimento de cookies | V/M | Rotas existem e têm limite de uso |
| Operação | Backup | P | Retenção semanal do Neon; restore nunca ensaiado (B8) |
| Operação | Saúde do sistema (`/api/health`), Sentry no servidor, Redis | V | [medido] health ok, versão no ar |
| Operação | Sentry no navegador | N | `NEXT_PUBLIC_SENTRY_DSN` ausente |

### 1.4 Funcionalidades que existem no backend mas não na interface, ou vice-versa [código]

- **16 módulos do catálogo marcados `em_desenvolvimento`**: aparecem como "em breve" e não podem ser ligados. Isso é correto (Fase 0).
- **API pública v1** funciona, mas não há página de documentação para o cliente nem tela para gerar chave descoberta facilmente. Confirme na tela de Configurações.
- **Créditos de IA** são medidos e cobrados, mas o cliente não tem uma forma de comprar mais créditos (C1).
- **Planos legados** (Professional, Business, Enterprise) continuam no catálogo como `legacy`. O Enterprise tem `aiCredits = -1` (ilimitado) [medido].

### 1.5 Obsoleto ou duplicado [código]

- Há pares de nomes que parecem duplicados: `patient.ts`/`pacientes.ts`, `students.ts`/`alunos.ts`, `workout.ts`/`treinos.ts`, `assessment.ts`/`avaliacao.ts`, `certificate.ts`/`certificates.ts`, `schedule-block.ts`/`schedule-blocks.ts`. Pela convenção da casa, um costuma ser a regra pura e o outro o serviço. Mesmo assim, vale um passe para confirmar e padronizar os nomes.
- Há `scripts/_tmp-*` antigos, já sinalizados como descartáveis no AGENTS.md.
- O script `db:push` no `package.json` é perigoso, porque o `.env` local é o de PRODUÇÃO (detalhe na seção 3).
- Os diretórios `video/`, `endurance-video/` e `pix-screens/` no repositório não são produto. Ficam fora do deploy pelo `.vercelignore`, mas pesam no repositório.

---

## 2. Auditoria técnica e arquitetural

### 2.1 O que está bom [código]

- **Monólito Next.js bem dividido.** As rotas em `app/` ficam finas e o domínio fica em `lib/endurance/`, com arquivos puros (regras sem banco, testáveis) separados dos serviços. Provedores externos ficam atrás de interfaces (`*-provider.ts` + adaptadores), o que facilita trocar Focus, Asaas, Mercado Pago ou Meta.
- **Invariantes escritas e seguidas.** Todo acesso confere `organizationId`, toda ação mutante abre com `requirePermission`, transações com escopo usam `orgTx`. Os verificadores provam isso contra o banco.
- **Dinheiro de cobrança em centavos inteiros**, com o motor de preço puro e testado contra os oito casos de referência.
- **Decisões documentadas**: 62 decisões (D1–D62) com o porquê. É raro e valioso.
- **Testes que rodam em dois fusos (BRT e UTC)**. Isso já pegou defeitos reais (T5).

### 2.2 Dívidas e riscos de arquitetura

| # | Achado | Impacto | Recomendação | Esforço |
|---|---|---|---|---|
| A1 | **Duas regras de dinheiro.** A cobrança usa centavos; o PDV, o caixa e o financeiro usam `number` com `round2` (`pdv-actions.ts:148`) e `Decimal` do Prisma convertido com `money()` | Erro de arredondamento raro, mas possível em somas longas (DRE, caixa) | Não reescrever. Fazer as somas no banco (já feito no caixa e na DRE) e usar centavos em todo cálculo novo | Baixo, contínuo |
| A2 | **RLS desligado e cadastro quebrado com ele ligado** (B7) | A defesa em profundidade não existe hoje. Um bug de aplicação que esqueça o `organizationId` vaza dados | Consertar a política de `AiUsage` e o fluxo de cadastro, ligar primeiro no Preview | Médio (2–4 dias) |
| A3 | **Uso de `prismaAdmin` em 74 pontos** | Cada um é um lugar onde o isolamento depende só da revisão humana | Inventário com justificativa por linha e teste de lint proibindo `prismaAdmin` fora de uma lista permitida | Baixo |
| A4 | **Piso de 300 ms do React com `loading.tsx`** (D62) | A navegação não cai abaixo de ~300 ms | Investigar ao atualizar o Next; não remover os skeletons (testado: travou Compras) | Médio |
| A5 | **Verificadores quebrados** (`check-ataques`, `check-ataques2`) [medido] | A rede de segurança contra ataques parou de rodar sem ninguém perceber | Consertar o import e colocar os verificadores no CI com o banco de staging | Baixo |
| A6 | **Os verificadores não rodam no CI** | Dependem de alguém lembrar | Job noturno no GitHub Actions contra o staging | Baixo |
| A7 | **Cobertura de testes não medida** | Não se sabe o que está descoberto | Ligar `vitest --coverage` e só acompanhar a tendência, sem meta | Baixo |
| A8 | Dependências em boa forma (Next 15.5, React 19, Prisma 6, Zod 4) [código]. O ESLint ainda está no 8 (fim de suporte) e o Tailwind no 3 | Baixo | Atualizar o ESLint para 9 quando conveniente; o Tailwind 4 não é urgente | Baixo |
| A9 | **Escrita a partir do PDV sem fila** | Hoje é ok. Emitir NFC-e dentro do PDV vai precisar de reenvio e contingência | Fila simples (tabela + cron) para emissões pendentes, sem serviço novo | Médio |

**O que NÃO recomendo:** microsserviços, trocar de banco, trocar de framework ou separar o frontend. A arquitetura atual aguenta com folga a escala de centenas de empresas pequenas.

---

## 3. Auditoria de segurança

### 3.1 Isolamento entre empresas — **íntegro na aplicação** [medido]

- `scripts/check-isolamento.mts` (staging) cria duas empresas e tenta, como a empresa A, ler e alterar dados da B: produto, venda, documento fiscal, movimentação, contas a pagar e outros. **30 tentativas, 30 barradas.** Resultado: "Isolamento íntegro: nenhum vazamento entre empresas."
- `scripts/check-permissoes.mts`: perfis coerentes, nenhuma falha.
- Padrão no código: leitura por id seguida de conferência da empresa (por exemplo `suppliers.ts:281`, `if (!existing || existing.organizationId !== org)`). Retorna "não encontrado" em vez de "proibido", o que não revela que o id existe.

**Conclusão:** não encontrei caminho para uma empresa ver ou alterar dados de outra. A proteção, porém, depende de uma camada só (aplicação). A RLS no banco está instalada em produção (76 políticas), mas o app não a usa, e ligá-la hoje quebra o cadastro (B7).

### 3.2 Riscos encontrados

| # | Gravidade | Achado | Evidência | Correção |
|---|---|---|---|---|
| S1 | **Média** | O bloqueio por tentativas de senha **por e-mail** fica em memória de cada instância. Na Vercel cada requisição pode cair numa instância diferente, então o limite de 5 erros quase não vale | `lib/rate-limit.ts:127-144` (`peek`/`record` usam o `Map` local); `app/actions.ts:250-268`. O limite por IP (`hit`) usa Redis e vale | Usar Redis também em `peek`/`record` (já há Upstash) |
| S2 | **Média** | RLS não está em uso; ligado, quebra o cadastro | B7, reproduzido no código antigo | Ver A2 |
| S3 | **Média** | Verificadores de ataque quebrados | `check-ataques`: `TypeError: createContext is not a function` [medido] | Ver A5 |
| S4 | **Média** | `npm run db:push` com o `.env` de produção sobrescreve o esquema sem migração | `package.json` | Remover o script ou fazê-lo recusar o host de produção (como os scripts de E2E já fazem) |
| S5 | **Média** | O restore de backup nunca foi ensaiado | B8 | Rodar `ensaio-restore.mts` num branch do Neon (autorização) |
| S6 | Baixa/média | NFC-e simulada fica gravada como `autorizada` | `fiscal-service.ts:420`; 7 em produção [medido] | Status próprio (`simulada`) ou bloquear simulação em espaço de produção |
| S7 | Baixa | Segredos dos webhooks de PIX e WhatsApp ausentes na Vercel | Checklist do plano | Os webhooks recusam sem o segredo (invariante 6). Funcional, não é vazamento |
| S8 | Baixa | Sessão de 7 dias sem revogação no servidor | `lib/auth.ts:12`. A permissão é relida do banco a cada requisição (invariante 2), o que reduz o risco | Ok para agora; revogação por versão de sessão pode vir depois |
| S9 | Info | Sentry só no servidor | `/api/health` [medido] | Definir `NEXT_PUBLIC_SENTRY_DSN` |

### 3.3 Controles que estão certos [código/doc]

- O cookie de sessão é `httpOnly`, `secure` e `sameSite=lax` (`lib/auth.ts:213`), assinado com `jose`.
- 2FA tem limite de tentativas em todas as etapas.
- Há CSP, HSTS de 2 anos, `nosniff` e Referrer-Policy (`next.config.mjs`).
- Webhooks falham fechados e têm limite por IP.
- O cartão nunca é gravado: vai direto ao Asaas e só a bandeira e o final ficam no banco.
- Auditoria de operações existe na empresa (`ActivityLog`, tela `/auditoria`) e na plataforma (`PlatformAuditLog`).
- LGPD: exportação de dados (limite de 5/dia), exclusão de conta, termos, privacidade e consentimento de cookies.
- Arquivos XML fiscais ficam no R2 (Cloudflare), com o ponteiro preservado (B11).

### 3.4 LGPD — lacunas

- **Dados de saúde** (prontuário, anamnese, exames) são dados sensíveis (art. 11). Falta: registro de quem consultou cada prontuário (log de **leitura**, não só de alteração), política de retenção e base legal escrita nos Termos específica para profissionais de saúde.
- Não existe um DPO/encarregado nomeado na política de privacidade. Verifique em `app/privacidade/page.tsx`.
- Não existe contrato de operador (DPA) para o cliente empresa. Escolas e clínicas pedem isso.

---

## 4. Auditoria de performance

**[medido]**, com detalhe na D62 e no relatório de hoje:

| Indicador | Antes | Agora |
|---|---|---|
| Região do servidor | Washington (iad1) | **São Paulo (gru1)**, `x-vercel-id: gru1::gru1` |
| Consulta ao banco (health) | ~115 ms | **3–6 ms** |
| Troca de módulo (média, build de produção) | 719 ms | ~312 ms |
| LCP | 904 ms | 352 ms |
| JS compartilhado | 226 kB | 103 kB |
| Consultas por visita ao Estoque | 29 | 7 |
| Página pública, quente (TTFB) | — | 65–170 ms |
| Primeiro acesso após ociosidade | — | 0,3–1,7 s (partida a frio) |

**Gargalos que restam:**

1. **Partida a frio** (até 1,7 s no primeiro acesso). Vem da instância da Vercel e, possivelmente, do Neon suspenso. Mitigação barata: um cron de "aquecimento" a cada 5 minutos no horário comercial, ou o plano do Neon sem suspensão (pago).
2. **Piso de ~300 ms do React** (A4).
3. **Listas que carregam tudo** [código]: seletor de produtos e sugestões do PDV. Com 5 mil produtos, isso vira gargalo. Precisa de busca no servidor com paginação.
4. **Muitas empresas ao mesmo tempo:** não medido. **[estimativa]** O Neon com pooler e consultas de 3–6 ms aguenta dezenas de lojas em horário de pico sem mudança. Antes de 100 clientes ativos, faça um teste de carga de verdade (k6 contra o staging).

**Cache:** foi decidido não cachear vendas, estoque e financeiro, para evitar dado velho. Isso está certo. O catálogo de planos e a configuração do tema poderiam ter cache no servidor.

---

## 5. Auditoria funcional dos módulos

Escala de maturidade: 1 = esboço · 2 = funciona no caminho feliz · 3 = robusto · 4 = competitivo · 5 = referência.

| Módulo | O que funciona | Incompleto / problemas | O que falta (importante) | Mat. | Prioridade |
|---|---|---|---|---|---|
| **Dashboard** | KPIs do dia, atalhos, tema | Sem metas nem comparativo com o período anterior | "Como está meu dia" em uma frase (IA ou heurística) | 3 | P2 |
| **PDV** | Venda atômica (estoque + financeiro + caixa + PIX), troco, desconto, cliente, leitor de código de barras | **NFC-e fora do PDV**; venda permitida sem caixa aberto; sem devolução com valor | **NFC-e no ato**, modo offline/contingência, atalhos de teclado, balança, TEF/maquininha integrada | 3 | **P0/P1** |
| **Caixa** | Abertura, sangria, suprimento, fechamento, multi-operador; números conferidos | — | Exigir caixa aberto para vender (configurável) | 3 | P1 |
| **Estoque / Movimentações / Conferência / Transferências** | Razão completo, à prova de concorrência, multi-local | — | Lote e validade (mercado, farmácia), inventário por câmera do celular | 3–4 | P2 |
| **Produtos** | Cadastro, importação, etiquetas, código de barras | Sem cadastro por foto ou GTIN automático | Busca de dados por GTIN (base pública), variações (tamanho e cor) | 3 | P2 |
| **Precificação** | Margem, sugestão (heurística + IA sob pedido) | — | Preço por tabela/cliente, promoções programadas | 2–3 | P2 |
| **Compras** (solicitação → recebimento) | Fluxo completo com aprovações; importação de XML | Complexo para loja pequena | Modo "compra simples" (pedido direto), sugestão de compra pela reposição em 1 clique | 3 | P2 |
| **Fornecedores** | Cadastro completo, contatos, histórico, KPIs | — | Avaliação automática por atraso e preço | 3 | P3 |
| **Clientes / CRM** | Cadastro, perfil com histórico, campanhas sugeridas | As campanhas não são enviadas | Envio por WhatsApp (depende de B12), fiado/crediário, aniversariantes | 2 | P2 |
| **Financeiro** | Pagar/receber, vencidos, conciliação OFX | Sem boleto nem cobrança ao cliente final | Open Finance, boleto/PIX de cobrança, categorias de DRE editáveis | 3 | P2 |
| **Fluxo de caixa / DRE** | Realizado, previsão por vencimentos, DRE simplificada | CMV com custo atual, não o custo da época da venda | Custo médio histórico na venda | 3 | P2 |
| **Fiscal (NFC-e)** | Configuração, A1, CSC, prontidão, emissão via Focus, cancelamento, XML no R2 | **Nenhuma nota real ainda**; simulada grava `autorizada` | Emissão no PDV, contingência offline, NF-e completa, NFS-e | 2 | **P0** |
| **Equipe / usuários** | Convite, perfis, 2FA, bloqueio | — | — | 3–4 | — |
| **Relatórios** | Vendas, fluxo de caixa, insights | Exportação existe por área | Relatório mensal automático por e-mail | 3 | P2 |
| **Marketing** | — | Desligado (B4) | Refazer a renderização sem Playwright (SVG/Canvas no cliente) ou remover | 1 | P3 |
| **WhatsApp** | Adaptador Meta, webhook | Sem conta Meta (B12) | Lembrete e confirmação de agenda; recibo por WhatsApp | 1–2 | P2 |
| **IA** | Ver seção 7 | — | — | 3 | — |
| **Onboarding** | 5 etapas, IA configura os módulos, cartão antes do teste | — | Importar de outro sistema (Bling/Tiny/planilha) no próprio onboarding, dados de exemplo opcionais | 3 | P1 |
| **Configurações** | Estabelecimento, recibo, aparência, auditoria | — | — | 3 | — |
| **Assinatura e cobrança** | Planos versionados, fatura detalhada, portal, cartão, cancelamento | Variável desligada; Asaas de produção não confirmado | Compra de créditos de IA; recomendação de troca de plano | 3 | **P0** |
| **Administração da plataforma** | Planos, versões, faturas, aviso de não cobrado, auditoria | — | Painel de saúde do cliente (uso, risco de cancelamento) | 3 | P2 |
| **Saúde** (nutrição, clínica, psicologia) | Agenda, prontuário, anamnese, evolução, prescrição, exames, recibo | Sem NFS-e; sem lembrete | NFS-e, lembrete por WhatsApp, teleconsulta (link) | 3 | P1 (se for vender) |

### 5.1 Integração entre módulos — uma venda [código + medido]

| Efeito esperado | Acontece? | Onde |
|---|---|---|
| Baixa de estoque com registro no razão | Sim, na mesma transação; sem saldo, a venda inteira é desfeita | `pdv-actions.ts:252` |
| Contas a receber por forma de pagamento | Sim, na mesma transação | `createReceivablesForSale` |
| Vínculo com o caixa do operador | Sim, **se houver caixa aberto**; senão fica `null` | `pdv-actions.ts:225` |
| Conciliação do PIX | Sim, imediata | `pdv-actions.ts:283` |
| Relatórios, DRE e medição da cobrança | Sim (leem a `Sale`) | `verificar-agregados` 13/13 |
| **NFC-e** | **Não** — passo manual separado | `fiscal-client.tsx:68` |
| Devolução refletindo no financeiro e na medição | **Não** (C3) | — |
| Compra recebida → estoque + contas a pagar | Sim | `receiving.ts`, `invoice-import` |

---

## 6. Auditoria de UX/UI

**[estimativa, análise de código e das telas vistas nas sessões de teste. Não houve teste com usuário real.]**

**Pontos fortes:**

- O onboarding guiado, em que a IA escolhe o ramo e liga os módulos, é um diferencial real de primeiro acesso.
- Há skeletons de carregamento, tema claro/escuro, white-label e mensagens de erro em português claro (por exemplo "Troco maior que o recebido em dinheiro — ajuste os valores").

**Problemas:**

1. **Excesso de módulos no varejo.** São 25 itens possíveis no menu, incluindo 6 só de compras: painel, solicitações, aprovações, cotações, pedidos e recebimento. Um dono de mercadinho não faz cotação formal com aprovação. **Proposta:** "modo simples" padrão com 6 a 8 entradas (Vender, Caixa, Produtos, Estoque, Compras, Financeiro, Fiscal, Relatórios) e o resto atrás de "Recursos avançados".
2. **A nota fiscal em outra tela** custa de 3 a 4 cliques a mais por venda e o risco de esquecer.
3. **Mobile:** o PDV é tela cheia e pensado para desktop. O dono de loja pequena olha o sistema pelo celular, então a prioridade mobile é **consultar** (vendas do dia, estoque baixo, contas a vencer), não operar o PDV.
4. **Acessibilidade:** existem `aria-busy` e rótulos nos skeletons, mas não houve auditoria com axe/Lighthouse. Faça uma passagem automatizada no E2E.
5. **Primeiro acesso vazio:** um espaço novo abre sem produtos. Oferecer "importar planilha" ou "começar com exemplos" logo na entrada.
6. **Linguagem:** termos como "DRE", "CMV" e "conciliação" pedem uma dica de uma linha ao lado para quem nunca usou ERP.

---

## 7. Inteligência artificial

### 7.1 Como é usada hoje [código]

São 13 recursos cobrados em crédito e 2 medidos sem cobrança (`ai-features.ts`):

- onboarding;
- assistente com 9 ferramentas de consulta;
- insights de vendas e da clínica;
- conselho de estoque e de preço;
- venda cruzada;
- campanhas;
- análise, evolução, resumo e sugestões clínicas;
- resumo de anamnese;
- revisão de texto.

Também há:

- Claude e Gemini, com **fallback heurístico** sem rede;
- telemetria por recurso;
- controle de vazão;
- estorno de crédito em caso de falha.

**Desde hoje, as telas abrem com a análise heurística, sem custo, e a IA só roda quando o cliente pede.**

**Avaliação:** a base está correta: medida, cobrada, com fallback e sob pedido. Hoje, porém, a IA **opina** mais do que **faz**. O valor econômico real para o cliente vem de automação.

### 7.2 Oportunidades, por valor real

| Proposta | Economiza / gera | Custo operacional [estimativa] | Complexidade | Risco | Prioridade |
|---|---|---|---|---|---|
| **Importação inteligente** (planilha bagunçada ou export de outro ERP → produtos e clientes mapeados pela IA) | Horas de cadastro; remove a principal barreira de troca | Baixo (uma chamada por arquivo) | Média | Mapear errado: mitigar com pré-visualização e confirmação | **P1** |
| **Cadastro de produto por foto ou GTIN** | Minutos por produto | Baixo | Média | Dado errado: o usuário confirma | P2 |
| **Lista de compras sugerida** (reposição + giro + prazo do fornecedor → pedido pronto) | Ruptura e excesso de estoque | Quase zero (a heurística já existe; a IA só explica) | Baixa | Baixo | **P1** |
| **Previsão de caixa de 30 dias** (vencimentos + média de vendas) com alerta "vai faltar dinheiro dia X" | Evita juros de cheque especial | Zero (estatística) | Baixa | Previsão errada: mostrar a faixa | P1 |
| **Anomalias** (sangria fora do padrão, desconto alto por operador, venda cancelada recorrente) | Furto e erro de caixa | Zero (regras) + IA para explicar | Baixa | Falso positivo | P2 |
| **Pergunte ao sistema** (o assistente atual, melhorado com respostas citando os números e links para a tela) | Tempo de consulta | Crédito por pergunta | Já existe | Alucinação: o assistente só responde com dados das ferramentas | P2 |
| **Resumo semanal no WhatsApp/e-mail** ("vendeu X, Y produtos parados, Z contas vencendo") | Retenção: o cliente sente o valor sem abrir o sistema | Baixo | Baixa | Depende de B12 para WhatsApp; o e-mail já funciona (Resend) | **P1** |
| Classificação fiscal assistida (NCM/CFOP/CST sugeridos ao cadastrar o produto) | Rejeição de nota e multa | Baixo | Média | Erro fiscal é do contribuinte: sempre como sugestão revisável | P2 |

**Não recomendo agora:** chatbot de atendimento ao cliente final, geração de imagem ou marketing (custo alto, valor incerto, já falhou uma vez) e "agentes autônomos" que executam ações.

---

## 8. Análise comercial e competitiva

### 8.1 Referências de preço [externo — fontes de terceiros, sujeitas a mudança]

| Sistema | Entrada | Faixa | Fonte |
|---|---|---|---|
| Bling | ~R$ 55/mês | até ~R$ 650 | GoSmarter (mai/2026), iDinheiro |
| Olist Tiny | ~R$ 49–56/mês | até ~R$ 639 | GoSmarter, Nuvemshop |
| GestãoClick | ~R$ 119/mês (anual) | até ~R$ 379 | Capterra, comparativo |
| Conta Azul | ~R$ 159,90/mês (MEI) | R$ 309,90+ para ME | Site oficial (trecho indexado) |
| Omie | por faturamento; terceiros citam ~R$ 309 | — | Quasa (não oficial) |
| MarketUP, Odoo, TOTVS | não pesquisado em detalhe | — | — |

**Leitura:**

- O **Flex (R$ 149,90 + 0,5%)** está acima da entrada de Bling e Tiny e perto do Conta Azul MEI.
- O **Growth (R$ 399,90)** está no meio da faixa de Bling e Tiny.
- Para a loja pequena, o ENDURANCE **não ganha em preço**. Ele precisa ganhar em **simplicidade + PDV/caixa + IA útil**.

### 8.2 Posicionamento

- **Diferenciais reais hoje:**
  - configuração automática por ramo (a IA no cadastro);
  - PDV, caixa e estoque integrados com consistência transacional;
  - multi-nicho com saúde (agenda + prontuário) no mesmo produto;
  - IA medida e com fallback.
- **Abaixo dos concorrentes:**
  - fiscal (sem nota real emitida, sem NFS-e, sem NF-e madura);
  - integrações com marketplaces e lojas virtuais (Bling e Tiny vivem disso);
  - integração bancária;
  - TEF/maquininha;
  - base instalada e reputação.
- **Essencial para o mercado e ainda faltando:**
  - **NFC-e no caixa**;
  - contingência offline;
  - maquininha integrada;
  - importação de outro sistema.
- **Pouco explorado pelos concorrentes:**
  - o "ERP que se configura sozinho";
  - o resumo proativo ("o sistema te avisa");
  - um vertical de saúde para pequenos profissionais com estoque e financeiro juntos.
- **Segmentos com mais potencial agora [estimativa]:**
  - pequeno varejo de bairro (mercadinho, conveniência, loja de 1 a 3 caixas) **sem e-commerce**, onde Bling e Tiny são fortes mas complexos;
  - nutricionistas e clínicas pequenas que também vendem produtos.
- **Barreiras de entrada:** confiança no fiscal (ninguém troca de sistema e arrisca a nota), custo de migração de dados e marca desconhecida.
- **Por que contratariam:** mais simples, configura sozinho, avisa o que fazer (estoque, caixa, contas).
- **Por que cancelariam:**
  - nota fiscal falhando;
  - lentidão (resolvida hoje);
  - faltar integração com a maquininha ou a loja virtual;
  - fatura imprevisível (a parte variável);
  - não ver valor no primeiro mês.
- **O que aumenta a retenção:**
  - o resumo semanal;
  - dados históricos acumulados;
  - fiscal confiável;
  - suporte humano rápido no início.

---

## 9. Monetização e sustentabilidade

### 9.1 O que está vigente [medido no catálogo de produção]

O modelo "R$ 149,90 + 1%" **não está vigente**. O Flex usa **0,5% com teto de R$ 599,90**, e o Growth e o Scale são fixos (tabela no resumo). A franquia fiscal excedente custa R$ 0,25 por documento. O usuário extra custa R$ 39,90 (Flex e Growth) ou R$ 29,90 (Scale).

### 9.2 Implementação [doc + código]

| Item | Estado |
|---|---|
| Motor de preço, fatura detalhada, fechamento de ciclo | Pronto e verificado |
| Assinatura no Asaas (mensalidade) | Pronto; **produção não confirmada** |
| Cobrança da parte variável e excedentes | Pronta, **desligada** (B9/C4) |
| Teste de 7 dias com cartão obrigatório | Pronto (E2E no sandbox) |
| Inadimplência | Carência (`billing-grace.ts`) e `past_due`. A recusa do cartão não é testável no sandbox (B3) |
| Limites (usuários, docs fiscais, créditos de IA) | Aplicados no código (`plan-limits.ts`) |

### 9.3 Problemas de desenho comercial [estimativa, conta com os números do catálogo]

1. **O Flex fica dominado pelo Growth a partir de R$ 50 mil/mês de faturamento.** Com faturamento de R$ 50.000, o Flex dá 149,90 + 250,00 = R$ 399,90, o mesmo preço do Growth. O Growth, porém, tem 5 usuários contra 3 e 1.000 documentos contra 200. Acima disso o Flex só fica mais caro, até R$ 599,90. Cliente bem informado migra; cliente desatento paga mais e, quando perceber, sente-se enganado (risco de cancelamento e de reclamação). **Proposta:** o sistema avisa e oferece a troca quando o Flex passa do Growth, ou o teto do Flex cai para R$ 399,90.
2. **Custo fiscal fixo.** O contrato do Focus registrado é de **R$ 572/mês** de mensalidade, com pool de 4.000 documentos e excedente de R$ 0,125 [medido, tabela `FiscalSupplierContract`]. Esse custo existe mesmo com zero clientes. Só para cobri-lo são precisos ~4 clientes Flex. **Inconsistência:** a linha está com `contratado = false`, mas o B2 diz "plano do Focus contratado". Se foi contratado, registre o contrato real.
3. **Documentos fiscais:** o excedente custa R$ 0,25 ao cliente e R$ 0,125 no fornecedor, uma margem de 50% no excedente. Porém um Flex com 200 notas incluídas consome 5% do pool de 4.000. Com 20 clientes Flex usando a franquia cheia, o pool estoura [estimativa]. Monitore o pool global (já é medido, 1.5).
4. **Créditos de IA provisórios (C1).** O custo por crédito não está no documento. Calcule pela telemetria (`AiUsage` tem tokens) antes de fixar. O legado Enterprise é **ilimitado** (`-1`).
5. **Cliente que custa mais do que paga [estimativa]:**
   - um Flex com faturamento baixo (R$ 5 mil/mês paga R$ 174,90), que emite as 200 notas, usa os 150 créditos de IA e o suporte. A margem depende do suporte: duas horas de atendimento no mês consomem a margem;
   - pior: **trial com cartão que cancela no dia 6 após importar milhares de produtos e chamar IA**. Hoje os créditos de IA valem no teste. Limitar os créditos durante o teste (por exemplo 20).
6. **A parte variável sem cobrança** (desligada): hoje é **receita prometida e não cobrada**. O painel administrativo já mostra quanto (B9).

### 9.4 Recomendações

- Decidir C1 (créditos) e C4 (cobrança avulsa) e ligar a cobrança.
- **Corrigir o cruzamento Flex × Growth** com um aviso dentro do app.
- Considerar um plano **anual com desconto** (todos os concorrentes têm): melhora o caixa e a retenção.
- Cobrar **implantação assistida** opcional (importação + configuração fiscal) para cobrir o custo de suporte do primeiro mês.

---

## 10. Preparação para comercialização

| Item | Estado |
|---|---|
| Cadastro de empresa | ✅ (E2E) |
| Onboarding | ✅ |
| Configuração fiscal inicial | ✅ tela; ⚠️ nunca com nota real |
| Importação de dados (CSV) | ✅; de outro ERP: ❌ |
| Contratação de plano | ✅ sandbox; ⚠️ produção não confirmada |
| Cobrança | ⚠️ mensalidade sim (a confirmar); variável desligada |
| Recuperação de acesso | ✅ |
| Suporte técnico | ❌ sem canal definido no produto (chat, WhatsApp de suporte, base de ajuda) |
| Documentação para o cliente | ❌ sem central de ajuda |
| Monitoramento de erros | ⚠️ só no servidor |
| Backup e restauração | ⚠️ backup sim; restore nunca ensaiado |
| Disponibilidade | ✅ Vercel + Neon; `/api/health`; sem alerta automático de queda |
| Processo de atualização | ✅ push na `main` → deploy; regra "migrar antes do push" documentada |
| Recuperação em falha | ⚠️ rollback na Vercel é trivial; banco depende do restore |
| Exportação de dados | ✅ |
| Cancelamento de assinatura | ✅ (inclusive no teste, sem cobrança) |

**Respostas objetivas:**

- **Já pode ser comercializado?** Para um **piloto pago e acompanhado**, sim. Para venda aberta em escala, não.
- **Principais impedimentos:**
  - NFC-e fora do PDV e nunca emitida em produção;
  - cobrança em produção não confirmada;
  - créditos de IA indefinidos;
  - restore não ensaiado;
  - sem canal de suporte.
- **Antes do primeiro cliente (mínimo):**
  1. NFC-e no PDV;
  2. Asaas de produção confirmado com uma assinatura real de baixo valor (pode ser você mesmo);
  3. C1 decidido;
  4. ensaio de restore;
  5. WhatsApp de suporte divulgado na tela;
  6. alerta de queda (UptimeRobot ou o monitor da Vercel, gratuitos);
  7. Sentry no navegador.
- **Pode ficar para depois do lançamento:**
  - RLS (com o isolamento na aplicação provado);
  - os ramos salão e academia;
  - marketing;
  - Open Finance;
  - integrações com marketplace;
  - NFS-e (se o foco inicial for varejo).
- **Perfil ideal do primeiro cliente:**
  - varejo pequeno (1 a 3 caixas) de dono presente;
  - Simples Nacional, já com certificado A1;
  - sem e-commerce;
  - insatisfeito com planilha ou caderno, ou com um sistema "pesado";
  - geograficamente acessível para atendimento presencial no começo.
- **Riscos de vender no estado atual:**
  - **fiscal:** uma rejeição em massa ou uma nota não emitida gera multa para o cliente e perda de confiança;
  - **cobrança:** cobrar errado (a mais ou a menos);
  - **perda de dados** sem restore testado;
  - **suporte:** o fundador vira o gargalo.

---

## 11. Novas funcionalidades propostas

Esforço em dias de um desenvolvedor experiente, com o assistente [estimativa]. Valores: A = alto · M = médio · B = baixo.

| # | Categoria | Proposta | Problema que resolve | Público | Valor | Complex. | Custo op. | Dependências | Risco | Prior. | Esforço | Critério de aceite |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| F1 | Essencial | **NFC-e no fechamento da venda** (emitir automaticamente; em falha, fila com reenvio e aviso) | Nota esquecida, cliques a mais, exigência legal | Varejo | A | M | Por nota (Focus) | Focus de produção, A1 do cliente | Rejeição SEFAZ: mostrar o motivo claro | **P0** | 5–8 d | Venda finalizada → nota autorizada em < 5 s no caminho feliz; falha não perde a venda e aparece na fila |
| F2 | Essencial | **Contingência offline da NFC-e** (emissão em contingência quando a SEFAZ cai) | Loja parada com a SEFAZ fora do ar | Varejo | A | A | — | F1, provedor | Regras por UF | P1 | 8–12 d | Com a SEFAZ indisponível, a venda segue e a nota é transmitida depois, dentro do prazo legal |
| F3 | Essencial | **Exigir caixa aberto para vender** (opção da empresa) | Vendas fora do fechamento | Varejo | M | B | 0 | — | — | P1 | 1 d | Com a opção ligada, o PDV não finaliza sem caixa |
| F4 | Essencial | **Devolução com valor** (estorno no financeiro, estoque e nota) — decisão C3 | Medição e financeiro errados | Varejo | A | M | 0 | Decisão C3 | Fiscal | P1 | 5 d | Devolução cria lançamento negativo, volta o estoque e reduz a medição |
| F5 | Experiência | **Modo simples do menu** (6 a 8 itens) | Sobrecarga para pequeno empresário | Todos | A | B | 0 | — | — | **P1** | 2 d | Conta nova abre no modo simples; avançado ligável |
| F6 | Experiência | **Painel no celular** (vendas do dia, estoque baixo, contas da semana) | O dono vive no celular | Donos | A | M | 0 | — | — | P2 | 4 d | Lighthouse mobile ≥ 90; 3 cartões e nenhum gráfico pesado |
| F7 | Automação | **Resumo semanal por e-mail** (e WhatsApp após B12) | O cliente não percebe valor | Todos | A | B | ~0 (Resend) | — | Spam: permitir desligar | **P1** | 2 d | Toda segunda às 7h, e-mail com 5 números e 3 ações sugeridas |
| F8 | Automação | **Pedido de compra a partir da reposição em 1 clique** | Ruptura | Varejo | M | B | 0 | — | — | P1 | 2 d | Da tela de reposição, gera o pedido agrupado por fornecedor |
| F9 | IA | **Importação inteligente de outro ERP ou planilha** | Barreira de troca | Novos clientes | A | M | Baixo | — | Mapeamento errado | **P1** | 5 d | Export do Bling/Tiny (CSV) importado com pré-visualização; ≥ 95% dos campos mapeados certos num arquivo real |
| F10 | IA | **Previsão de caixa de 30 dias com alerta** | Aperto de caixa | Todos | A | B | 0 | — | Previsão errada | P1 | 3 d | Mostra o saldo projetado por dia e a faixa; avisa quando fica negativo |
| F11 | IA | **Detecção de anomalias no caixa e nos descontos** | Furto e erro | Varejo | M | B | 0 | — | Falso positivo | P2 | 3 d | Alerta quando a sangria ou o desconto passa de 3 desvios do padrão do operador |
| F12 | Diferencial | **Integração com maquininha** (TEF ou link com Stone, Cielo, Mercado Pago Point) | Digitar o valor duas vezes, erro de conciliação | Varejo | A | A | Por transação (adquirente) | Contrato com adquirente | Homologação | P2 | 10–15 d | Valor enviado para a maquininha e confirmação de volta ao PDV |
| F13 | Diferencial | **Fiado/crediário com cobrança por PIX** | Comum no varejo de bairro | Varejo | A | M | Por PIX | Mercado Pago (já existe) | Inadimplência do cliente final | P2 | 5 d | Venda a prazo por cliente, limite, cobrança PIX e baixa automática |
| F14 | Retenção | **Saúde do cliente no painel administrativo** (último acesso, vendas por semana, risco) | Cancelamento silencioso | Plataforma | A | B | 0 | — | — | P2 | 3 d | Lista de empresas com "sem venda há 7 dias" |
| F15 | Receita | **Plano anual com desconto** | Caixa e retenção | Plataforma | A | B | 0 | Asaas | — | P2 | 2 d | Contratação anual no checkout e na troca de plano |
| F16 | Receita | **Pacote de créditos de IA avulso** | Receita e controle de custo | Todos | M | B | 0 | C1 | — | P2 | 2 d | Compra de créditos pelo portal, cobrada no Asaas |
| F17 | Custo | **Limite de créditos de IA no teste** | Abuso no trial | Plataforma | M | B | Reduz | — | — | P1 | 0,5 d | Teste com no máximo 20 créditos |
| F18 | Escala | **Verificadores no CI** + teste de carga com k6 | Regressão silenciosa | Engenharia | M | B | Mínimo | Staging | — | P1 | 2 d | Job noturno verde; relatório de carga com 50 lojas simuladas |
| F19 | Escala | **RLS ligado** (B7) | Defesa em profundidade | Plataforma | A | M | 0 | — | Quebrar o fluxo: Preview antes | P1 | 3 d | E2E 15/15 com `DB_RLS=on` |
| F20 | Longo prazo | **NFS-e** (saúde e salão) | Profissional de serviço precisa de nota | Saúde | A | A | Por nota | Focus (municípios) | Varia por município | P3 | 10+ d | Emissão em 3 municípios-alvo |
| F21 | Longo prazo | **Integração com loja virtual / marketplace** (Nuvemshop primeiro) | Varejo que também vende online | Varejo | A | A | API | Parcerias | Escopo grande | P3 | 15+ d | Estoque sincronizado nos dois sentidos |

---

## 12. Maturidade (0–100)

| Dimensão | Nota | Justificativa |
|---|---|---|
| Arquitetura | **78** | Monólito bem dividido, provedores atrás de interfaces, decisões documentadas. Perde por RLS fora de uso e pela regra de dinheiro dupla |
| Qualidade de código | **75** | Tipado, `tsc` limpo, convenções seguidas, comentários de porquê. 144 TODOs, nomes duplicados, lint antigo |
| Segurança | **70** | Isolamento provado (30/30), RBAC, 2FA, CSP, webhooks fechados. Perde pelo lockout em memória, RLS desligado, verificadores quebrados e `db:push` perigoso |
| Performance | **78** | Medida e corrigida hoje (3–6 ms por consulta, ~310 ms de navegação). Restam partida a frio e listas sem paginação |
| Escalabilidade | **62** | Aguenta centenas de lojas pequenas [estimativa]; sem teste de carga, sem fila para emissões |
| Banco de dados | **72** | 84 modelos coerentes, 58 migrações, índices para medição, soft delete. RLS pronto e desligado; restore não ensaiado |
| Experiência do usuário | **55** | Onboarding forte, mensagens claras. Menu sobrecarregado, nota fora do PDV, mobile fraco, sem teste com usuário |
| Funcionalidades | **62** | Amplitude grande (varejo + saúde). Lacunas essenciais no fiscal e na devolução |
| Integração entre módulos | **74** | Venda atômica exemplar. Fiscal e devolução desconectados |
| Inteligência artificial | **58** | Bem medida e governada, mas pouco transformadora: mais opinião que automação |
| Automação | **40** | Crons de fechamento e resumos de estoque/financeiro. Quase nada proativo para o cliente |
| Testes | **80** | 1.183 unitários, E2E no staging com sandbox, verificadores contra banco real. Sem cobertura medida; verificadores fora do CI e dois quebrados |
| Documentação | **85** | Excepcional para engenharia (AGENTS, D1–D62, BLOCKERS). Nenhuma para o cliente |
| Monetização | **55** | Motor e fatura excelentes. Cobrança real não confirmada, variável desligada, créditos provisórios, Flex dominado pelo Growth |
| Maturidade comercial | **25** | Nenhum cliente pagante em plano atual, 1 venda em 30 dias em produção, sem suporte nem central de ajuda |
| Preparação para produção | **60** | Deploy, health, Redis, R2, Sentry no servidor. Restore não ensaiado, sem alerta de queda |
| Competitividade | **40** | Diferencial de simplicidade e IA. Atrás em fiscal, integrações e marca |

**Média simples: 63. Avaliação geral ponderada: 58/100**, com peso dobrado em Segurança, Funcionalidades, Maturidade comercial e Preparação para produção.

**Leitura:** a engenharia está pronta para um piloto. O que falta é **fechar o ciclo do dinheiro e da nota fiscal** e **ter clientes reais**. Mais funcionalidades antes disso não aumentam a nota que importa.

---

## 13. Roadmap

### 13.1 Backlog por prioridade

**P0 — Crítico (impede vender ou arrisca dados e operação)**

1. F1 — NFC-e emitida no fechamento da venda, com fila de reenvio.
2. Asaas de produção confirmado (`ASAAS_ENV`, chave, webhook) e uma assinatura real de baixo valor de ponta a ponta.
3. C1 (créditos de IA) e C4 (regras da cobrança avulsa) decididos; ligar `BILLING_CHARGE_INVOICES`.
4. Ensaio de restore (B8).
5. S1 — lockout de senha por e-mail no Redis.
6. S4 — `db:push` recusando produção.
7. Primeira NFC-e real com o cliente-piloto (B2).

**P1 — Alta (lançamento e operação)**

1. Canal de suporte no produto e uma central de ajuda mínima (10 artigos).
2. Alerta de queda e Sentry no navegador.
3. F3 (caixa obrigatório), F5 (modo simples), F7 (resumo semanal), F8 (compra em 1 clique), F9 (importação inteligente), F10 (previsão de caixa), F17 (limite no teste).
4. Aviso de troca Flex → Growth.
5. F18 (verificadores no CI, consertar `check-ataques`) e F19 (RLS).
6. F4 (devolução com valor, após C3).
7. F2 (contingência NFC-e).

**P2 — Média (experiência, retenção, competitividade)**

F6, F11, F12, F13, F14, F15, F16. Também: lote e validade, GTIN, paginação no servidor do seletor de produtos, NCM assistido, painel de saúde do cliente, auditoria de acessibilidade.

**P3 — Evolução**

F20 (NFS-e), F21 (loja virtual), abrir salão e academia (C5), refazer o marketing, Open Finance.

### 13.2 Linha do tempo

Considera um desenvolvedor com o assistente e o fundador cuidando de comercial e suporte.

| Janela | Entregas | Resultado esperado |
|---|---|---|
| **7 dias** | S1, S4, consertar `check-ataques`, F3, F17, alerta de queda, Sentry no navegador, decidir C1/C4, confirmar o Asaas de produção, ensaio de restore | Base segura e cobrança real pronta para ligar |
| **30 dias** | F1 (NFC-e no PDV), F5 (modo simples), F7 (resumo semanal), aviso Flex/Growth, suporte e ajuda mínima, **3 a 5 lojas piloto** com a primeira nota real | Primeiros clientes pagantes usando no dia a dia |
| **60 dias** | F9 (importação), F10 (previsão de caixa), F8, F19 (RLS), F18 (CI + carga), F4 (devolução) | Troca de sistema facilitada; segunda camada de segurança |
| **90 dias** | F2 (contingência), F6 (mobile), F14 (saúde do cliente), F15 (anual), F11 (anomalias); 15 a 25 clientes | Produto estável para venda sem acompanhamento individual |
| **6 meses** | F12 (maquininha), F13 (fiado), F16 (créditos avulsos), decisão sobre NFS-e e salão/academia com base nos dados dos pilotos, F21 se o mercado pedir | Diferenciais competitivos; expansão de ramo guiada por dado |

**Regra de ouro:** não abrir ramo novo nem módulo grande antes de ter 10 clientes pagantes de varejo usando o PDV com nota fiscal real.

---

## Fontes externas (seção 8)

- [Bling — GoSmarter, guia de mai/2026](https://gosmarter.com.br/bling-para-marketplace/) · [iDinheiro, 2026](https://www.idinheiro.com.br/negocios/sistemas-erps/)
- [Conta Azul — planos (site oficial)](https://contaazul.com/planos/)
- [Omie — preços (site oficial)](https://www.omie.com.br/precos/index.md) · [Quasa — comparativo Omie × Conta Azul](https://quasa.io/pt/media/omie-ou-conta-azul-faturamento-e-estoque-podem-dobrar-o-custo-do-erp)
- [GestãoClick — Capterra](https://www.capterra.com/p/207022/GestaoClick/) · [comparativo para adegas](https://hackceleration.com/pt/labs/melhor/sistema-para-adega)
- [Olist Tiny — Nuvemshop](https://www.nuvemshop.com.br/loja-aplicativos-nuvem/olist-erp) · [GoSmarter](https://gosmarter.com.br/tiny-erp-para-e-commerce/)
