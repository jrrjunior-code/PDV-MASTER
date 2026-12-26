# Referência da API

Este documento descreve os recursos públicos da API Express. Uma descrição
OpenAPI do conjunto principal está em [openapi.yaml](openapi.yaml).

## Base URL

- Desenvolvimento: `http://localhost:3001`
- Docker/produção: URL configurada por `CORS_ORIGIN` e proxy reverso
- Cloudflare: URL publicada pelo Worker em `workers/`

Todas as APIs são montadas em `/api` e, no Express legado, algumas também são
disponíveis pela raiz para compatibilidade.

## Autenticação

Use `Authorization: Bearer <access_token>`.

```http
POST /api/auth/login
Content-Type: application/json

{
  "email": "operador@exemplo.com",
  "password": "senha"
}
```

Respostas de autorização usam HTTP 401/403. O perfil atual pode ser consultado
em `GET /api/auth/profile` e a sessão validada em `GET /api/auth/validate`.

## Recursos

| Recurso | Caminho | Operações principais |
|---|---|---|
| Saúde | `/health`, `/api` | Estado do banco e catálogo da API |
| Autenticação | `/api/auth` | login, perfil, senha e logout |
| Produtos | `/api/products` | CRUD, estoque e importação |
| Clientes | `/api/customers` | CRUD e consulta |
| Fornecedores | `/api/suppliers` | CRUD |
| Vendas | `/api/sales` | criação, listagem, detalhes e cancelamento |
| Caixa | `/api/register` | abertura, fechamento e transações |
| Financeiro | `/api/finance` | lançamentos e resumo |
| Relatórios | `/api/reports` | vendas e Kardex |
| Configurações | `/api/settings` | leitura e atualização |
| Fiscal | `/api/fiscal` | status, emissão e impressão NFC-e |
| Administração | `/api/admin` | usuários e operações administrativas |
| IA | `/api/ai` | análise de negócios para perfil autorizado |
| Uploads | `/api/uploads` | envio de arquivos para perfis autorizados |

## Respostas

Os erros seguem JSON e podem incluir `error` e `details`:

```json
{
  "error": "Invalid credentials",
  "details": []
}
```

Verifique o status HTTP e não use o texto da mensagem como contrato estável.

## Paginação e filtros

Listagens podem aceitar `page`, `limit`, `search`, datas e filtros específicos.
O contrato de cada rota deve ser confirmado no código do módulo correspondente
até que todos os endpoints sejam detalhados no OpenAPI.

## Worker/D1

O Worker expõe uma superfície adicional orientada ao painel administrativo.
Use `VITE_API_BASE` no admin dashboard e a documentação operacional em
[workers/README.md](../workers/README.md).
