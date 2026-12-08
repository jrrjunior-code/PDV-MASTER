# Sincronização real offline/online — 08/11/2026

Teste executado no frontend de produção em navegador isolado, com API e PostgreSQL reais do `docker-compose.validation.yml`. Não foram usados nem alterados os dados da loja.

## Cenário

1. Caixa de teste aberto com R$ 100,00; produto de R$ 12,50 com estoque 10.
2. Rede bloqueada pelo DevTools. Produto adicionado e pagamento em dinheiro confirmado pela interface, com R$ 20,00 recebidos e R$ 7,50 de troco.
3. Aplicação confirmou gravação offline. IndexedDB continha uma operação PENDING, com requestId persistente. PostgreSQL ainda tinha zero vendas, estoque 10 e caixa R$ 100,00.
4. Página recarregada com a rede bloqueada. A aplicação abriu pelo service worker e preservou a operação no IndexedDB.
5. Rede restabelecida. A requisição real chegou ao backend e a venda foi gravada. O teste descartou a primeira resposta bem-sucedida no navegador, simulando perda de confirmação após o commit. A operação permaneceu pendente, com o mesmo requestId e erro registrado.
6. Reenvio automático acionado pelo evento de conexão. A API devolveu a mesma venda já existente, e a confirmação removeu a operação do IndexedDB.

## Resultado conferido diretamente no PostgreSQL

| Verificação | Resultado final |
|---|---:|
| Vendas | 1 |
| Total vendido | R$ 12,50 |
| Identificadores de requisição distintos | 1 |
| Itens da venda | 1 |
| Pagamentos | 1 |
| Movimentos de estoque | 1 |
| Movimentos de venda no caixa | 1 |
| Estoque final | 9 |
| Saldo físico final | R$ 112,50 |
| Operações pendentes no IndexedDB | 0 |

A data da última sincronização foi persistida no IndexedDB. O aviso de pendências desapareceu após a confirmação. As respostas de sucesso vieram da API real; somente a entrega da primeira resposta ao cliente foi intencionalmente interrompida.

## Problema encontrado e corrigido

A opção Dinheiro mudava para a visualização CASH, mas não existia formulário renderizado para essa visualização. Foi restaurado o painel de valor recebido, troco e confirmação, com validação de valor insuficiente e bloqueio de clique repetido enquanto a gravação está pendente. O checkout agora fecha o pagamento e limpa sua seleção após confirmar a gravação offline.

Foram adicionados três testes do painel de dinheiro. Tipos, lint, build Docker e suíte completa passaram: 90 testes backend e 111 frontend.
