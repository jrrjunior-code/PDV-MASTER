# Guia passo a passo — Empresas (Lojas/Tenants), usuários e bancos de dados

Atualizado em 20/12/2026, conforme o código em produção (`workers/` + `admin-dashboard/`).

## 0. Como o sistema está organizado hoje (leia primeiro)

| Conceito | Estado atual |
|---|---|
| Empresa/loja | Registro na tabela `tenants` (slug único, CNPJ único) |
| Isolamento de dados | **Lógico, por `tenant_id`**: toda tabela operacional filtra por empresa |
| Banco físico | **Um único D1** `pdv-master-prod` — os bindings `DB` e `MASTER_DB` apontam para o mesmo banco |
| Tabelas "mestre" | `tenants`, `global_users`, `tenant_user_assignments`, `subscriptions`, `tenant_settings`, `master_audit_logs` (cuida das empresas) |
| Tabelas da operação | `users`, `products`, `sales`, `cash_registers`, `kardex`, … (filtradas por `tenant_id`) |
| Empresa atual em prod | `loja-principal` ("PDV Master Supermercados", ACTIVE, ENTERPRISE) |

Ou seja: **criar uma empresa não cria um banco novo** — cria o cadastro, o
admin da loja e as configurações dentro do mesmo D1, já isolados por
`tenant_id`. A seção 9 mostra como provisionar um D1 físico separado por
empresa quando isso for necessário.

URLs: painel https://pdv-master-admin.pages.dev · API
`https://pdv-master-worker.pdv-master.workers.dev/api`

---

## 1. Pré-requisito: entrar como super-admin

1. Abra o painel e faça login com `superadmin@pdvmaster.com`.
2. Na primeira vez, troque a senha (a conta foi rotacionada em 20/12/2026 e
   está com troca obrigatória).
3. Só essa conta (papel `SUPER_ADMIN` global) enxerga o menu **Lojas
   (Tenants)** e pode criar/ativar/desativar empresas.

## 2. Criar uma empresa (pela interface)

1. No menu lateral, clique em **Lojas (Tenants)**.
2. Clique em **Nova Loja**.
3. Preencha **Dados da empresa** (obrigatórios marcados com `*`):
   - **Slug**: identificador único em minúsculas, ex.: `mercado-bom-preco`
     (vira o nome do banco futuro `pdv-tenant-mercado-bom-preco`);
   - **CNPJ** (só números no banco), **Razão social**, **Nome fantasia**;
   - **Regime tributário**: `1` Simples Nacional · `2` Simples Nacional
     (excesso) · `3` Regime Normal · `4` MEI;
   - **Endereço, Cidade, UF** (obrigatórios); IE, IM, CEP, telefone e e-mail
     são opcionais.
4. Em **Plano e limites**: escolha o plano (`TRIAL`, `STANDARD`, `PRO`,
   `ENTERPRISE`), dias de trial (padrão 14), máx. usuários (10), máx.
   produtos (5000) e máx. caixas (5); ambiente fiscal (`2` = homologação —
   use até concluir a homologação do passo fiscal) e chave PIX (opcional).
5. Em **Usuário administrador**: nome, e-mail e senha (mín. 6 caracteres)
   do admin da loja. Esse e-mail **não pode existir** em nenhuma empresa.
6. Clique em salvar.

Erros comuns: slug ou CNPJ repetido → `409`; e-mail do admin já cadastrado
→ `409` (nada é criado — a operação é atômica).

### O que o sistema cria automaticamente

- Registro em `tenants` com status **`PENDING_SETUP`**, plano/trial e
  `d1_database_name = pdv-tenant-<slug>` (apenas registrado — o D1 físico
  **não** é provisionado, ver seção 9);
- Usuário admin da loja na tabela `users`, com `tenant_id` da nova empresa,
  papel `ADMIN` e **troca de senha obrigatória** no primeiro login;
- Você (super-admin) como `OWNER` da loja (`tenant_user_assignments`);
  a primeira loja criada vira seu tenant padrão;
- Configurações padrão da empresa/fiscal/pagamento/sistema
  (`tenant_settings`);
- Assinatura `TRIALING` e registro em `master_audit_logs`.

## 3. Ativar a empresa

