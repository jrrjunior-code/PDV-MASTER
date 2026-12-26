# Segurança

## Reportando uma vulnerabilidade

Não abra uma issue pública para vulnerabilidades ou dados sensíveis. Abra um
advisory privado no GitHub em **Security > Advisories > Report a vulnerability**
e informe:

- versão/branch afetada;
- componente e cenário de reprodução;
- impacto esperado;
- evidências mínimas necessárias;
- correções ou mitigações conhecidas.

Defina uma janela de contato segura e não publique credenciais no relatório.

## Dados sensíveis

Nunca commit:

- `.env` ou arquivos com secrets reais;
- certificados PFX/A1 e senhas;
- dados de cartão, CPF/CNPJ reais ou XML fiscal;
- tokens JWT, CSC da SEFAZ, credenciais SMTP ou chaves de API;
- bancos, uploads, backups ou logs com dados de clientes.

Os arquivos de ambiente são exemplos sem valor seguro de produção. Gere
`JWT_SECRET`, `JWT_REFRESH_SECRET` e `CERTIFICATE_ENCRYPTION_KEY` em ambientes
separados. A chave de criptografia de certificados não deve ser perdida ou
substituída após emitir documentos.

## Operação

- Use HTTPS e CORS restrito em produção.
- Separe credenciais por tenant e ambiente.
- Restrinja acesso ao serviço fiscal à rede ou túnel do chamador.
- Não desative HSTS, validação de entrada ou sanitização para facilitar testes.
- Preserve auditoria de caixa, estoque e cancelamento fiscal.
- Execute atualizações por branch e revise migrações antes da produção.
