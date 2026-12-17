# Relatório / Checklist de Migração — Legado x Cloudflare (PDV‑MASTER)

**Data da verificação:** 17/12/2026  
**Escopo comparado:** legado (`PDV-MASTER/backend`, `PDV-MASTER/worker`, `PDV-MASTER/frontend`, `PDV-MASTER/android`) x novo (`PDV-MASTER/workers`, `PDV-MASTER/admin-dashboard`) + D1 de produção.

**Fontes checadas:** rotas antigas e novas, schema/migrations dos dois lados, serviços, páginas/componentes, `wrangler.jsonc`, consultas diretas no D1 `pdv-master-prod` (`bcfc97c6-06f1-4281-9f29-e2add11b16bb`).

**Legenda:** ✅ Migrado/OK · 🟡 Parcial · ❌ Não migrado · 🔁 Renomeado/substituído · ⚠️ Atenção/decisão

---

## 1. Resumo executivo

| Área | Status | Observação |
|---|---|---|
| Banco D1 / schema | ✅ | Paridade completa com o legado + tabela nova `nfe_records`. Migrations `0001`–`0004` aplicadas. |
| Dados migrados | ✅ | 3 usuários, 127 produtos, 2 clientes, 1 fornecedor, 16 vendas, 22 itens, 9 pagamentos, 9 caixas, 13 transações de caixa, 142 kardex, 5 financeiro, 5 settings, 130+ audit_logs. |
| API — núcleo operacional | ✅/🟡 | Vendas, caixa, estoque, produtos, clientes, fornecedores, financeiro, relatórios, uploads, fiscal e etiquetas funcionam. |
| API — rotas legadas ausentes | ❌ | `/register/*` administrativos, `/settings/batch`, `/finance/summary/dashboard`, `/admin/migrate|seed`, `/ai/business-analysis`, `/auth/validate`. |
| Segurança/auditoria | ✅/🟡 | P0 corrigidos nesta rodada (escalação de privilégio, logout server-side, `must_change_password`, auditoria, headers, rate limit de login). Falta sanitização/anti-SQLi dedicada e rate limit geral. |
| Frontend | 🟡 | Páginas principais + troca de senha migradas; faltam offline/sync, PIX QR, IA, export CSV, configurações avançadas, fechamento forçado de caixa. |
| Fiscal | 🟡 | Código portado (INI, LC 214/2025 + LC 235/2026, emissão/cancelamento/impressão), mas bloqueado por falta de acesso ao ACBr Monitor. `nfe_records` está vazia (0 linhas). |
| Android | ⚠️ | Fora do novo dashboard; não foi validado e provavelmente é incompatível com as rotas renomeadas. |

**Conclusão:** o **núcleo do sistema foi migrado e está operacional**, e os **bloqueadores P0 de segurança foram corrigidos**. Ainda existem lacunas funcionais (offline, PIX QR, IA, configurações avançadas, gestão administrativa de caixa) e a dependência de infraestrutura do ACBr antes de considerar a migração 100% concluída.

### Correções P0 aplicadas em 17/12/2026

