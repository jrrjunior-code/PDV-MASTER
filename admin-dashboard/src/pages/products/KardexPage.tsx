import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { format } from 'date-fns';
import {
  ArrowDownRight,
  ArrowUpRight,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  History,
  RefreshCw,
  Search,
} from 'lucide-react';
import { apiHelpers, type KardexEntry } from '../../lib/api';

const PAGE_SIZE = 30;

const TYPE_LABELS: Record<KardexEntry['type'], string> = {
  SALE: 'Venda',
  SUPPLY: 'Entrada',
  ADJUSTMENT: 'Ajuste',
  BLEED: 'Perda',
  OPENING: 'Abertura',
  CLOSING: 'Fechamento',
};

const TYPE_OPTIONS: KardexEntry['type'][] = [
  'SALE',
  'SUPPLY',
  'ADJUSTMENT',
  'BLEED',
  'OPENING',
  'CLOSING',
];

function formatNumber(value: number) {
  return value.toLocaleString('pt-BR', { maximumFractionDigits: 3 });
}

function formatDateTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return format(date, 'dd/MM/yyyy HH:mm');
}

function MovementBadge({ entry }: { entry: KardexEntry }) {
  const label = TYPE_LABELS[entry.type] ?? entry.type;

  if (entry.type === 'SALE' || entry.type === 'BLEED') {
    return (
      <span className="badge badge-danger gap-1">
        <ArrowDownRight className="w-3.5 h-3.5" />
        {label}
      </span>
    );
  }
  if (entry.type === 'ADJUSTMENT') {
    return (
      <span className="badge badge-warning gap-1">
        <History className="w-3.5 h-3.5" />
        {label}
      </span>
    );
  }
  return (
    <span className="badge badge-success gap-1">
      <ArrowUpRight className="w-3.5 h-3.5" />
      {label}
    </span>
  );
}

function signedQuantity(entry: KardexEntry) {
  if (entry.type === 'SALE' || entry.type === 'BLEED') return -Math.abs(entry.quantity);
  if (entry.type === 'ADJUSTMENT') return entry.quantity;
  return Math.abs(entry.quantity);
}

