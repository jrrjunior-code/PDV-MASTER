# PDV Master Frontend

Interface web/PWA do PDV Master. Desenvolvida com React 19, TypeScript, Vite e
IndexedDB para operação offline.

## Desenvolvimento

```powershell
npm ci
cp .env.production.example .env.local
npm run dev
```

O ambiente local normalmente usa `http://localhost:3000`.

## Variáveis

| Variável | Uso |
|---|---|
| `VITE_API_BASE` | URL da API. Em desenvolvimento pode ser relativa, por exemplo `/api`. |
| `VITE_SUPABASE_URL` | URL do Supabase quando o fluxo Supabase estiver ativo. |
| `VITE_SUPABASE_ANON_KEY` | Chave pública/anônima do Supabase; nunca use chave de serviço no frontend. |
| `VITE_GEMINI_API_KEY` | Integração opcional da IA no navegador. Evite secrets privados neste formato. |

Mantenha o arquivo `.env.local` fora do Git.

## Validação

```powershell
npm run test:run
npm run lint
npm run type-check
npm run build
```

## Operação offline

A fila usa IndexedDB e não descarta operações pendentes após falhas. Antes de
limpar dados do navegador, confira vendas pendentes na interface e consulte
[Fila offline e IndexedDB](../FILA-OFFLINE.md).