- [x] ✅ **Escalação de privilégio em `PATCH /api/users/:id` corrigida**: auto-edição só permite `name`/`email`; `role`, `is_active`, `must_change_password` e `password` exigem permissão `users:update`. Role validado contra `ADMIN|MANAGER|CASHIER`.
- [x] ✅ **Logout server-side**: `POST /api/auth/logout` incrementa `token_version` e invalida tokens; dashboard chama a API no logout.
- [x] ✅ **`must_change_password` aplicado no Worker** (`403 PASSWORD_CHANGE_REQUIRED`) exceto em `/auth/me`, `/auth/change-password` e `/auth/logout`; nova tela `ChangePasswordPage` com redirecionamento obrigatório e item “Alterar senha” no menu.
- [x] ✅ **Auditoria de mutações** gravando em `audit_logs` via `waitUntil`; endpoint `GET /api/audit` (permissão `audit:read`).
- [x] ✅ **Headers de segurança** (nosniff, X-Frame-Options DENY, HSTS, Referrer-Policy, Permissions-Policy), **rate limit de falhas de login** via `RATE_LIMIT_KV` (20 tentativas/15 min por IP, fail-open) e `GET /api/security-status` (ADMIN).
- [x] ✅ **Senha do usuário legado `admin@pdvmaster.br` resetada** para hash PBKDF2 com `must_change_password=1` (troca obrigatória no primeiro login).
- [x] ✅ **Smoke test em produção: 20/20 PASS** (headers, login, escalação bloqueada, troca obrigatória, troca de senha invalidando token, logout invalidando token, auditoria persistida, security-status, login do admin legado com troca forçada, limpeza do usuário de teste).
- [ ] ⚠️ **ACBr Monitor** continua inacessível do Worker até configurar Cloudflare Tunnel ou `ACBR_HOST`/`ACBR_PORT`/`settings.acbr`.

---

## 2. Banco de dados e infraestrutura

### 2.1 Schema e objetos — ✅
- **Tabelas legadas recriadas:** `users`, `settings`, `products`, `customers`, `cash_registers`, `sales`, `sale_items`, `sale_payments`, `cash_transactions`, `kardex`, `financial_records`, `suppliers`, `sync_queue`, `audit_logs` — todas presentes no D1.
- **Tabela nova:** `nfe_records` (`workers/migrations/0004_fiscal_nfe_records.sql`) para chave, número, série, protocolo, XML, QR Code e transição fiscal.
- **Paridade adicional:** `0002_schema_parity.sql` adicionou endereço/contato de clientes e fornecedores, `unit` livre em produtos, `supplier_name`/`image_name`; `0003` corrigiu o CHECK de documento de fornecedores.
- **Dados legados cobertos:** migrations legadas `0002` (idempotência, `sale_payments`, `token_version`, campos fiscais), `0003`/`0006` (fornecedores e `supplier_id`), `0004` (role `MANAGER`), `0005` (`unit` texto, kardex numérico) já refletidas no schema novo.
- **Live D1:** 18 tabelas (16 de domínio + internas), 39 índices, 11 triggers, 3 views (`v_active_products`, `v_sales_detail`, `v_cash_register_state`), FTS5 `products_fts`.
- **Triggers autoritativos presentes:** `trigger_kardex_stock_update`, `trigger_cash_transactions_balance_insert/delete`, `updated_at` de users/products/customers/financial/suppliers e triggers FTS.
- **Migrations Wrangler aplicadas:** `d1_migrations` tem `0001`–`0004`. ⚠️ A tabela `schema_migrations` contém só a linha `baseline` — cosmético, mas vale alinhar.

### 2.2 Bindings/infra — 🟡/⚠️
- ✅ Bindings configurados em `workers/wrangler.jsonc`: D1, R2 (`ASSETS_BUCKET`, `BACKUP_BUCKET`), KV (`CACHE_KV`, `SESSION_KV`, `RATE_LIMIT_KV`), Queues (`pdv-fiscal`, `pdv-sync`, `pdv-reports`), Durable Object, AI, crons.
- ✅ `RATE_LIMIT_KV` agora é usado no rate limit de falhas de login.
- ❌ **Não há uso efetivo no código** de `CACHE_KV`, `SESSION_KV`, Durable Object (`CASH_REGISTER_DO`), AI, `SYNC_QUEUE`, `REPORT_QUEUE`; nenhum `FISCAL_QUEUE.send()` é chamado — a emissão fiscal roda síncrona na rota.
- ❌ Consumidores `syncQueueConsumer` e `reportQueueConsumer` são `TODO`; crons `dailyClose`, `syncOffline`, `weeklyBackup` também são `TODO`.
- ✅ Consumidor `pdv-fiscal` implementado (emit/cancel).

---

## 3. APIs — comparativo rota a rota

