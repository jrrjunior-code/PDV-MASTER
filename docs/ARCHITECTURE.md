# Arquitetura

O PDV Master possui interfaces web, APIs, persistência local, sincronização
offline e integração fiscal. A stack Cloudflare/D1 é a implantação canônica
descrita em [Produção na Cloudflare](../PRODUCAO-CLOUDFLARE.md); o
backend Express/PostgreSQL permanece disponível para Docker e ambientes próprios.

## Componentes

```text
Navegador/PWA/Android
        |
        | HTTPS + JWT
        v
frontend (React 19/Vite)          admin-dashboard (React/Vite)
        |
        | REST /api
        v
Worker Hono/D1  ---------------->  R2, KV, filas, Durable Objects
        |                                  |
        | opcional                          |
        v                                  v
Backend Express/PostgreSQL <------> Serviço fiscal .NET/Zeus
        |
        v
PostgreSQL/Supabase
```

- **frontend**: operação de PDV, estoque, vendas, caixa, sincronização e PWA.
- **admin-dashboard**: painel administrativo específico para a API Worker.
- **backend**: API Express/PostgreSQL, regras, migrações e testes.
- **workers**: API Hono/D1 serverless, tenant, autenticação e integrações.
- **fiscal-service**: emissão e consulta de NFC-e usando certificado da loja.
- **android**: wrapper do frontend em WebView para uso em dispositivos Android.

## Fluxo de venda

1. O operador abre caixa e autentica.
2. O frontend valida estoque, preço e formas de pagamento.
3. Em rede disponível, a venda é enviada à API com `requestId`.
4. O backend grava venda e baixa estoque de forma íntegra.
5. O documento fiscal é emitido separadamente e seu estado fica registrado.
6. Sem rede ou resposta confirmada, a operação permanece em IndexedDB.
7. A sincronização reenvia o mesmo identificador sem criar venda duplicada.

As regras da fila estão em [Fila offline e IndexedDB](../FILA-OFFLINE.md).

## Persistência

| Ambiente | Banco | Uso |
|---|---|---|
| Cloudflare | D1/SQLite | API Worker serverless |
| Express/Docker | PostgreSQL | API principal em ambiente próprio |
| Supabase | PostgreSQL | Migração e implantação gerenciada |
| Navegador | IndexedDB | Fila offline e cache operacional |

Os schemas ficam em `backend/database`, `workers/migrations` e
`workers/migrations/master`/`tenant`.

## Segurança

- JWT para autenticação e RBAC por função/permissão.
- Tenant enviado por autenticação e cabeçalho `X-Tenant-ID` quando aplicável.
- O cadastro fiscal é protegido por criptografia no ambiente backend.
- Segredos ficam em variáveis de ambiente ou bindings do provedor.
- O serviço fiscal deve ser privado ao chamador autorizado.

Consulte [SECURITY.md](../SECURITY.md) antes de reportar vulnerabilidades.
