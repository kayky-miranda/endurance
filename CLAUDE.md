# CLAUDE.md

Ponto de entrada para agentes. Não repete o que já está documentado: aponta
para onde está e lista as regras que não podem ser quebradas.

## Leia antes de abrir código

1. [`AGENTS.md`](AGENTS.md) — o que o projeto é, mapa dos arquivos,
   invariantes, convenções, comandos e armadilhas já pisadas.
2. [`DEVELOPMENT_PROGRESS.md`](DEVELOPMENT_PROGRESS.md) — "Estado atual" no
   topo: o que resta do plano e o estado real dos bancos e do deploy.
3. [`DEVELOPMENT_PLAN.md`](DEVELOPMENT_PLAN.md) — escopo aprovado e critérios
   de aceite.
4. [`BLOCKERS.md`](BLOCKERS.md) — o que depende de credencial, autorização ou
   decisão comercial (as `C*`).
5. [`TECHNICAL_DECISIONS.md`](TECHNICAL_DECISIONS.md) — o porquê de cada
   escolha (`D*`).

Ao retomar, confira o repositório antes de confiar nos documentos:
`git status`, `git log endurance/main..HEAD`, `npx vitest run`, `npx tsc --noEmit`.

## Regras que não se negociam

- **O `.env` é PRODUÇÃO.** Staging é `.env.staging.local`. Script que escreve
  roda com `--env-file=.env.staging.local`. Prisma CLI lê o `.env` sozinho —
  para o staging, passe `DATABASE_URL` no processo e confira o host antes.
- **Push na `main` publica em produção.** Sem autorização explícita do
  usuário, commit fica local.
- **Sem autorização explícita, não:** deploy, migração em produção, cobrança
  real, emissão fiscal real, contratação de serviço pago, alteração destrutiva
  de banco, exposição de credencial.
- **Gateway e provedor fiscal só em sandbox/homologação.** Asaas: chave
  `$aact_hmlg…`. Focus NFe: token de homologação. Produção do Focus está travada
  por `FOCUS_NFE_ALLOW_PRODUCTION`; cobrança avulsa por `BILLING_CHARGE_INVOICES`.
- **Isolamento multiempresa.** Todo acesso confere `organizationId`. Fora de
  sessão (cron, webhook): descubra a empresa com `prismaAdmin` e trabalhe dentro
  de `comEscopo`; transação sob escopo é `orgTx`, nunca `prisma.$transaction`.
- **Dinheiro em centavos inteiros.** O motor de preço não usa ponto flutuante.
- **Verificar no real, não só em mock.** Os `scripts/check-*.mts` e
  `scripts/verificar-*.mts` existem para isso; teste verde não diz o que está no
  banco nem o que o gateway aceita.
- **Scripts: `npx tsx --conditions=react-server ...`.** Sem a flag, o
  `server-only` que todo `lib/` importa lança erro em Node puro.
- **E2E (`npm run test:e2e`) roda no staging** e recusa o banco do `.env`;
  o cadastro usa o sandbox do Asaas (D58).
- **Documente ao terminar cada atividade:** progresso, decisão, bloqueio.