### 3.1 Autenticação e usuários
| Legado | Novo | Status | Observação |
|---|---|---|---|
| `POST /auth/login` | `POST /api/auth/login` | ✅ | PBKDF2; retorna `access_token`, `refresh_token`, `user`; rate limit de falhas por IP. |
| `GET /auth/profile` | `GET /api/auth/me` | 🔁 | Equivalente. |
| `POST /auth/change-password` | `POST /api/auth/change-password` | ✅ | Limpa `must_change_password` e invalida tokens. |
| — | `POST /api/auth/refresh` | ✅ | Novo (access 15 min / refresh 7 dias). |
| `POST /auth/logout` | `POST /api/auth/logout` | ✅ | Incrementa `token_version`; dashboard usa no logout. |
| `GET /auth/validate` | — | ❌ | Sem equivalente. |
| Bloqueio `403 PASSWORD_CHANGE_REQUIRED` | ✅ | ✅ | Aplicado no `authMiddleware` + tela dedicada no dashboard. |
| `/api/admin/users` GET/POST/PUT/DELETE | `/api/users` GET/POST/PATCH/DELETE | 🔁/✅ | `PATCH` substitui `PUT`; delete é soft delete (`is_active=0`); escalação de privilégio corrigida. |
| `POST /admin/migrate`, `/admin/seed` | — | ❌ | Scripts administrativos não portados. |

### 3.2 Produtos e estoque
| Legado | Novo | Status | Observação |
|---|---|---|---|
| `GET /products`, `GET /products/:id`, `POST /products`, `DELETE /products/:id` | iguais sob `/api` | ✅ | Busca com filtro/paginação. |
| `PUT /products/:id` | `PATCH /api/products/:id` | 🔁/🟡 | Novo faz update dinâmico sem allowlist/zod do legado — aceita inclusive `stock` direto, burlando o Kardex. |
| `POST /products/:id/stock` (`SALE/SUPPLY/ADJUSTMENT`) | `POST /api/products/:id/stock/sale|supply|adjustment` | 🔁/✅ | Separado por operação; frontend só usa `adjustment`. |
| `POST /products/import` | `POST /api/products/import` | ✅ | CSV com cabeçalho estrito, NCM/CEST validados. |
| `POST /products/invoice-entry` | `POST /api/products/invoice-entry` | ✅ | XML NF-e, chave 44 dígitos, idempotente por chave. |
| — | `GET /api/products/search`, `/low-stock` | ✅ | Novos; ⚠️ existe também `GET /products/search` público fora de `/api` (sem auth). |
| `GET /products?active=true` (legado) | `active` esperado como `1/0` | ⚠️ | O dashboard novo funciona (default `1`); frontend legado enviando `true` ficaria incompatível (`parseInt('true')`). |

### 3.3 Vendas
| Legado | Novo | Status | Observação |
|---|---|---|---|
| `POST /sales` | `POST /api/sales` | ✅ | Idempotência SHA‑256, pagamentos múltiplos com soma exata, exige caixa aberto, Kardex/caixa via trigger, snapshot de resposta. |
| `GET /sales`, `GET /sales/:id` | iguais | ✅ | Filtros de data/operador/cliente/pagamento/status. |
| `POST /sales/:id/cancel` | `POST /api/sales/:id/cancel` | ✅ | Estorna estoque via Kardex e remove transações de caixa; smoke test validou. |
| `GET /sales/analytics/summary`, `/daily/summary` | iguais | ✅ | Migrados. |
| — | `POST /api/fiscal/emitir-nfce/:saleId` + cancelamento via fila | ✅/🟡 | Código ok; ACBr inacessível. |

