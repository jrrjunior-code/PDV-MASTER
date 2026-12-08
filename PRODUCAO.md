# Operação e validação do PDV Master

## Estado verificado em 08/11/2026

- Tipos e build do backend, tipos do frontend e lint dos dois workspaces passaram.
- 94 testes backend e 118 testes frontend passaram após a verificação do Kardex (ver VALIDACAO-KARDEX.md, VALIDACAO-SINCRONIZACAO.md e FILA-OFFLINE.md).
- Tela de login verificada no navegador local, sem erros no console após corrigir a duplicação do registro PWA.
- Imagens Node 22/Nginx construídas e iniciadas com PostgreSQL isolado.
- Smoke real via Nginx: login, troca inicial obrigatória, revogação, cadastro com apóstrofo, abertura, reenvio concorrente da mesma venda, estoque, cancelamento, fechamento, certificado inacessível e rejeição de identidade inventada no WebSocket.
- Auditoria dos lockfiles com `npm audit --omit=dev --package-lock-only --workspaces=false`: zero vulnerabilidades de produção nos dois módulos no momento da consulta. Dependências de desenvolvimento ainda têm avisos de auditoria; não usar `audit fix --force` para rebaixar ferramentas sem validar compatibilidade.
- Backup PostgreSQL em formato custom gerado e restaurado em outro banco descartável; venda, pagamento e duas migrações recuperados.
- Migração `0002_production_integrity` aplicada ao banco local. Nenhum dado comercial foi removido.

Essas evidências cobrem os cenários executados. Não equivalem a garantia de ausência de defeitos nem a homologação fiscal.

## Desenvolvimento

Use Node 22 e `npm ci` na raiz. Em terminais separados:

```powershell
npm run dev:backend
npm run dev:frontend
```

Frontend em http://localhost:3000 e API em http://localhost:3001. O backend aplica migrações antes de aceitar conexões e falha na inicialização se o banco não estiver disponível.

```powershell
npm run lint:all
npm run test:all
npm run build:backend
npm run type-check --workspace frontend
npm run build:frontend
```

Os testes de integração criam e removem bancos próprios com prefixo `pdv_`. Use credenciais de desenvolvimento com permissão para criar bancos; não aponte os testes para uma infraestrutura de produção.

## Instalação em produção

1. Preencha um `.env` privado com DATABASE_PASSWORD, JWT_SECRET e JWT_REFRESH_SECRET independentes de pelo menos 64 caracteres, CORS_ORIGIN e CERTIFICATE_ENCRYPTION_KEY (32 bytes representados por 64 caracteres hexadecimais). Preserve a chave de criptografia em um gerenciador de segredos: perdê-la impede recuperar certificados criptografados.
2. Configure domínio, HTTPS e renovação de certificado em um proxy externo. O compose entrega HTTP na porta 80; não publicar diretamente sem terminar TLS. Backend e PostgreSQL ficam na rede interna.
3. Construa e inicie a infraestrutura:

```powershell
docker compose -f docker-compose.prod.yml build
docker compose -f docker-compose.prod.yml up -d --wait
docker compose -f docker-compose.prod.yml run --rm -e ADMIN_INITIAL_PASSWORD backend npm run db:seed:prod
```

O último comando usa ADMIN_INITIAL_PASSWORD definido no ambiente do terminal. Não inclua a senha na linha de comando. O seed de produção cria apenas o administrador inicial, sem produtos de demonstração. Entre como `admin@pdvmaster.br`, troque a senha e autentique novamente.

Em atualizações, encerre e confira os caixas abertos, interrompa novas vendas e faça backup antes de trocar a imagem. Recebimentos PIX antigos podem ter sido incluídos no saldo físico pela versão anterior; reconcilie esse histórico antes de iniciar a operação nova. As migrações são versionadas e executadas na inicialização; não edite migrações já aplicadas. Valide a migração sobre uma cópia restaurada antes de atualizar dados reais. Uma reversão da imagem não reverte automaticamente o schema.

