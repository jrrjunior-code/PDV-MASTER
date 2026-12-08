# PDV Master Backend

## Arquitetura PostgreSQL Completa

Um backend robusto para o sistema PDV Master implementado com PostgreSQL, Express.js e TypeScript.

## 🚀 Funcionalidades Implementadas

### ✅ **Banco de Dados PostgreSQL Completo**

**📊 Schema Empresarial Completo:**
- **15 Tabelas** com relacionamentos complexos
- **Enums avançados** para tipos de dados específicos
- **Triggers automáticos** para manutenção de estoque
- **Índices otimizados** para consultas rápidas
- **Constraints rigorosas** de integridade

**🔗 Sistema de Relacionamentos:**
```
Users ⟷ Cash Registers ⟷ Transactions
Products ⟷ Sale Items ⟷ Sales
Sales ⟷ Customers (opcional)
Products ⟷ Kardex (movimentos de estoque)
Users ⟷ Audit Logs
```

### ✅ **API REST Profissional**

**🛡️ Segurança Corporativa:**
- **JWT Authentication** com refresh tokens
- **BCrypt hashing** para senhas
- **Rate limiting** (100 requests/15min)
- **CORS configurado** para frontend
- **Helmet security headers**
- **Middleware de auditoria** automático

**📡 Endpoints Estruturados:**
```
POST   /api/auth/login           - Login
GET    /api/auth/profile         - Perfil do usuário
POST   /api/auth/change-password - Mudar senha
GET    /api/products            - Listar produtos
POST   /api/products            - Criar produto
GET    /api/sales              - Histórico de vendas
```

### ✅ **Sincronização Offline/Online**

A rota `POST /api/sync` foi **removida** (aceitava qualquer UUID de dispositivo
sem validar token — relatório de auditoria, item 19). O frontend mantém uma fila
offline própria (`frontend/services/syncService.ts`) e reenvia cada operação
diretamente aos endpoints REST com JWT. A tabela `sync_queue` permanece no
schema para leitura/status.

## 🏛️ **Arquitetura do Database**

### **Tabelas Principais:**

#### `users` - Usuários do Sistema
```sql
- UUID primary key
- Nome, email, senha hash
- Role: ADMIN/CASHIER
- Created/updated timestamps
- Soft delete (is_active)
```

#### `products` - Catalogo de Produtos
```sql
- UUID primary key
- Código único, nome, preços
- Estoque atual e mínimo
- NCM/CEST, origem, grupo tributário
- Imagem, descrição, unidade
- Full-text search com pg_trgm
```

#### `sales` & `sale_items` - Vendas
```sql
sales:
- UUID, total, subtotal, desconto
- Pagamento method, cliente opcional
- Operador responsável
- Timestamp e flags de cancelamento

sale_items:
- Quantidade, preço unitário
- Desconto por item
- FK com products (restrição)
```

#### `cash_registers` - Controle de Caixa
```sql
- Status: OPEN/CLOSED/COUNTING
- Saldos: abertura, corrente, calculado
- Operador responsável
- Contagem manual vs sistema
- Diferença automática
```

#### `sync_queue` - Fila de Sincronização
```sql
- Device ID para multi-dispositivo
- Tipo: CREATE/UPDATE/DELETE
- Dados JSONB completos
- Retry count e último erro
- Timestamps de processameto
```

## 📈 **Recursos Avançados**

### **🔍 Pesquisa Otimizada**
- **Full-text search** em produtos com GIN indexes
- **Trigram similarity** para correção de digitação
- **Indexação avançada** em campos críticos

### **🔐 Segurança Corporativa**
- **Auditoria completa** de todas as ações
- **Logs estruturados** com IP e user-agent
- **Password complexity** enforcement
- **Session management** com JWT expiration

### **⚡ Performance Empresarial**
- **Connection pooling** com pg.Pool
- **Queries parametrizadas** contra SQL injection
- **Transaction support** para consistência
- **Lazy loading** de recursos relacionados

## 🛠️ **Setup & Development**

### **Pré-requisitos:**
1. **PostgreSQL 15+** instalado
2. **Node.js 18+** instalado
3. **NPM ou Yarn** para dependencies

### **1. Configuração do Database:**

```bash
# Criar database
createdb pdv_master

# Executar schema completo
psql -d pdv_master -f schema.sql

# Usuário admin: criado no primeiro boot por `npm run seed`
# com a senha de ADMIN_INITIAL_PASSWORD (sem env, senha aleatória
# é impressa no console) e must_change_password = true.
```

### **1b. Migrations versionadas (relatório item 13):**

```bash
# Aplica os arquivos de database/migrations em ordem (idempotente)
npm run db:migrate

# Cada arquivo NNNN_descricao.sql roda numa transação e fica registrado em
# schema_migrations com checksum: SQL inválido = rollback; alterar um arquivo
# já aplicado (drift) = erro de checksum e o boot para.
# Instalação nova: schema.sql entra pelo initdb e 0001_baseline marca a v1.
```

### **1c. Backup (relatório item 14):**

```bash
# pg_dump em formato custom (-Fc) em backend/backups/ com retenção (BACKUP_KEEP, padrão 7)
npm run db:backup

# pg_dump fora do PATH (ex.: dentro do container Postgres)
PG_DUMP_CMD="docker exec pdv-master-postgres pg_dump" npm run db:backup

# Variáveis: BACKUP_DIR (padrão backend/backups), BACKUP_KEEP (padrão 7)
# Agende no cron do servidor, ex.: 0 3 * * * cd /app/backend && npm run db:backup
```

