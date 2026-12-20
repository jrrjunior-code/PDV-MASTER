import { useState } from 'react';
import { useQuery, useQueryClient, UseQueryOptions } from '@tanstack/react-query';

/**
 * Hook para queries preguiçosas (lazy) - só executa quando `trigger()` é chamado.
 * Útil para tabelas que não devem carregar dados no mount.
 *
 * Após o primeiro trigger, a query passa a refazer automaticamente quando a
 * queryKey muda (ex.: busca/paginação) — sem isso, digitar na busca voltava
 * ao estado idle e exigia um novo clique em "Carregar".
 *
 * `isPending` exposto aqui significa "buscando agora" (pending + fetching):
 * com `enabled: false`, o `isPending` puro do React Query fica true para
 * sempre, o que deixava os botões "Carregar" presos em disabled/"Carregando...".
 */
export function useLazyQuery<TData, TError = Error>(
  queryKey: readonly unknown[],
  queryFn: () => Promise<TData>,
  options?: Omit<UseQueryOptions<TData, TError>, 'queryKey' | 'queryFn' | 'enabled'>
) {
  const queryClient = useQueryClient();
  const [hasTriggered, setHasTriggered] = useState(false);

  const query = useQuery({
    ...options,
    queryKey,
    queryFn,
    enabled: hasTriggered,
  });

  const trigger = async (opts?: { throwOnError?: boolean }) => {
    setHasTriggered(true);
    return queryClient.fetchQuery({
      queryKey,
      queryFn,
      ...(opts?.throwOnError ? {} : { throwOnError: false }),
    });
  };

  const reset = () => {
    setHasTriggered(false);
    queryClient.removeQueries({ queryKey, exact: true });
  };

  return {
    ...query,
    isPending: query.isPending && query.isFetching,
    trigger,
    reset,
    // Helpers de estado
    isIdle: query.isPending && query.dataUpdatedAt === 0 && !query.isFetching,
    hasData: !!query.data,
  };
}

/**
 * Hook para mutations que invalidam queries lazy relacionadas.
 */
export function useLazyInvalidate(queryKey: readonly unknown[]) {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey, exact: true });
}
