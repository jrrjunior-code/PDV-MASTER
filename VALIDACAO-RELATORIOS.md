# Validação dos relatórios — 08/11/2026

Testado com dados fictícios em PostgreSQL isolado, API real e frontend de produção servido pelo Nginx. Os dados da loja não foram usados nem alterados.

| Relatório | Resultado conferido na interface | Linhas CSV | Linhas preparadas para impressão |
|---|---|---:|---:|
| Vendas por período | 55 vendas, total R$ 550,00, ticket R$ 10,00 | 55 | 55 |
| Posição de estoque | 4 produtos, custo R$ 5.282,50, venda R$ 7.579,55 | 4 | 4 |
| Fechamentos de caixa | 1 fechamento no período, previsto/contado R$ 650,00, diferença zero | 1 | 1 |
| Extrato financeiro | 56 lançamentos, receitas R$ 550,00, despesas R$ 250,00, saldo R$ 300,00 | 56 | 56 |

Também foram verificados: exclusão de vendas canceladas e fora do período; inclusão de movimentos às 23:30 do último dia; resultado vazio; período invertido; bloqueio da exportação sem resultado; nomes de arquivos CSV; conteúdo preparado para impressão; ausência de erros no console do navegador. A impressão foi interceptada no teste, sem envio à impressora física.

## Correções

- Conteúdo da aba usava `printable-area`, identificador oculto pelo CSS e duplicado com o contêiner global de impressão. Agora o relatório permanece visível e só sua cópia vai para a área de impressão.
- Datas agora representam início e fim do dia local, evitando excluir o último dia por conversão UTC.
- Vendas e financeiro usam endpoints de relatório que retornam todo o período, sem o limite de 50 registros das listagens paginadas.
- Normalizados pagamento, operador e contagem de itens das vendas.
- Fechamentos filtrados pela data de fechamento, com valores normalizados e CSV disponível.
- Erros de geração aparecem na tela; respostas atrasadas não sobrescrevem uma seleção mais recente.
- Corrigido o retorno da criação de lançamento financeiro para que um lançamento salvo possa ser confirmado na resposta da API.
- Removido o indicador fixo de crescimento “+100%”, que não era calculado.

## Testes automatizados

- 5 novos testes de integração dos relatórios contra PostgreSQL passaram.
- 30 testes focados da tela/serviço passaram.
- Suíte completa: **90 testes backend + 87 frontend = 177 aprovados**.
- Build das duas imagens, verificação de tipos e lint passaram.

Arquivos principais: `frontend/pages/Reports.tsx`, `frontend/services/storageService.ts`, `backend/src/routes/reports.ts`, `backend/src/routes/finance.ts`.

Fixture reproduzível: `scripts/reports-fixture.sql`, restrita por verificação de nome ao banco descartável `pdv_validation`. A preparação desse ambiente segue `docker-compose.validation.yml` e `PRODUCAO.md`.
