# PDV Master Admin Dashboard

Painel administrativo React para o sistema PDV Master, consumindo a API do Cloudflare Worker.

## 🚀 Quick Start

```bash
cd admin-dashboard
npm install
cp .env.example .env.local
# Configure VITE_API_BASE no .env.local
npm run dev
```

## 📦 Stack

- **React 18** + TypeScript
- **Vite** para build/dev
- **TanStack Query** para data fetching
- **React Router** para navegação
- **Tailwind CSS** para styling
- **Axios** para HTTP
- **Zustand** para state global (toasts)
- **date-fns** para formatação de datas
- **Lucide React** para ícones

## 🏗️ Estrutura

```
src/
├── components/          # Componentes reutilizáveis
│   ├── Layout.tsx       # Layout principal com sidebar
│   └── Toast.tsx        # Sistema de notificações
├── contexts/            # React Contexts
│   └── AuthContext.tsx  # Autenticação JWT + RBAC
├── lib/
│   └── api.ts           # Cliente Axios + helpers tipados
├── pages/               # Páginas da aplicação
│   ├── LoginPage.tsx
│   ├── DashboardPage.tsx
│   ├── ProductsPage.tsx
│   ├── SalesPage.tsx
│   ├── CustomersPage.tsx
│   ├── CashRegisterPage.tsx
│   ├── FinancialPage.tsx
│   ├── ReportsPage.tsx
│   ├── SettingsPage.tsx
│   └── UsersPage.tsx
└── App.tsx              # Rotas principais
```

## 🔐 Autenticação

- JWT Access Token (15 min) + Refresh Token (7 dias)
- Token versioning para invalidação global (logout/troca senha)
- RBAC: ADMIN > MANAGER > CASHIER
- 27 permissões granulares

## 📱 Páginas Implementadas

| Página | Funcionalidades |
|--------|----------------|
| **Dashboard** | KPIs, vendas recentes, alertas de estoque baixo, ações rápidas |
| **Produtos** | CRUD completo, busca FTS5, movimentação de estoque (venda/suprimento/ajuste/sangria), estoque baixo |
| **Vendas** | Listagem com filtros, criação com itens + pagamentos split |
| **Clientes** | CRUD, busca, limite de crédito, dívida atual |
| **Caixa** | Abertura/fechamento, movimentações (venda/suprimento/sangria/ajuste), resumo por tipo, validação de integridade |
| **Financeiro** | Lançamentos receita/despesa, categorias, status, vencimentos, resumo |
| **Relatórios** | Vendas (KPIs, formas de pagamento, operadores), Estoque (valor, giro), Financeiro (DRE, fluxo de caixa) |
| **Configurações** | Empresa, Fiscal (NFC-e), Pagamento (PIX), Sistema - persistência no D1 |
| **Usuários** | CRUD (apenas ADMIN), roles, status, troca de senha forçada |

## 🌐 Variáveis de Ambiente

```env
VITE_API_BASE=http://localhost:8787/api  # ou URL de produção
```

## 🧪 Testes

```bash
npm run lint      # Oxlint
npm run format    # Oxfmt
npm run typecheck # TypeScript
```

## 📦 Build

```bash
npm run build
# Output em dist/
```

## 🔗 Integração com Worker

O dashboard consome a API do Worker em `PDV-MASTER/workers/`:

- `GET/POST /products` - Produtos + estoque
- `GET/POST /sales` - Vendas
- `GET/POST /customers` - Clientes
- `GET/POST /cash-register/*` - Caixa
- `GET/POST /financial` - Financeiro
- `GET /reports/*` - Relatórios
- `GET/PATCH /settings/*` - Configurações
- `GET/POST/PATCH /users` - Usuários (ADMIN)
- `POST /auth/*` - Login, refresh, me

## 🎨 Design System

- **Cores**: Primary (azul), Success (verde), Warning (âmbar), Danger (vermelho)
- **Componentes**: btn, input, label, card, badge, table
- **Utilitários**: scrollbar-thin, text-balance
- **Responsivo**: Mobile-first, sidebar colapsável

## 📝 Licença

MIT