1. Na lista de Lojas, localize a empresa (status `PENDING_SETUP`).
2. Clique no botão de **ativar** (a mesma ação do "Desativar" quando ativa).
   Por baixo, é `PATCH /api/tenants/:id` com `{ "status": "ACTIVE" }`.
3. Sem ativar, usuários da loja são bloqueados (`INACTIVE`/`SUSPENDED`
   negam acesso; ative antes de entregar o acesso ao cliente).

## 4. Primeiro acesso do admin da loja

1. Entregue ao cliente o endereço do painel, o e-mail e a senha que você
   cadastrou no passo 2.
2. Ele entra com esse usuário: o sistema resolve a empresa pelo
   `tenant_id` do usuário (sem precisar escolher nada) e **obriga a troca
   de senha** antes de qualquer outra tela.
3. Pronto: ele já vê Dashboard, Produtos, Caixa, Vendas, Financeiro,
   Relatórios e Configurações **somente da empresa dele**.

## 5. Criar os demais usuários da loja

Como **admin da própria loja** (não precisa de super-admin):

1. Menu **Usuários** → criar com nome, e-mail, senha temporária e papel:
   - `ADMIN` — tudo, inclusive usuários e configurações;
   - `MANAGER` — opera produtos/clientes/caixa/financeiro/relatórios;
   - `CASHIER` — só POS (vender, abrir/fechar o próprio caixa, consultar
     produtos/clientes).
2. O novo usuário entra e troca a senha no primeiro acesso
   (`must_change_password=1`).

Como **super-admin**: em Lojas → abrir a empresa → aba **Usuários** →
atribuir um **usuário global** existente a ela com papel de loja
(`OWNER`, `ADMIN`, `MANAGER`, `CASHIER`, `VIEWER`) e marcar padrão, se for
o caso. Remover um usuário da loja é a ação inversa na mesma aba.

## 6. Usar o sistema no dia a dia (por empresa)

- Produtos, estoque/Kardex, clientes, fornecedores, caixa, vendas,
  financeiro e relatórios são **sempre da empresa do usuário logado** —
  não há chave manual para o usuário comum.
- Configurações da empresa (dados cadastrais, fiscal, PIX, logo) ficam em
  **Configurações** e valem só para aquela empresa; o drawer da loja
  (super-admin, aba Detalhes) tem os mesmos campos para correção central.
- **POS offline**: a fila de vendas pendentes é por operador+empresa no
  navegador; sem internet a venda entra na fila e sincroniza ao voltar
  (ver `PRODUCAO-CLOUDFLARE.md`). Não limpe os dados do navegador com
  venda pendente.
- **Fiscal por empresa**: CSC, séries e ambiente ficam nos dados da loja;
  a emissão depende do ACBr da estação daquela loja (ver pendências em
  `PRODUCAO-CLOUDFLARE.md`).

## 7. Super-admin operando em outra empresa

Hoje a interface **não tem seletor de empresa**: o super-admin enxerga os
dados da **empresa padrão dele** (a primeira criada/atribuída). Para
gerenciar todas, use o menu **Lojas (Tenants)** (detalhes, usuários,
configurações, assinaturas, auditoria de cada loja).

Via API, o super-admin troca de empresa com o header `X-Tenant-ID`:

```bash
curl https://pdv-master-worker.pdv-master.workers.dev/api/products \
  -H "Authorization: Bearer <token-do-superadmin>" \
  -H "X-Tenant-ID: store-..."   # id da empresa, listado em GET /api/tenants
```

## 8. Desativar, reativar e excluir

- **Desativar** (Lojas → Desativar, ou `DELETE /api/tenants/:id`): marca
  `status = INACTIVE` — o acesso dos usuários da loja é bloqueado na hora,
  **sem apagar dado nenhum**.
- **Reativar**: botão ativar na lista (`PATCH status = ACTIVE`).
- Não há exclusão física pela interface; desativar é o caminho suportado.

## 9. Bancos de dados separados por empresa

### 9.1 Onde estamos

- `wrangler.jsonc` liga `DB` e `MASTER_DB` ao **mesmo** D1
  (`bcfc97c6-…`, `pdv-master-prod`); o middleware injeta o `tenantDb` como
  o mesmo banco. O isolamento é 100% lógico (`tenant_id` + uniques por
  tenant desde a migration `0006`).