### **2. Instalação Backend:**

```bash
cd backend
npm install
# ou
yarn install
```

### **3. Configurar Environment:**
```bash
cp .env.example .env

# Gere os segredos do seu ambiente e cole no .env:
#   DATABASE_PASSWORD: node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"
#   JWT_SECRET / JWT_REFRESH_SECRET: node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
#   CERTIFICATE_ENCRYPTION_KEY: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
#   ADMIN_INITIAL_PASSWORD: senha do admin criado no primeiro `npm run seed`
#   (obrigatória em produção; sem ela o seed gera e imprime uma aleatória)
# DATABASE_HOST=localhost continua; a senha do papel pdv_master_user no Postgres
# precisa ser a mesma de DATABASE_PASSWORD.
```

### **3b. Arquitetura fiscal — ACBr Monitor e certificado (relatório itens 11, 12):**

```text
Estação do lojista (Windows)          Container/backend
┌──────────────────────────┐          ┌─────────────────────────────┐
│ ACBr Monitor :3434       │ ◄─ TCP ──│ ACBR_HOST / ACBR_PORT       │
│ (assinatura + emissão)   │          │   default: localhost:3434   │
│ nfce_certificate.pfx     │          │   compose: host.docker      │
└──────────────────────────┘          │   .internal:3434            │
                                      │ CERTIFICATE_PATH (volume)   │
                                      └─────────────────────────────┘
```

- **ACBr fica na estação**, nunca no container: o backend só abre um socket TCP
  (`acbrService`) e envia comandos. Prioridade do endpoint: linha `acbr` em
  `settings` (tela de Configurações) → `ACBR_HOST`/`ACBR_PORT` → `localhost:3434`.
- **Certificado**: o `.pfx` é gerenciado pelo ACBr na estação; para emissão
  direta pelo backend monte `./backend/certs:/app/certs:ro` no compose e aponte
  `CERTIFICATE_PATH`. A imagem **nunca** copia `certs/` (o `.gitignore` mantém
  `*.pfx` fora do Git) e `CERTIFICATE_ENCRYPTION_KEY` (64 hex) é obrigatória em
  produção — sem ela o boot falha de propósito.

### **4. Desenvolvimento:**
```bash
# Desenvolvimento com hot-reload
npm run dev

# Build para produção
npm run build

# Executar build
npm start
```

## 🔌 **Integração com Frontend**

### **API Endpoints:**

**Authentication:**
```javascript
POST /api/auth/login
Headers: Content-Type: application/json
Body: { "email": "admin@pdvmaster.br", "password": "<ADMIN_INITIAL_PASSWORD>" }

Response: {
  "user": { "id": "uuid", "name": "Admin", "role": "ADMIN", "mustChangePassword": true },
  "token": "jwt-token-here"
}
```

**Proxy Configuration (vite.config.ts):**
```typescript
export default defineConfig({
  server: {
    proxy: {
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true
      }
    }
  }
});
```

## 📊 **Arquiteturas Suportadas**

### **Monolithic Architecture (Atual)**
```
[Frontend React] ←API→ [Express.js] ←DB→ [PostgreSQL]
                      ↓
              [File System: uploads/]
```

### **Roadmap: Microservices Ready**
```
[API Gateway] → Bus Empresarial → [Auth Service]
                   ↓                        ↓
           [Product Service] ←DB→   [PostgreSQL]
                   ↓                        ↓
           [Sale Service]     ←Sync→  [Redis Cache]
```

## 🎯 **Próximos Passos**

### ****Para Completação Completa:**
1. ✅ Schema PostgreSQL (Implementado)
2. ✅ API Base (Implementado)
3. ✅ Sistema de Autenticação (Implementado)
4. 🔄 **Business Logic Completa** (Próxima Fase)
5. 🔄 **File Upload Service**
6. 🔄 **Email Notifications**
7. 🔄 **Relatórios PDF/Excel**

### **Infraestrutura:**
- **Docker Compose** para desenvolvimento
- **Migration Scripts** para produção
- **Backup/Restore** automatizado
- **Monitoring & Alerting**

## 🚀 **Testes Rápidos**

### **Health Check:**
```bash
curl http://localhost:3001/health
# Expected: {"status":"healthy","timestamp":"...","version":"1.0.0"}
```

### **Login Test:**
```bash
# a senha é a de ADMIN_INITIAL_PASSWORD (definida no .env no primeiro boot)
curl -X POST http://localhost:3001/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@pdvmaster.br","password":"SUA_SENHA_INICIAL"}'
```

### **Database Health:**
```bash
# Verificar tabelas
psql -d pdv_master -c "SELECT table_name FROM information_schema.tables WHERE table_schema='public';"
```

## 🔧 **Troubleshooting**

### **Common Issues:**

**PostgreSQL Connection Failed:**
```bash
# Verificar se PostgreSQL está rodando
pg_isready -h localhost -p 5432

# Logs detalhados
tail -f ~/.pglog/postgresql.log
```

**Build Errors:**
```bash
# Limpar cache
npm run clean
npm install
npm run build
```

**TypeScript Errors:**
```bash
npx tsc --noEmit src/**/*.ts
```

---

**🎊 Posteriormente pode ser implementado a lógica completa das APIs seguindo o mesmo padrão implementado!**

Cada rota pode ser desenvolvida com:
- ✅ Validação robusta
- ✅ Logging automático
- ✅ Transaction safety
- ✅ Error handling completo
- ✅ Performance otimizada
