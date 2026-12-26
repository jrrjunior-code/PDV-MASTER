# Testes

## Backend

Os testes usam Vitest. Testes de integração precisam de PostgreSQL com permissão
para criar bancos descartáveis.

```powershell
cd backend
npm ci
npm test -- --run
npm run lint
npm run build
```

O ambiente descartável pode ser iniciado com:

```powershell
docker compose -f docker-compose.validation.yml up --build
```

## Frontend

```powershell
cd frontend
npm ci
npm run test:run
npm run lint
npm run type-check
npm run build
```

## Worker

```powershell
cd workers
npm ci
npm test
npm run lint
npm run typecheck
npm run build
```

## Fluxos críticos

Antes de publicar mudanças, valide:

- login, troca de senha e perfil;
- abertura, operação e fechamento de caixa;
- venda, cancelamento e baixa de estoque;
- reconciliação da fila offline após perda de resposta;
- sincronização com o mesmo identificador de operação;
- Kardex e relatórios;
- emissão/cancelamento fiscal em homologação;
- migrações em banco novo e banco com dados.

Evidências aprovadas de sincronização, Kardex e relatórios estão nos arquivos
`VALIDACAO-SINCRONIZACAO.md`, `VALIDACAO-KARDEX.md` e
`VALIDACAO-RELATORIOS.md`.