### 3.4 Clientes, fornecedores e financeiro
| Legado | Novo | Status | Observação |
|---|---|---|---|
| `GET /customers`, `POST`, `PUT /:id` | `GET /api/customers`, `POST`, `PATCH /:id` | ✅/🔁 | `PATCH` substitui `PUT`; falta `GET /customers/:id` do legado. |
| `GET /suppliers`, `POST` (legado era público e sem auth) | `GET`, `GET /:id`, `POST`, `PATCH /:id`, `DELETE /:id` autenticados | ✅ | Migrado e melhorado (CRUD completo). |
| `GET /finance`, `POST`, `PUT /:id`, `DELETE /:id` | `GET /api/financial`, `POST`, `PATCH /:id`, `DELETE /:id` | 🔁/🟡 | Renomeado; ⚠️ `GET /financial` retorna `total` = tamanho da página, não o COUNT total; UI não tem botão de excluir. |
| `GET /finance/summary/dashboard` | — | ❌ | Resumo financeiro do dashboard não existe no novo Worker. |

### 3.5 Caixa (`/register` → `/cash-register`)
| Legado | Novo | Status | Observação |
|---|---|---|---|
| `GET /register/current` | `GET /api/cash-register/current` | 🔁/✅ | |
| `POST /register/open`, `/close`, `/transaction` | `/api/cash-register/open`, `/close`, `/transaction` | 🔁/✅ | Transação genérica restrita a `SUPPLY`/`BLEED`. |
| `GET /register/:id/summary` | `GET /api/cash-register/:id/summary` | 🔁/✅ | |
| — | `GET /api/cash-register/:id/validate` | ✅ | Novo endpoint de integridade. |
| `GET /register/closed` | — | ❌ | Histórico de caixas fechados não migrado (API e UI). |
| `GET /register/open` (admin) | — | ❌ | Lista de caixas abertos para admin não migrada. |
| `POST /register/:id/force-close` (admin) | — | ❌ | Fechamento forçado não migrado (API e UI). |
| `GET /register/transactions` (admin) | — | ❌ | Listagem global admin não migrada. |

### 3.6 Relatórios, configurações, fiscal, uploads e IA
| Legado | Novo | Status | Observação |
|---|---|---|---|
| `GET /reports`, `GET /reports/sales`, `GET /reports/kardex` | `GET /api/reports/sales-summary`, `/inventory-value`, `/kardex` + filtros em `/sales` | 🔁/🟡 | Kardex migrado e melhorado (paginado); resumo legado e relatório de vendas genérico substituídos por endpoints específicos. |
| `GET /settings`, `GET /settings/:key`, `POST /settings/batch`, `PUT /settings/:key` | `GET /api/settings`, `PATCH /api/settings/:key` | 🟡 | Faltam `GET /:key` e `POST /batch`; `PATCH` só faz `UPDATE` (se a chave não existir, retorna sucesso sem gravar) e não substitui o upsert do legado. |
| `GET /fiscal/status`, `POST /fiscal/emitir-nfce/:saleId`, `POST /fiscal/imprimir/:saleId` | iguais sob `/api` | ✅/🟡 | Portadas com `FiscalService` D1 + `nfe_records`; **bloqueadas** até configurar ACBr/Tunnel. |
| `POST /uploads` + estáticos `/uploads` | `POST /api/uploads` + `GET /uploads/:filename` | ✅ | R2 `ASSETS_BUCKET`; frontend novo faz upload de imagem de produto. |
| `POST /ai/business-analysis` + `GeminiService` | — | ❌ | Análise de negócio (Groq) e auditoria NCM com Gemini não migradas. |
| `GET /security-status` | `GET /api/security-status` (ADMIN) | ✅ | Novo endpoint equivalente sob `/api`. |
| — | `GET /api/audit` | ✅ | Novo endpoint de consulta dos logs de auditoria (permissão `audit:read`). |

---

## 4. Segurança, permissões e auditoria

