# PDV Master — Cloudflare Worker

Backend serverless para o sistema PDV Master, rodando na edge da Cloudflare.

## 🏗️ Arquitetura

```
┌─────────────────────────────────────────────────────────────┐
│                      Cloudflare Edge                          │
├─────────────────────────────────────────────────────────────┤
│  Workers (Hono)                                              │
│  ├── Auth Middleware (JWT + RBAC)                            │
│  ├── InventoryService (estoque, kardex)                      │
│  ├── CashRegisterService (caixa, transações)                 │
│  └── API Routes (REST)                                       │
├─────────────────────────────────────────────────────────────┤
│  D1 Database (SQLite)                                        │
│  ├── 13 tabelas (users, products, sales, etc.)              │
│  ├── FTS5 para busca de produtos                             │
│  └── Triggers para consistência (stock, cash balance)        │
├─────────────────────────────────────────────────────────────┤
│  R2 Storage                                                  │
│  ├── assets (logos, imagens)                                 │
│  └── backups (dumps SQL)                                     │
├─────────────────────────────────────────────────────────────┤
│  KV Namespaces                                               │
│  ├── CACHE_KV (cache de queries)                             │
│  ├── SESSION_KV (sessões, rate limiting)                     │
│  └── RATE_LIMIT_KV (rate limiting por IP/user)               │
├─────────────────────────────────────────────────────────────┤
│  Queues                                                      │
│  ├── pdv-fiscal (emissão NFC-e)                              │
│  ├── pdv-sync (sincronização offline)                        │
│  └── pdv-reports (relatórios agendados)                      │
└─────────────────────────────────────────────────────────────┘
```

## 🚀 Quick Start

### Pré-requisitos
- Node.js 22+
- Cloudflare account
- `cf` CLI: `npm install -g cf`

### Setup Local

```bash
# 1. Clone e entre no diretório
cd PDV-MASTER/workers

# 2. Instale dependências
npm install

# 3. Configure variáveis locais
cp .env.example .env.local
# Edite .env.local com seus valores

# 4. Login na Cloudflare
cf auth login

# 5. Crie recursos (execute uma vez)
npm run db:create          # Cria banco D1
npm run kv:create          # Cria KV namespaces
npm run r2:create          # Cria buckets R2
npm run queue:create       # Cria queues
npm run secret:jwt         # Gera e define JWT_SECRET

# 6. Aplica schema no D1
npm run db:schema

# 7. Inicia dev server
npm run dev
```

### Desenvolvimento

```bash
# Dev com hot reload
npm run dev

# Testes
npm test
npm run test:watch

# Type checking
npm run typecheck

# Lint/Format
npm run lint
npm run format
```

## 📦 Deploy

```bash
# Build
npm run build

# Deploy para produção
npm run deploy

# Ou via cf CLI
cf deploy
```

## 🗄️ Banco de Dados (D1)

### Schema
O schema está em `../backend/database/schema_d1.sql` — compatível com SQLite/D1.

### Migração de Dados (Supabase → D1)

```bash
# 1. Export do Supabase (apenas dados)
pg_dump --data-only --column-inserts --no-owner --no-privileges \
  -h <host> -U <user> -d <db> > ../supabase_data.sql

# 2. Transforma para batches D1
npm run migrate:data

# 3. Importa batches (pode demorar)
npm run import:batches
```

### Migrações de Schema
```bash
# Cria nova migration
cf d1 migrations create pdv-master "nome_da_migration"

# Aplica migrations
npm run db:migrate
```

## 🔐 Autenticação

### Login (obter tokens)
```bash
curl -X POST https://api.pdv-master.com/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email": "user@exemplo.com", "password": "senha123"}'

# Response:
# {
#   "access_token": "eyJhbGciOiJIUzI1NiIs...",
#   "refresh_token": "eyJhbGciOiJIUzI1NiIs...",
#   "expires_in": 900,
#   "token_type": "Bearer"
# }
```

### Usar Access Token
```bash
curl -H "Authorization: Bearer <access_token>" \
  https://api.pdv-master.com/products
```

### Refresh Token
```bash
curl -X POST https://api.pdv-master.com/auth/refresh \
  -H "Content-Type: application/json" \
  -d '{"refresh_token": "<refresh_token>"}'
```

