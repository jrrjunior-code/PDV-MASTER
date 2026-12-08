# Fila offline em IndexedDB

A fila de operações e a data da última sincronização são armazenadas no banco `pdv_master_outbox`, separado do cache de consultas. `localStorage` continua sendo usado para a sessão e outras configurações existentes, mas não recebe novas gravações da fila.

## Migração automática

Na inicialização, o aplicativo importa `pdv_master_sync_queue` e `pdv_master_sync_status`. A transação preserva IDs, operador, payload, tentativas e erros; somente após sua confirmação a cópia antiga é removida. Registros que já existem no IndexedDB não são sobrescritos.

Marcadores de importação impedem que uma operação já entregue seja reimportada se o fechamento da página ou uma falha interromper a limpeza do localStorage. Dados antigos inválidos permanecem na origem e geram um aviso. Operações sem operador identificado são preservadas para recuperação, sem atribuição automática ao usuário atual. Vendas antigas sem requestId recebem um identificador persistente antes do primeiro reenvio.

Feche abas que ainda estejam executando a versão antiga durante a atualização; elas podem continuar escrevendo no armazenamento anterior.

## Gravação e sincronização

- A chamada de enfileiramento só confirma a gravação após `transaction.oncomplete`, com durabilidade estrita nas transações de escrita. Falha de gravação mantém a venda no carrinho.
- Cada operação é gravada individualmente, evitando que uma aba sobrescreva a fila de outra.
- A sequência persistida desempata operações criadas no mesmo milissegundo.
- Uma reserva transacional de até dois minutos impede duas abas de enviar a mesma operação ao mesmo tempo e permite recuperar uma aba interrompida.
- O envio tem limite de 30 segundos. A venda mantém o mesmo requestId, compatível com a idempotência do backend.
- A operação só é removida após confirmação da API e confirmação local. Reenvio interrompido por perda de conexão não cria outra operação na fila.
- Após três falhas, a operação fica preservada como FAILED. O botão de sincronização manual permite nova tentativa pelo operador de origem.
- Limpeza por idade não apaga vendas pendentes. Limpeza total é recusada enquanto houver operações não confirmadas.

Sair da conta não apaga a fila. O operador de origem precisa se autenticar novamente para enviar suas operações. IndexedDB não substitui backup: limpar os dados do navegador ou remover o perfil pode apagar vendas ainda não sincronizadas.

## Validação

- 25 testes específicos cobrem persistência, migração, falha transacional, recarga, concorrência entre abas, ordem, identidade, tentativas e confirmação assíncrona de gravação.
- Suíte completa: 90 testes backend e 108 frontend aprovados durante a implementação.
- Navegador real, em contexto isolado: três operações antigas migradas; nova operação confirmada no IndexedDB; falha de quota rejeitada sem alteração da fila; quatro operações recuperadas após recarregar; três operações do operador enviadas uma única vez por duas instâncias concorrentes, preservando os requestIds. A operação sem operador permaneceu retida.
- Nesse ensaio do navegador, as respostas da API foram simuladas para não criar vendas nos dados da loja.

Arquivos: `frontend/services/offlineQueueStore.ts`, `frontend/services/syncService.ts`, `frontend/services/apiService.ts` e respectivos testes.

O teste posterior com venda pela interface, rede bloqueada, API real, PostgreSQL e perda de resposta após commit está documentado em VALIDACAO-SINCRONIZACAO.md.