- ✅ **RBAC:** ADMIN/MANAGER/CASHIER com permissões granulares; CASHIER restrito a `sales:create`, `products:read`, `customers:read`, `cash_register:open/close/read`; rotas administrativas bloqueadas; smoke test 26/26 passou.
- ✅ **JWT:** access 15 min + refresh 7 dias, `token_version`, `iss/aud`, CORS com allowlist.
- ✅ **Escalação de privilégio corrigida** em `PATCH /api/users/:id` (auto-edição de campos sensíveis exige `users:update`).
- ✅ **Logout server-side** via `POST /api/auth/logout` + incremento de `token_version`.
- ✅ **`must_change_password`** aplicado no Worker (`403 PASSWORD_CHANGE_REQUIRED`) e fluxo de troca obrigatória no dashboard.
- ✅ **Auditoria de mutações** em `audit_logs` via middleware (`waitUntil`), com `GET /api/audit` para consulta.
- ✅ **Headers de segurança** + **rate limit de falhas de login** (KV) + endpoint `/api/security-status`.
- 🟡 **Validação mais fraca:** `POST/PATCH /api/products` sem validação equivalente ao zod/express-validator legado; `PATCH` aceita qualquer coluna; `GET /products/search` público fora de `/api`.
- 🟡 **Sanitização/anti-SQLi dedicadas do legado** (`inputSanitization`, `sqlInjectionProtection`) não foram portadas como middleware; as queries usam prepared statements/bindings do D1 (mitigação principal). Rate limit geral do legado também estava desabilitado; o novo só aplica rate limit em falhas de login.
- ⚠️ **Senhas legadas:** hashes antigos eram bcrypt; o novo Worker só aceita PBKDF2. Estado live após esta rodada:
  - `admin@pdvmaster.com` → `pbkdf2$` ✅ funciona
  - `jrrjunior27@gmail.com` → `pbkdf2$` ✅ já convertido
  - `admin@pdvmaster.br` → `pbkdf2$` ✅ resetada nesta rodada com `must_change_password=1` (troca obrigatória no primeiro login).

---

## 5. Serviços e regras de negócio

- ✅ `salePricing.ts` portado para Worker (cálculo de itens, descontos, validação de pagamentos).
- ✅ `salePricing` + criação de venda: idempotência, soma de pagamentos, estoque/caixa via triggers, snapshot.
- ✅ `inventory.ts` / `cashRegister.ts` novos com validação de integridade; D1 triggers autoritativos.
- ✅ `fiscalService.ts` portado do backend para D1 (1376 linhas; INI, LC 214/2025 + LC 235/2026, emissão, cancelamento, status, DANFE) + `nfe_records`.
- ✅ `acbrService.ts` portado para `cloudflare:sockets` com resolução de host/porta (env/settings).
- ❌ `syncQueueConsumer` / `reportQueueConsumer` / crons são stubs `TODO`; sem produtores de fila no fluxo atual.
- ❌ Sem serviço equivalente a `offlineCacheService`, `syncService` (outbox IndexedDB) e `PixService`.

---

## 6. Frontend (`admin-dashboard`) x legado (`frontend`)