### Roles e Permissões

| Role | Permissões Principais |
|------|----------------------|
| `ADMIN` | Todas (inclui users, settings, audit) |
| `MANAGER` | Produtos, clientes, caixa, financeiro, relatórios |
| `CASHIER` | Vendas, produtos (read), clientes, caixa, financeiro (create/read) |

## 📚 API Endpoints

### Auth
- `GET /health` — Health check
- `GET /auth/me` — Usuário logado
- `POST /auth/change-password` — Troca senha

### Produtos
- `GET /products` — Lista (com busca, paginação)
- `GET /products/search?q=termo` — Busca FTS5
- `GET /products/:id` — Detalhe
- `POST /products` — Cria (ADMIN/MANAGER)
- `PATCH /products/:id` — Atualiza (ADMIN/MANAGER)
- `DELETE /products/:id` — Desativa (ADMIN)
- `POST /products/:id/stock/sale` — Registra venda
- `POST /products/:id/stock/supply` — Registra suprimento
- `POST /products/:id/stock/adjustment` — Ajuste manual
- `GET /products/low-stock` — Produtos com estoque baixo

### Caixa
- `POST /cash-register/open` — Abre caixa
- `GET /cash-register/current` — Caixa atual do operador
- `POST /cash-register/transaction` — Registra transação
- `POST /cash-register/close` — Fecha caixa
- `GET /cash-register/:id/transactions` — Histórico
- `GET /cash-register/:id/summary` — Resumo por tipo
- `GET /cash-register/:id/validate` — Valida integridade

### Vendas
- `GET /sales` — Lista com filtros
- `POST /sales` — Cria venda (com itens + pagamentos)

### Clientes
- `GET /customers` — Lista com busca

### Financeiro
- `GET /financial` — Lista com filtros

### Relatórios
- `GET /reports/sales-summary` — Resumo de vendas
- `GET /reports/inventory-value` — Valor do estoque

### Configurações
- `GET /settings` — Todas settings
- `PATCH /settings/:key` — Atualiza setting

## 🧪 Testes

```bash
# Unit tests
npm test

# E2E (requer D1 local)
cf d1 execute pdv-master --local --file=../backend/database/schema_d1.sql
npm run test:e2e
```

## 📁 Estrutura do Projeto

```
workers/
├── src/
│   ├── index.ts              # Entry point (Hono app)
│   ├── middleware/
│   │   └── auth.ts           # JWT + RBAC middleware
│   └── services/
│       ├── inventory.ts      # Estoque + Kardex
│       └── cashRegister.ts   # Caixa + Transações
├── cloudflare.config.ts      # Config cf CLI (TypeScript)
├── wrangler.jsonc            # Config Wrangler (alternativo)
├── package.json
├── tsconfig.json
├── vite.config.ts
├── .env.example
└── README.md
```

## 🔧 Comandos Úteis

```bash
# Console D1 local
cf d1 execute pdv-master --local --command="SELECT * FROM products LIMIT 5;"

# Logs de produção
cf workers tail pdv-master-worker

# Métricas
cf analytics query "SELECT * FROM pdv_events LIMIT 10"

# Backup manual
cf d1 export pdv-master --output=backup_$(date +%Y%m%d).sql
```

## 📝 Variáveis de Ambiente

| Variável | Obrigatória | Descrição |
|----------|-------------|-----------|
| `JWT_SECRET` | ✅ | Chave HS256 (64 chars base64) |
| `JWT_ISSUER` | ✅ | Issuer do token |
| `JWT_AUDIENCE` | ✅ | Audience do token |
| `DATABASE_ID` | ✅ | ID do banco D1 |
| `R2_PUBLIC_URL` | ❌ | URL pública do bucket assets |

## 🤝 Contribuindo

1. Fork o projeto
2. Crie branch: `git checkout -b feature/nova-funcionalidade`
3. Commit: `git commit -m 'feat: adiciona X'`
4. Push: `git push origin feature/nova-funcionalidade`
5. Abra Pull Request

## 📄 Licença

MIT — Veja [LICENSE](../LICENSE) para detalhes.