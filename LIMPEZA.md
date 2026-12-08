# Limpeza do projeto

## Concluído

- Removidas dependências diretas sem uso e 249 pacotes instalados relacionados.
- Atualizados os três lockfiles para instalação reproduzível.
- Simplificados scripts; comandos Docker centralizados na raiz com Docker Compose v2.
- Docker de desenvolvimento atualizado para Node 22 e npm ci.
- Entrada da API alinhada ao Express; removido o adaptador Firebase da entrada.
- Removidas regras de cache de serviços desativados e referências a assets inexistentes.
- Atualizados README e exemplo de ambiente do frontend.
- Adicionadas exclusões para artefatos PWA, cobertura e cache TypeScript.

## Exclusão concluída

Após confirmação explícita do usuário, foram removidos os itens abaixo: 72 arquivos, totalizando 313.079 bytes. As exclusões foram limitadas ao diretório do projeto.

- `backend/src/dataconnect-generated`
- `backend/src/dataconnect-admin-generated`
- `frontend/src/dataconnect-generated`
- `supabase`
- `supabase-rls-policies.sql`
- `deploy-supabase.ps1`
- `fix-pages.js`
- `sync-project.ps1`
- `backend/.eslintrc.json`
- `frontend/.eslintrc.json`
- `frontend/services/supabaseClient.ts`
- `frontend/auditService.ts`
- `AUDITORIA-PRODUCAO-2026-11-08.md`
- `RELATORIO-PRODUCAO.md`
- Logs `validation-*.log` e artefatos `dependency-*` da raiz.

Credenciais, certificados, uploads, bancos, backups, testes e estado do Git serão preservados.

## Validação após exclusão

- 94 testes backend e 118 testes frontend aprovados.
- Lint e verificação de tipos dos dois módulos aprovados.
- Builds de produção do backend e frontend aprovados.
