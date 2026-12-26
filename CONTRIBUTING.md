# Contribuindo

## Ambiente

Use Node.js 22 e PostgreSQL para o fluxo legado Express/PostgreSQL. Use Node.js
22 e o Wrangler para o fluxo Cloudflare Worker/D1.

```powershell
npm ci
npm run dev:backend
npm run dev:frontend
```

Em outro terminal, execute o segundo comando. Configure os arquivos de ambiente
a partir dos exemplos e nunca commit secrets, certificados ou arquivos de
upload.

## Fluxo

1. Crie uma branch a partir de `main`.
2. Faça mudanças pequenas e específicas.
3. Adicione ou atualize testes para comportamento novo ou corrigido.
4. Execute lint, testes e build relevantes.
5. Abra um pull request com motivação, mudanças e evidências de validação.

Commits devem usar o padrão convencional, por exemplo:

- `feat: adiciona consulta de estoque`
- `fix: evita duplicação na fila offline`
- `docs: documenta implantação no Cloudflare`
- `test: cobre cancelamento de venda`

## Validação mínima

```powershell
npm run lint:all
npm run test:all
npm run build:backend
npm run build:frontend
```

Para mudanças no Worker:

```powershell
cd workers
npm ci
npm run lint
npm run typecheck
npm test
npm run build
```

## Regras

- Preserve regras de tenant, caixa, estoque e identidade fiscal.
- Não remova operações da fila offline após falhas ou perda de confirmação.
- Não registre PFX, senha fiscal, JWT ou chave de criptografia em logs.
- Atualize a documentação quando uma rota, variável de ambiente ou procedimento
  operacional mudar.