### 6.1 Páginas migradas/novas
| Legado | Novo | Status | Observação |
|---|---|---|---|
| `Login.tsx` | `pages/auth/LoginPage.tsx` + `ChangePasswordPage.tsx` | ✅ | Redirect por role, erro de rede x credencial, redireciona para troca obrigatória; alteração de senha disponível no menu do usuário. |
| `Dashboard.tsx` | `pages/dashboard/DashboardPage.tsx` | 🟡 | Cards, estoque baixo, ações rápidas, vendas recentes; **sem gráfico de fluxo de vendas e sem insights Groq/IA**. |
| `POS.tsx` | `pages/pos/PosPage.tsx` | 🟡 | Busca/código de barras, carrinho, desconto item/global, pagamento único e split, cliente, abrir/fechar caixa, comprovante, emitir NFC-e, caixa obrigatório para CASHIER. **Faltam:** modo offline/fila, PIX QR (BR Code/QR/copiar), atalhos F1/F2/F5/F8/F9/F10, sangria/suprimento dentro do POS (foi para página Caixa), cancelamento de item com auditoria, fluxo de caixa encerrado dedicado. |
| `Inventory.tsx` | `pages/products/ProductsPage.tsx` + `ProductImportModal` + `InvoiceEntryModal` + `LabelsPage` + `KardexPage` | ✅/🟡 | CRUD, upload de imagem, ajuste de estoque via Kardex, importação CSV, importação XML NF-e, etiquetas Code 128, Kardex com filtros. **Falta:** exportação CSV (`CsvService.exportProducts`), movimentação direta de suprimento/venda na UI, auditoria NCM com Gemini. |
| `Reports.tsx` | `pages/reports/ReportsPage.tsx` + `KardexPage` | 🟡 | Resumo de vendas, analytics por pagamento, resumo diário, valor de estoque, vendas do período, top produtos. **Faltam:** caixas abertos, histórico de caixas fechados, fechamento forçado, relatório financeiro por período. |
| `Finance.tsx` | `pages/financial/FinancialPage.tsx` | 🟡 | Listar/filtrar/criar/editar; **sem excluir na UI** (API tem DELETE), sem endpoint/UI de resumo dashboard. |
| `CRM.tsx` | `pages/customers/CustomersPage.tsx` | ✅ | Lista/busca/criar/editar (PATCH). |
| `Settings.tsx` | `pages/settings/SettingsPage.tsx` + `pages/users/UsersPage.tsx` | 🟡 | Empresa, fiscal, pagamento, sistema; usuários em página separada com criar/editar/reset senha. **Faltam:** upload de logo/aparência, certificado A1 + senha, aba ACBr (habilitar/host/porta/testar), aba logs de auditoria, status de sincronização, exclusão/desativação de usuário na UI (API tem). |
| (novo) | `pages/suppliers/SuppliersPage.tsx` | ✅ | CRUD completo com endereço/contato. |
| (novo) | `pages/sales/SalesPage.tsx` | ✅ | Filtros, detalhes, itens, pagamentos, cancelamento com motivo, emitir NFC-e. |
| (novo) | `pages/cash/CashRegisterPage.tsx` | 🟡 | Caixa atual, abrir, fechar com contagem/diferença, movimentações. **Sem** lista de caixas fechados/abertos admin e fechamento forçado. |

### 6.2 Serviços do frontend legado não migrados
- ❌ Offline: `offlineCacheService.ts`, `offlineQueueStore.ts`, `syncService.ts`, `db.ts`, componentes `OnlineStatus`/`SyncStatus` — não existem no dashboard novo. **Impacto:** sem vendas em queda de internet / retry idempotente na fila local. O `sync_queue` do D1 existe, mas está vazio e sem uso.
- ❌ PIX: `pixService.ts` (BR Code EMV + CRC16) e exibição de QR no POS não migrados; existe só o método de pagamento `PIX`.
- ❌ IA: `geminiService.ts` (auditoria NCM) e `POST /ai/business-analysis` (Groq) não migrados.
- ❌ Exportação CSV de produtos.
- ❌ Logs de auditoria locais (`auditService.ts`) e tela de logs.
- ❌ `apiService` com cache offline por operador / fallback de rede.
- ❌ Atalhos de teclado e menu de funções do POS legado.
- ⚠️ `android/` não foi migrado/validado; usa provavelmente as rotas antigas (`/register`, `/finance`, `/auth/profile`, etc.) que foram renomeadas.

---

## 7. Checklist final de pendências (priorizado)

### P0 — Bloqueadores / segurança
- [x] ✅ Corrigir escalação de privilégio em `PATCH /api/users/:id` (auto-edição de `role/is_active`).
- [x] ✅ Implementar `POST /api/auth/logout` com `token_version++` e chamar no logout do dashboard.
- [x] ✅ Aplicar `must_change_password` no `authMiddleware` (403 `PASSWORD_CHANGE_REQUIRED`) e criar tela de troca de senha.
- [x] ✅ Resetar senha do usuário legado `admin@pdvmaster.br` (hash bcrypt substituído por PBKDF2, com troca obrigatória).
- [x] ✅ Reintroduzir auditoria de mutações em `audit_logs`, headers de segurança e rate limit de login.
- [ ] ⚠️ Resolver acesso ao ACBr Monitor (Cloudflare Tunnel ou `ACBR_HOST`/`ACBR_PORT`/`settings.acbr`) para emissão NFC-e real.
- [ ] 🟡 Avaliar/portar sanitização de entrada e proteção anti-SQLi dedicadas (além dos prepared statements) e rate limit geral.

