# Verificação do Kardex — 08/11/2026

Área verificada: **Estoque → Kardex (Livro)**. O componente existente era uma aba do estoque. A verificação foi feita no navegador com frontend de produção, API e PostgreSQL reais, usando apenas dados fictícios no ambiente descartável.

## Problemas corrigidos

- SUPPLY aparecia como saída; agora é exibido como entrada positiva.
- Venda mostrava quantidade positiva; agora aparece com sinal negativo.
- Documento de referência não era selecionado pela API nem mapeado corretamente.
- Operador e descrição foram incluídos para permitir conferir a origem do movimento.
- Saldo final zero é preservado na normalização.
- A consulta antiga cortava silenciosamente em 200 registros. A interface agora usa paginação explícita, com total, página anterior e próxima. O formato antigo sem paginação continua disponível por compatibilidade.
- Adicionados filtros por produto e período, atualização manual, estado vazio e aviso de falha.
- Falha no Kardex não limpa mais a lista de produtos nem é apresentada como histórico vazio.
- Novos estornos registram o vínculo da venda no movimento. Para registros antigos, a referência pode ser recuperada da descrição padronizada do cancelamento.

## Conferência de movimentos reais

Produto criado com estoque inicial 10:

| Movimento | Quantidade exibida | Saldo final |
|---|---:|---:|
| Entrada por nota NF-TESTE-001 | +5 | 15 |
| Venda | −2 | 13 |
| Estorno da venda | +2 | 15 |
| Saída SAIDA-001 | −3 | 12 |
| Ajuste CONTAGEM-001 | −12 | 0 |

As referências da venda e do estorno correspondem à mesma venda. Todas as linhas exibiram o operador. Consulta direta ao PostgreSQL confirmou cinco movimentos, variação líquida −10 e estoque atual zero.

Foram adicionados 205 movimentos históricos de outro produto para testar o antigo limite: o navegador exibiu **210 registros em três páginas de 100, 100 e 10**. O banco confirmou 210 IDs distintos. Produto/período selecionados voltaram aos cinco registros de teste.

Também passaram: período sem movimentos, período invertido, atualização e recuperação após resposta 503 simulada. O erro apareceu na tela e desapareceu após a resposta válida; o console ficou sem erros ao final.

## Validação automatizada

- Integração de Kardex + vendas: 9 testes aprovados.
- Painel e serviço de armazenamento: 25 testes aprovados.
- Suíte completa: **94 backend + 118 frontend = 212 testes aprovados**.
- Tipos, lint e construção das duas imagens Docker passaram.

As movimentações fictícias foram removidas com o encerramento do ambiente descartável. Nenhum estoque comercial foi alterado.