- Campos `d1_database_id/name/migrations_dir` já existem em `tenants` para
  registrar um banco dedicado quando ele existir.

### 9.2 Limitação técnica (decida antes de provisionar)

Um Worker do Cloudflare tem bindings **estáticos**: não dá para trocar o
D1 em runtime por empresa com um único Worker simples. As saídas reais:

1. **Manter compartilhado (recomendado agora)** — funciona, isola por
   `tenant_id`, backup único cobre todas. Troque só se um cliente exigir
   banco próprio por contrato/compliance ou se o volume justificar.
2. **Um Worker por empresa** — deploy do mesmo código com binding para o
   D1 da empresa. Operação: N deploys para manter.
3. **Acesso via API REST do D1** com token por empresa — exige refatorar a
   camada de dados (hoje tudo via binding). Esforço maior.

### 9.3 Provisionar um D1 dedicado (passo a passo manual)

1. Criar o banco:
   `wrangler d1 create pdv-tenant-<slug>` (anote o `database_id` retornado).
2. Criar o schema **a partir do schema real de prod** (a cadeia de
   migrations `0001`→`0006` não reaplica do zero num banco vazio — falha
   na `0005`):
   - exporte os `sql` de `sqlite_master` de `pdv-master-prod`
     (tabelas → índices → triggers → views, sem tabelas `_cf_%`/`sqlite_%`
     nem a virtual FTS `products_fts*`);
   - aplique com `wrangler d1 execute pdv-tenant-<slug> --remote --file=schema.sql`.
3. Registrar no cadastro: `UPDATE tenants SET d1_database_id='<id real>',
   d1_database_name='pdv-tenant-<slug>' WHERE slug='<slug>'`.
4. Migrar os dados da empresa (só se ela já operar no compartilhado):
   gerar backup (seção 10), filtrar as linhas do `tenant_id` e importar no
   D1 novo com o script de restore em ordem de FK.
5. Apontar a aplicação para o banco novo conforme a opção escolhida em
   9.2 (deploy dedicado ou camada REST) e **testar login/venda em
   homologação antes** de trocar o acesso do cliente.
6. Manter o backup do banco dedicado na rotina da seção 10.

## 10. Backup por empresa

- O backup semanal (cron seg. 03:00 UTC → R2 `pdv-master-backups`) e o
  manual exportam **todas** as empresas juntas no mesmo JSON.
- Restauração completa: `scripts/restore-d1-backup.mjs` (ordem por FK).
- Restauração **seletiva de uma empresa**: filtre as linhas de cada tabela
  por `tenant_id` (e as tabelas mestre pelo `id` da empresa) antes de gerar
  o SQL — o script atual restaura tudo; não restaure o backup completo
  sobre um banco que já tenha outras empresas sem esse filtro.

## 11. Checklist rápido — nova empresa em ~2 minutos

- [ ] Super-admin logado → **Lojas** → **Nova Loja** (slug, CNPJ, regime,
      endereço/cidade/UF, plano/limites, PIX opcional)
- [ ] Admin da loja criado (nome/e-mail/senha) → salvar entra `PENDING_SETUP`
- [ ] **Ativar** a empresa na lista
- [ ] Entregar URL + e-mail/senha ao cliente → ele troca a senha no 1º login
- [ ] Cliente cria os operadores em **Usuários** (ADMIN/MANAGER/CASHIER)
- [ ] Conferir em **Configurações**: dados da empresa, fiscal (homologação)
      e chave PIX; cadastrar produtos e abrir o caixa no POS

## 12. Problemas comuns

| Sintoma | Causa provável | Correção |
|---|---|---|
| `409` ao criar | slug/CNPJ ou e-mail do admin já existe | ajustar o campo duplicado |
| Admin criado, login negado | empresa não ativada (`INACTIVE`) | Lojas → ativar |
| "Usuário não vinculado a nenhum tenant" | usuário sem `tenant_id`/atribuição | recriar pela ótica certa (seção 5) |
| Super-admin vendo dados de outra loja | tenant padrão da atribuição | gerenciar em Lojas; via API usar `X-Tenant-ID` |
| Produto de outra loja aparecendo | não deveria ocorrer (filtro por `tenant_id` + unique `(tenant_id, code)`) | conferir o token/tenant da sessão |
