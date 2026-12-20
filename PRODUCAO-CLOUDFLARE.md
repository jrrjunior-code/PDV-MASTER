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

  O script faz `DELETE` + `INSERT` de todas as linhas em ordem de FK
  (filhas antes das pais no DELETE; o D1 ignora `PRAGMA foreign_keys=OFF`).
  **Valide antes num banco descartável.** Validado em 20/12/2026 com backup
  real pós-migration-0006: restauração completa num banco local vazio com
  schema de prod (contagens idênticas: 571 linhas) e cópia conferida no R2
  por SHA-256 (`d1-backup/manual/post-0006-2026-12-20.json`). O primeiro
  backup agendado pelo cron ainda precisa de conferência na segunda 03:00 UTC.
  Nota: a cadeia de migrations `0001`→`0006` não reaplica do zero num banco
  vazio (falha na `0005`); prod foi construída por dump — para ambientes
  novos, usar o schema exportado de prod como base.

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

- **Senhas padrão dos seeds**: rotacionadas em prod em 20/12/2026
  (`superadmin@pdvmaster.com` e `admin@pdvmaster.com` com nova senha gerada e
  `must_change_password=1`; senha antiga rejeitada, nova validada via login).
  Resta cada operador trocar a sua no primeiro login.
- Filas `pdv-sync`/`pdv-reports` e seus stubs de código foram removidos na
  limpeza de 20/12/2026 (a fila offline do POS usa IndexedDB + API direta e
  não depende deles); só `pdv-fiscal` está ligada.
- `CashRegisterDurableObject` exportado e não utilizado atualmente.
