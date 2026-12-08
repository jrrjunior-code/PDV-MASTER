# PostgreSQL do Supabase no PDV Master

O navegador continua usando a API Express. O backend conecta ao PostgreSQL com TLS e validacao do certificado. O login, os perfis e a fila offline continuam usando os fluxos do PDV.

## Instalador Windows x64

Execute `dist/PDV-Master-Caixa-Setup.exe` para o caixa em `http://127.0.0.1:18766` ou `dist/PDV-Master-ERP-Setup.exe` para o ERP em `http://127.0.0.1:18767`. Cada instalador inclui Node.js e cria seu próprio atalho no menu Iniciar. O ERP exige uma conta de administrador ou gerente.

As duas edições reutilizam a mesma configuração de banco quando instaladas na mesma conta do Windows. Se o instalador pedir a URL em outro computador, informe a mesma URL PostgreSQL do Session pooler do Supabase. O instalador testa a conexão antes de preparar o schema.

Use a conta ja cadastrada na tabela de usuarios do PDV. O instalador guarda o catalogo do operador, o caixa consultado e as vendas pendentes em `%LOCALAPPDATA%\PDV Master Supabase\data\pdv-offline.sqlite`. Com sessao valida e caixa aberto previamente, o PDV pode ser reaberto durante uma queda. O login exige conexao e a sincronizacao confirma as vendas no Supabase com a mesma conta e o mesmo identificador de cada pedido. Divergencias de estoque, preco ou caixa continuam pendentes para tratamento.

Para gerar os dois EXEs e seus ZIPs a partir do código atual, execute `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/windows/Empacotar.ps1` na raiz do repositório.

## Configuracao manual

1. Use um projeto Supabase dedicado ao PDV. Desative **Enable Data API** na integracao **Data API** antes de criar ou importar tabelas.
2. Em **Connect**, copie **Session pooler** (porta 5432) para uma rede IPv4. A conexao direta na porta 5432 tambem funciona em redes que alcancam o endpoint direto.
3. Copie `.env.supabase.example` para `.env.supabase` na raiz e preencha a URL com a senha do banco. Codifique caracteres reservados na senha como percent-encoding. Configure os segredos JWT com pelo menos 64 caracteres cada e a chave de certificados com 64 caracteres hexadecimais. Para manter acesso a certificados ja criptografados, preserve a chave anterior e copie o armazenamento privado correspondente. Guarde o arquivo fora do Git.
4. Se o endpoint exigir uma CA adicional, coloque o certificado CA em `backend/certs` e configure `DATABASE_SSL_CA_FILE=/app/certs/supabase-ca.crt` com o nome correto. A verificacao TLS deve permanecer ativa.

## Testar a conexao antes de alterar tabelas

```powershell
docker compose -p pdv-supabase --env-file .env.supabase -f docker-compose.supabase.yml build backend
docker compose -p pdv-supabase --env-file .env.supabase -f docker-compose.supabase.yml run --rm --no-deps backend node dist/scripts/checkDatabase.js
```

A verificacao executa `SELECT 1`. Para rodar o backend diretamente no Windows, configure `DATABASE_URL` e `DATABASE_SSL=true` em `backend/.env`, junto com os segredos existentes. Use `npm run db:check --workspace backend` antes de iniciar a API.

## Escolher entre banco novo e migracao

- **Banco novo:** inicie o Compose abaixo. O backend cria o schema e aplica as migracoes. Inicialize o administrador com `npm run db:seed:prod` em um container do backend, passando `ADMIN_INITIAL_PASSWORD` por variavel de ambiente. A conta e `admin@pdvmaster.br` e o primeiro login exige troca de senha.
- **Banco existente:** sincronize as filas offline, suspenda novas vendas, gere um backup consistente do PostgreSQL local e restaure apenas os objetos do PDV no projeto dedicado. Preserve tabelas, funcoes, sequencias, restricoes e `schema_migrations`. Mantenha os schemas gerenciados pelo Supabase e a propriedade dos objetos sob a conta de destino. Use conexao direta para backup e restauracao quando disponivel. Valide a restauracao e compare os totais de usuarios, produtos, vendas, estoque e financeiro antes de ligar os caixas ao novo destino. A troca da URL nao copia dados. Mantenha o banco local como ponto de retorno ate validar o corte. Uploads e arquivos fiscais ficam fora do PostgreSQL e precisam de backup separado.

```powershell
docker compose -p pdv-supabase --env-file .env.supabase -f docker-compose.supabase.yml up -d --build --wait
```

Acesse http://localhost:18766. Este Compose inicia apenas o frontend e a API. O PostgreSQL esta no Supabase. Para compartilhar o banco entre caixas, use a mesma API central com HTTPS e configure `CORS_ORIGIN` para o endereco publicado. A porta padrao deste Compose fica restrita ao computador local.

- [Conexoes PostgreSQL e TLS](https://supabase.com/docs/guides/database/connecting-to-postgres)
- [Como desativar a Data API](https://supabase.com/docs/guides/api/securing-your-api#disable-the-data-api)