### P1 — Funcionalidades legadas ausentes
- [ ] ❌ Offline/PWA: fila IndexedDB + sync + cache + indicadores online/offline (se a operação precisa vender sem internet).
- [ ] ❌ PIX QR Code no POS (BR Code + copiar + confirmação).
- [ ] ❌ Endpoints/UI administrativos de caixa: `/cash-register/closed`, `/open`, `/transactions`, `/:id/force-close`.
- [ ] ❌ `GET /finance/summary/dashboard` + cards no Financeiro; corrigir `total` do `GET /financial`; botão excluir na UI.
- [ ] ❌ Configurações: `GET /settings/:key`, `POST /settings/batch` ou upsert no `PATCH`; upload de logo, certificado, aba ACBr, logs de auditoria (UI), sync.
- [ ] ❌ `GET /api/customers/:id`; validação/allowlist em `POST/PATCH /products` (não permitir `stock` direto).
- [ ] ❌ Exportação CSV de produtos; botão desativar usuário na UI.
- [ ] ❌ IA: `/ai/business-analysis` + `GeminiService` (ou decisão formal de descartar).
- [ ] ❌ `/auth/validate`, `/admin/migrate`, `/admin/seed` (ou decisão formal de descartar).
- [ ] ❌ Implementar/limpar scaffold não usado: produtores das filas, `syncQueueConsumer`, `reportQueueConsumer`, crons e Durable Object/KV/AI; alinhar `schema_migrations`.

### P2 — Compatibilidade / decisões
- [ ] ⚠️ Definir se o frontend legado e o Android continuam suportados; se sim, criar aliases para rotas renomeadas:
  - `/auth/profile` → `/auth/me`
  - `/register/*` → `/cash-register/*`
  - `/finance` → `/financial`
  - `/admin/users` → `/users`
  - `/products/:id/stock` → `/products/:id/stock/{sale,supply,adjustment}`
  - `PUT /settings/:key` → `PATCH /settings/:key` (com upsert)
  - `PUT /products|/customers/:id` → `PATCH ...`
  - `GET /products?active=true` → aceitar `true/false` além de `1/0`
- [ ] ⚠️ Revisar exposição pública de `GET /products/search` fora de `/api`.
- [ ] ⚠️ Migrar/validar o app Android ou declarar oficialmente o dashboard web como único cliente.
- [ ] ⚠️ Trocar a senha padrão do admin semeado `admin@pdvmaster.com` (`Admin@2026`) em produção.

---

## 8. Evidências principais

- Schema novo: `workers/migrations/0001_initial_schema.sql` a `0004_fiscal_nfe_records.sql`
- Schema legado: `backend/database/schema.sql` + `backend/database/migrations/0001`–`0006`
- Rotas novas: `workers/src/index.ts` (rotas em `api.*`, `authPublic.*`, filas e crons no final do arquivo)
- Rotas legadas: `worker/src/routes/*.ts`, `backend/src/routes/*.ts`
- Permissões/middleware: `workers/src/middleware/auth.ts`
- Serviços: `workers/src/services/{salePricing,inventory,cashRegister,fiscalService,acbrService,auth}.ts`
- Dashboard novo: `admin-dashboard/src/App.tsx`, `src/lib/api.ts`, `src/pages/**` (inclui `src/pages/auth/ChangePasswordPage.tsx`)
- Legado frontend: `frontend/pages/**`, `frontend/services/**`, `frontend/components/**`
- Deploy atual: Worker `c3baf3f1-48d6-4d75-a259-80469eea88be`; dashboard bundle `index-GFEdT5KE.js`.
