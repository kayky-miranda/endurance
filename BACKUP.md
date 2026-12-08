# Backup & Restore — ENDURANCE (produção)

Banco: PostgreSQL no **Neon** (schema `endurance_main`). Arquivos: **Cloudflare R2**.

## Camadas de proteção

1. **PITR do Neon (principal).** O Neon guarda o histórico do banco (WAL) e
   permite restaurar para qualquer instante dentro da janela de retenção.
   - Verifique/aumente a janela em: Console Neon → projeto → *Settings →
     Storage → History retention* (recomendado: **7 dias** ou mais no plano pago).
   - Restaurar: *Branches → Restore* → escolha data/hora → o Neon cria um
     branch com o estado daquele momento.
2. **Dump lógico semanal para o R2 (cinto e suspensório).** Protege contra
   perda da conta Neon e permite guardar retenção longa (90 dias).
   ```bash
   # requer pg_dump 16+ e as envs DATABASE_URL / STORAGE_S3_* do .env de produção
   node scripts/backup-db.mjs
   ```
   O script gera `backups/endurance-AAAA-MM-DD.sql.gz` e envia ao bucket R2
   em `backups/`. Agende semanalmente (Task Scheduler/cron de uma máquina de
   confiança, ou GitHub Actions com secrets).
3. **Arquivos (R2).** O bucket de uploads deve ter *versioning* ativado no
   painel da Cloudflare (Settings do bucket) — deleção acidental vira restore.

## Runbook de restore (incidente de dados)

1. **Congele escritas**: no Vercel, defina `MAINTENANCE=1` (ou pause o deploy)
   para evitar que dados novos se misturem ao restore.
2. **Identifique o instante** do incidente pelos logs (Sentry/ActivityLog).
3. **Restore pontual (preferido)**: Neon → *Restore* para o minuto anterior ao
   incidente, em um **branch novo**. Valide o branch com o ensaio — ele dá um
   veredicto, em vez de deixar você conferir número por número na pressa:

   ```bash
   RESTORE_URL="<connection string do branch>"    ORIGEM_URL="<connection string da origem>"    npx tsx --conditions=react-server scripts/ensaio-restore.mts
   ```

   Confere migrações aplicadas, tabelas críticas povoadas, o RPO real em
   horas e se o catálogo comercial resolve. Só leitura nos dois bancos; e
   recusa-se a rodar se as duas URLs forem o mesmo endpoint.
4. **Corte**: aponte `DATABASE_URL` no Vercel para o branch restaurado
   (ou promova o branch a primary no Neon) e redeploye.
5. **Se o Neon estiver indisponível**: novo Postgres em qualquer provedor →
   `gunzip -c dump.sql.gz | psql $NOVA_URL` → `npx prisma migrate deploy` para
   conferir drift → atualizar `DATABASE_URL`.
6. **Pós-incidente**: registre no log de incidentes o que foi perdido entre o
   ponto de restore e o congelamento; comunique as organizações afetadas.

## Ensaio periódico (trimestral)

Backup que nunca foi restaurado não é backup, e restore que ninguém conferiu
não é restore. O ensaio existe para que a primeira vez não seja no incidente.

1. Neon → *Branches → Restore*, instante qualquer dentro da retenção, branch
   descartável.
2. `RESTORE_URL=… ORIGEM_URL=… npx tsx --conditions=react-server scripts/ensaio-restore.mts`.
3. Saída 0 = o branch serviria. Saída 1 = **o restore não serve**, e isso é a
   descoberta mais valiosa possível num dia tranquilo.
4. Apague o branch.

O ensaio **não corta nada**: não aponta `DATABASE_URL`, não promove branch,
não escreve. O corte é decisão de operação, nunca de script.

Separadamente, uma vez por trimestre: baixe o último dump do R2 e restaure em
um Postgres local — é a camada que protege contra a perda da conta Neon, e o
ensaio acima não a exercita.
