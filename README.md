# PDV Master

Sistema de ponto de venda e ERP com React 19, Vite, Express, TypeScript e PostgreSQL. A fila de operações offline usa IndexedDB; a sincronização passa pela API.

## Desenvolvimento

Use Node.js 22 e PostgreSQL. Configure os arquivos de ambiente a partir dos exemplos, mantendo suas credenciais privadas.

```powershell
npm ci
npm run dev:backend
# Em outro terminal:
npm run dev:frontend
```

Frontend: http://localhost:3000. API: http://localhost:3001.

## Validação

```powershell
npm run lint:all
npm run test:all
npm run type-check --workspace frontend
npm run build:backend
npm run build:frontend
```

Os testes de integração precisam de PostgreSQL de desenvolvimento com permissão para criar bancos descartáveis.

## Estrutura

- frontend/: interface, PWA, relatórios e fila offline.
- backend/: API, regras de negócio, migrações e testes.
- scripts/: ferramentas operacionais e validação.
- docker-compose.prod.yml: implantação com PostgreSQL, API e Nginx.
- docker-compose.validation.yml: ambiente descartável para testes.

## Guias

- [Produção na Cloudflare (stack canônica)](PRODUCAO-CLOUDFLARE.md)
- [Arquitetura do sistema](docs/ARCHITECTURE.md)
- [Referência da API](docs/API.md)
- [Estratégia e execução de testes](docs/TESTING.md)
- [Contribuição](CONTRIBUTING.md)
- [Segurança](SECURITY.md)
- [Guia de empresas (tenants), usuários e bancos separados](GUIA-EMPRESAS.md)
- [Instalação, produção e backup do legado Docker](PRODUCAO.md)
- [Fila offline e IndexedDB](FILA-OFFLINE.md)
- [Validação do Kardex](VALIDACAO-KARDEX.md)
- [Validação dos relatórios](VALIDACAO-RELATORIOS.md)
- [Validação da sincronização](VALIDACAO-SINCRONIZACAO.md)

Arquivos .env, certificados, uploads e backups são dados locais: preserve-os. node_modules, dist, dev-dist e logs são gerados e não devem ser versionados.
