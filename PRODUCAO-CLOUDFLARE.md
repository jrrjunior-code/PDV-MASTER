# Produção — PDV Master na Cloudflare (stack canônica)

Atualizado em 20/12/2026.

## Stack oficial

| Camada | Tecnologia | Onde |
|---|---|---|
| API | Hono + TypeScript (Worker) | `workers/` (`pdv-master-worker`) |
| Banco | D1 `pdv-master-prod` (`DB`/`MASTER_DB`) | bindings em `workers/wrangler.jsonc` |
| Arquivos | R2 `pdv-master-assets` / `pdv-master-backups` | bindings idem |
| Rate limit | KV `RATE_LIMIT_KV` | binding idem |
| Fila fiscal | Queue `pdv-fiscal` | binding idem |
| Frontend | React 18 + Vite (build estático) | `admin-dashboard/` |

**Congelado (não deployar, fora do CI):** `backend/`, `frontend/`, `worker/`,
`android/` e scripts Supabase/Docker (`docker-compose*.yml`, `deploy*.ps1`).
Permanecem no repositório como referência histórica; correções novas só na
stack acima. O guia antigo `PRODUCAO.md` descreve apenas esse legado.

## Gates (obrigatórios antes de deploy)

```powershell
cd workers; npm run typecheck; npm run lint; npm test; npm run build
cd ../admin-dashboard; npm run typecheck; npm run lint; npm run build
```

O CI (`.github/workflows/ci.yml`, branch `main`) executa exatamente isso.
Estado em 20/12/2026: typecheck limpo nos dois projetos, 35/35 testes do
Worker passando, builds OK.

## Deploy

```powershell
cd workers; cf deploy            # ou: npm run deploy
cd ../admin-dashboard; npm run build   # publicar dist/ no Pages (mesmo fluxo atual)
```

Confira antes: `cf d1 migrations list pdv-master-prod` (migrations aplicadas).

## Backup e restauração

- Cron semanal (`0 3 * * 1`, segunda 03:00 UTC) exporta todas as tabelas do
  D1 para `pdv-master-backups/d1-backup/<data>/backup-<timestamp>.json`
  (formato `pdv-d1-backup-v1`).
- Restaurar: baixar o JSON do R2 e gerar o SQL:

  ```powershell
  node scripts/restore-d1-backup.mjs backup.json restore.sql
  cf d1 execute pdv-master-prod --remote --file=restore.sql
  ```

  O script faz `DELETE` + `INSERT` de todas as linhas (com FK desligado).
  **Valide antes num banco descartável.** O gerador foi testado com backup
  sintético em 20/12/2026; o primeiro backup real agendado ainda precisa de
  conferência no R2 e de um ensaio de restauração completo.

## Offline (POS)

- Vendas finalizadas sem conexão entram na fila IndexedDB
  (`admin-dashboard/src/lib/offlineQueue.ts`), com o `requestId` estável —
  a API é idempotente, então o reenvio nunca duplica.
- Fila é por operador, reenviada em ordem ao montar o POS ou no evento
  `online`; para na primeira falha e **nunca descarta** item pendente.
  O cabeçalho do POS mostra “• N na fila”.
- Limites: o QR do PIX é gerado pela API (exige conexão na hora de pagar);
  erros 4xx não entram na fila (voltam para correção no caixa); não limpe os
  dados do navegador com vendas pendentes.

## Fiscal (NFC-e) — pronto no código, pendente de credenciais da estação

O caminho de código está completo (`fiscalService`, `acbrService` via
`cloudflare:sockets`, fila `pdv-fiscal`, tabela `nfe_records`). Falta o lado
da estação do lojista, que só o lojista/responsável fiscal pode prover:

1. ACBr Monitor instalado na estação Windows, com certificado A1/CSC/séries.
2. Cloudflare Tunnel (ou host alcançável) da estação → configurar
   `ACBR_HOST`/`ACBR_PORT` (secret/var do Worker) ou a `settings.acbr`
   (enabled/host/porta) — hoje o Worker não alcança `localhost:3434` da estação.
3. Homologação SEFAZ com o responsável fiscal (contingência, cancelamento,
   impressão) antes de emitir em produção.

Sem esses itens, a emissão fiscal real permanece bloqueada — as demais
funções operam normalmente.

## Pendências assumidas (decisão registrada)

- **Senhas padrão dos seeds** (`Admin@2026` em `workers/migrations/0001` e
  `0005`): rotação **adiada por decisão do operador** em 20/12/2026 — continua
  sendo risco ativo; rotacionar no D1 de produção e trocar no 1º login.
- Sync de filas `pdv-sync`/`pdv-reports` e crons de fechamento diário seguem
  como stubs comentados (a fila offline do POS não depende deles).
- `CashRegisterDurableObject` exportado e não utilizado atualmente.