## Reproduzir o smoke isolado

```powershell
docker build -t pdv-master-backend:validated -f backend/Dockerfile backend
docker build -t pdv-master-frontend:validated -f frontend/Dockerfile frontend
docker compose -p pdv-validation -f docker-compose.validation.yml up -d --wait
docker compose -p pdv-validation -f docker-compose.validation.yml exec -T backend npm run db:seed:prod
node scripts/smoke-production.mjs
docker compose -p pdv-validation -f docker-compose.validation.yml down
```

Este ambiente usa credenciais fictícias, banco em tmpfs e apenas a porta local 18080. Para repetir desde o início, execute `down` e `up`: a troca de senha faz parte do teste e o banco descartável é reinicializado.

## Configurações externas e limites conhecidos

- **Fiscal:** configurar ACBr Monitor na estação, certificado no próprio ACBr, CSC, séries, município IBGE, cidade, UF, CEP e NCM dos produtos. O upload pela aplicação valida o PFX e o guarda criptografado; não instala automaticamente esse certificado em um ACBr remoto. Em produção, a instalação do certificado na estação continua necessária.
- **Tributação:** o gerador atual atende somente o caminho simplificado de Simples Nacional; regimes que exigem regras específicas são bloqueados. Validar impostos, descontos, pagamentos mistos, numeração e impressão no ambiente de homologação com responsável fiscal antes do uso comercial. Não há homologação real SEFAZ neste trabalho.
- **Resposta fiscal incerta:** uma emissão sem confirmação fica OFFLINE e não é reenviada automaticamente. Consultar a nota no ACBr/SEFAZ e reconciliar o registro com suporte técnico. O cancelamento de venda com documento autorizado é bloqueado: cancelar o documento fiscal antes do estorno comercial.
- **Certificados antigos:** arquivos legados PFX/P12 na pasta uploads deixaram de ser servidos. Se já foram publicados em ambiente real, revisar exposição e substituição com o responsável. As senhas antigas em Base64 não são convertidas silenciosamente; reenviar o certificado pela rota segura.
- **ACBr remoto:** o destino configurado deve constar em ACBR_HOST ou ACBR_ALLOWED_HOSTS no servidor; restringir a porta ao backend por firewall. Não expor o Monitor diretamente à internet.
- **IA opcional:** definir GROQ_API_KEY somente no backend. A interface usa `/api/ai/generate` autenticado e limitado; nenhuma chave privada deve ser configurada em variável VITE_. Sem chave, as demais funções continuam disponíveis.
- **Offline:** a fila e os metadados de sincronização ficam no IndexedDB, com migração automática da fila antiga (ver FILA-OFFLINE.md). As operações ficam vinculadas ao operador e nunca são removidas após três falhas. Use a sincronização manual para tentar novamente após resolver a causa. Filas antigas sem identificação do operador precisam de revisão; o sistema não as reenvia com uma identidade presumida. Não limpar os dados do navegador com vendas pendentes.
- **Idempotência:** clientes da API devem enviar requestId UUID estável no POST de venda. A aplicação já faz isso. Repetir a mesma chave com conteúdo diferente retorna conflito.
- **Caixa:** somente dinheiro altera o saldo físico; PIX/cartão ficam registrados nos pagamentos da venda. Cancelamento de venda em caixa já fechado exige ajuste administrativo, preservando o fechamento.
- **Backup e disponibilidade:** agendar cópia externa criptografada de PostgreSQL, uploads, XMLs do ACBr e material privado/chaves; definir retenção, RPO/RTO, alertas e testar restauração. A restauração do banco descartável passou; ainda é necessário ensaiar a recuperação completa dos arquivos, chaves e infraestrutura reais e executar teste de carga.

Este documento descreve o estado corrigido e as condições de operação. As evidências dos fluxos estão nos documentos de validação listados no README.