export function KardexPage() {
  const [searchParams] = useSearchParams();
  const [productId, setProductId] = useState(searchParams.get('product_id') ?? '');
  const [type, setType] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);

  const productsQuery = useQuery({
    queryKey: ['kardex-products'],
    queryFn: () => apiHelpers.listProducts({ limit: 1000, active: '1' }),
    staleTime: 60_000,
  });

  const products = [...(productsQuery.data?.data?.results ?? [])].sort((a, b) =>
    a.name.localeCompare(b.name, 'pt-BR')
  );

  const kardexQuery = useQuery({
    queryKey: ['kardex', productId, type, dateFrom, dateTo, search, page],
    queryFn: () =>
      apiHelpers.kardex({
        product_id: productId || undefined,
        type: type || undefined,
        date_from: dateFrom || undefined,
        date_to: dateTo || undefined,
        q: search.trim() || undefined,
        limit: PAGE_SIZE,
        offset: (page - 1) * PAGE_SIZE,
      }),
  });

  const data = kardexQuery.data?.data;
  const entries = data?.results ?? [];
  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const hasFilters = Boolean(productId || type || dateFrom || dateTo || search.trim());

  const resetFilters = () => {
    setProductId('');
    setType('');
    setDateFrom('');
    setDateTo('');
    setSearch('');
    setPage(1);
  };

  const changePage = (next: number) => {
    setPage(Math.min(Math.max(next, 1), totalPages));
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <BookOpen className="w-7 h-7 text-primary-600" />
            Kardex
          </h1>
          <p className="text-gray-500 mt-1">
            Livro de movimentações de estoque: entradas, saídas, ajustes e saldos
          </p>
        </div>
        <button
          type="button"
          className="btn-secondary self-start sm:self-auto"
          onClick={() => kardexQuery.refetch()}
          disabled={kardexQuery.isFetching}
        >
          <RefreshCw className={`w-4 h-4 ${kardexQuery.isFetching ? 'animate-spin' : ''}`} />
          Atualizar
        </button>
      </div>

      <div className="card">
        <div className="card-body">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4">
            <div className="lg:col-span-2">
              <label className="label" htmlFor="kardex-product">
                Produto
              </label>
              <select
                id="kardex-product"
                className="input"
                value={productId}
                onChange={(e) => {
                  setProductId(e.target.value);
                  setPage(1);
                }}
              >
                <option value="">Todos os produtos</option>
                {products.map((product) => (
                  <option key={product.id} value={product.id}>
                    {product.code} - {product.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="label" htmlFor="kardex-type">
                Tipo de movimento
              </label>
              <select
                id="kardex-type"
                className="input"
                value={type}
                onChange={(e) => {
                  setType(e.target.value);
                  setPage(1);
                }}
              >
                <option value="">Todos</option>
                {TYPE_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {TYPE_LABELS[option]}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="label" htmlFor="kardex-from">
                De
              </label>
              <input
                id="kardex-from"
                type="date"
                className="input"
                value={dateFrom}
                onChange={(e) => {
                  setDateFrom(e.target.value);
                  setPage(1);
                }}
              />
            </div>

            <div>
              <label className="label" htmlFor="kardex-to">
                Até
              </label>
              <input
                id="kardex-to"
                type="date"
                className="input"
                value={dateTo}
                onChange={(e) => {
                  setDateTo(e.target.value);
                  setPage(1);
                }}
              />
            </div>

            <div className="lg:col-span-3">
              <label className="label" htmlFor="kardex-search">
                Buscar
              </label>
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                <input
                  id="kardex-search"
                  type="text"
                  className="input pl-9"
                  placeholder="Produto, descrição ou documento de referência"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setPage(1);
                  }}
                />
              </div>
            </div>

            <div className="flex items-end lg:col-span-2">
              {hasFilters && (
                <button type="button" className="btn-ghost" onClick={resetFilters}>
                  Limpar filtros
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-header flex items-center justify-between">
          <h2 className="text-lg font-semibold text-gray-900">Movimentações</h2>
          <span className="text-sm text-gray-500">
            {total} registro(s)
            {totalPages > 1 ? ` · página ${page} de ${totalPages}` : ''}
          </span>
        </div>

        {kardexQuery.isLoading ? (
          <div className="p-10 text-center">
            <div className="animate-spin rounded-full h-8 w-8 border-4 border-primary-500 border-t-transparent mx-auto" />
          </div>
        ) : kardexQuery.isError ? (
          <div className="p-10 text-center">
            <p className="text-danger-600 font-medium">Erro ao carregar o kardex.</p>
            <p className="text-sm text-gray-500 mt-1">
              {(kardexQuery.error as Error)?.message ?? 'Tente novamente.'}
            </p>
          </div>
        ) : entries.length === 0 ? (
          <div className="p-12 text-center">
            <BookOpen className="w-12 h-12 text-gray-300 mx-auto mb-3" />
            <p className="text-gray-500">Nenhuma movimentação encontrada.</p>
            {hasFilters && (
              <button type="button" className="btn-secondary mt-4" onClick={resetFilters}>
                Limpar filtros
              </button>
            )}
          </div>
        ) : (
          <div className="table-container">
            <table className="table">
              <thead>
                <tr>
                  <th>Data/Hora</th>
                  <th>Produto</th>
                  <th>Tipo</th>
                  <th>Descrição</th>
                  <th>Documento</th>
                  <th>Operador</th>
                  <th className="text-right">Qtd.</th>
                  <th className="text-right">Saldo</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((entry) => {
                  const signed = signedQuantity(entry);
                  const isOut = entry.type === 'SALE' || entry.type === 'BLEED';
                  return (
                    <tr key={entry.id}>
                      <td className="whitespace-nowrap text-gray-600">
                        {formatDateTime(entry.date)}
                      </td>
                      <td>
                        <div className="font-medium text-gray-900">{entry.product_name}</div>
                        <div className="text-xs text-gray-500 font-mono">{entry.product_code}</div>
                      </td>
                      <td>
                        <MovementBadge entry={entry} />
                      </td>
                      <td className="max-w-[260px]">
                        <span className="line-clamp-2 text-gray-700" title={entry.description}>
                          {entry.description || '-'}
                        </span>
                      </td>
                      <td className="font-mono text-xs text-gray-500">
                        {entry.reference_doc || entry.sale_id?.slice(0, 8) || '-'}
                      </td>
                      <td className="text-gray-600">{entry.operator_name || '-'}</td>
                      <td
                        className={`text-right font-semibold whitespace-nowrap ${
                          isOut ? 'text-danger-600' : 'text-success-600'
                        }`}
                      >
                        {signed > 0 ? '+' : ''}
                        {formatNumber(signed)} {entry.product_unit}
                      </td>
                      <td className="text-right font-medium whitespace-nowrap">
                        {formatNumber(entry.balance_after)} {entry.product_unit}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {totalPages > 1 && (
          <div className="px-6 py-4 border-t border-gray-200 flex items-center justify-between gap-4">
            <span className="text-sm text-gray-500">
              Exibindo {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, total)} de {total}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                className="btn-secondary px-3 py-1.5"
                onClick={() => changePage(page - 1)}
                disabled={page <= 1}
              >
                <ChevronLeft className="w-4 h-4" />
                Anterior
              </button>
              <button
                type="button"
                className="btn-secondary px-3 py-1.5"
                onClick={() => changePage(page + 1)}
                disabled={page >= totalPages}
              >
                Próxima
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
