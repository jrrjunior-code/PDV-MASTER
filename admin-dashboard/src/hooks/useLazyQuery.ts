import { useQuery, useQueryClient, UseQueryOptions } from '@tanstack/react-query';

/**
 * Hook para queries preguiçosas (lazy) - só executa quando `trigger()` é chamado.
 * Útil para tabelas que não devem carregar dados no mount.
 */
export function useLazyQuery<TData, TError = Error>(
  queryKey: readonly unknown[],
  queryFn: () => Promise<TData>,
  options?: Omit<UseQueryOptions<TData, TError>, 'queryKey' | 'queryFn' | 'enabled'>
) {
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey,
    queryFn,
    enabled: false, // NÃO executa automaticamente
    ...options,
  });

  const trigger = async (opts?: { throwOnError?: boolean }) => {
    return queryClient.fetchQuery({
      queryKey,
      queryFn,
      ...(opts?.throwOnError ? {} : { throwOnError: false }),
    });
  };

  const reset = () => {
    queryClient.removeQueries({ queryKey, exact: true });
  };

  return {
    ...query,
    trigger,
    reset,
    // Helpers de estado
    isIdle: query.isPending && query.dataUpdatedAt === 0,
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