import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import JsBarcode from 'jsbarcode';
import {
  Minus,
  Plus,
  Printer,
  Search,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { apiHelpers, type Product } from '../../lib/api';

interface LabelTemplate {
  id: string;
  name: string;
  widthMm: number;
  heightMm: number;
  columns: number;
  nameFontPx: number;
  priceFontPx: number;
  barcodeHeightPx: number;
  codeFontPx: number;
}

const TEMPLATES: LabelTemplate[] = [
  {
    id: '33x21',
    name: '33 x 21 mm · 3 colunas',
    widthMm: 33,
    heightMm: 21,
    columns: 3,
    nameFontPx: 7,
    priceFontPx: 10,
    barcodeHeightPx: 30,
    codeFontPx: 6,
  },
  {
    id: '50x30',
    name: '50 x 30 mm · 2 colunas',
    widthMm: 50,
    heightMm: 30,
    columns: 2,
    nameFontPx: 9,
    priceFontPx: 12,
    barcodeHeightPx: 40,
    codeFontPx: 7,
  },
];

interface QueueItem {
  product: Product;
  qty: number;
}

function formatPrice(value: number) {
  return `R$ ${Number(value || 0).toFixed(2).replace('.', ',')}`;
}

function barcodeValue(product: Product) {
  return (product.barcode || product.code || '').trim();
}

function Barcode({ value, heightPx }: { value: string; heightPx: number }) {
  const ref = useRef<SVGSVGElement>(null);

  useEffect(() => {
    const svg = ref.current;
    if (!svg) return;
    const data = value.trim() || '000000';
    const options = {
      format: 'CODE128',
      width: 1.2,
      height: heightPx,
      displayValue: false,
      margin: 0,
      background: '#ffffff',
      lineColor: '#000000',
    };
    try {
      JsBarcode(svg, data, options);
    } catch {
      try {
        JsBarcode(svg, '000000', options);
      } catch {
        // Sem barcode renderizável para este valor.
      }
    }
  }, [value, heightPx]);

  return <svg ref={ref} style={{ width: '100%', height: '100%' }} />;
}

function LabelCard({ product, template }: { product: Product; template: LabelTemplate }) {
  const code = barcodeValue(product);
  return (
    <div
      style={{
        width: `${template.widthMm}mm`,
        height: `${template.heightMm}mm`,
        padding: '1mm 1.5mm',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'space-between',
        overflow: 'hidden',
        background: '#ffffff',
        color: '#000000',
        textAlign: 'center',
        pageBreakInside: 'avoid',
        breakInside: 'avoid',
      }}
    >
      <div
        style={{
          width: '100%',
          fontSize: `${template.nameFontPx}px`,
          fontWeight: 700,
          textTransform: 'uppercase',
          lineHeight: 1.1,
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
        }}
        title={product.name}
      >
        {product.name}
      </div>
      <div style={{ fontSize: `${template.priceFontPx}px`, fontWeight: 900, lineHeight: 1 }}>
        {formatPrice(product.price)}
      </div>
      <div
        style={{
          width: '96%',
          flex: 1,
          minHeight: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
        }}
      >
        <Barcode value={code} heightPx={template.barcodeHeightPx} />
      </div>
      <div style={{ fontSize: `${template.codeFontPx}px`, fontFamily: 'monospace', lineHeight: 1 }}>
        {code || '-'}
      </div>
    </div>
  );
}

export function LabelsPage() {
  const [search, setSearch] = useState('');
  const [qtyToAdd, setQtyToAdd] = useState(1);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [templateId, setTemplateId] = useState(TEMPLATES[0]!.id);

  const template = TEMPLATES.find((t) => t.id === templateId) ?? TEMPLATES[0]!;

  const productsQuery = useQuery({
    queryKey: ['label-products'],
    queryFn: () => apiHelpers.listProducts({ limit: 1000, active: '1' }),
    staleTime: 60_000,
  });

  const products = productsQuery.data?.data?.results ?? [];

  const matches = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return [];
    return products
      .filter((product) => {
        const haystack = `${product.name} ${product.code} ${product.barcode ?? ''}`.toLowerCase();
        return haystack.includes(term);
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))
      .slice(0, 10);
  }, [products, search]);

  const addProduct = (product: Product) => {
    const qty = Math.min(Math.max(Math.floor(qtyToAdd) || 1, 1), 999);
    setQueue((prev) => {
      const existing = prev.find((item) => item.product.id === product.id);
      if (existing) {
        return prev.map((item) =>
          item.product.id === product.id
            ? { ...item, qty: Math.min(item.qty + qty, 999) }
            : item
        );
      }
      return [...prev, { product, qty }];
    });
    setSearch('');
  };

  const updateQty = (productId: string, qty: number) => {
    const safeQty = Math.min(Math.max(Math.floor(qty) || 1, 1), 999);
    setQueue((prev) =>
      prev.map((item) => (item.product.id === productId ? { ...item, qty: safeQty } : item))
    );
  };

  const removeProduct = (productId: string) => {
    setQueue((prev) => prev.filter((item) => item.product.id !== productId));
  };

  const flatLabels = useMemo(
    () =>
      queue.flatMap((item) =>
        Array.from({ length: item.qty }, (_, index) => ({
          key: `${item.product.id}-${index}`,
          product: item.product,
        }))
      ),
    [queue]
  );

  const totalLabels = flatLabels.length;
  const rows = Math.ceil(totalLabels / template.columns);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <Tag className="w-7 h-7 text-primary-600" />
            Etiquetas
          </h1>
          <p className="text-gray-500 mt-1">
            Gerador de etiquetas de produto com preço e código de barras (Code 128)
          </p>
        </div>
        <div>
          <label className="label" htmlFor="label-template">
            Modelo da etiqueta
          </label>
          <select
            id="label-template"
            className="input"
            value={templateId}
            onChange={(e) => setTemplateId(e.target.value)}
          >
            {TEMPLATES.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* Seleção de produtos */}
        <div className="xl:col-span-5 space-y-4">
          <div className="card">
            <div className="card-header">
              <h2 className="text-lg font-semibold text-gray-900">Adicionar produtos</h2>
            </div>
            <div className="card-body space-y-4">
              <div className="flex gap-3">
                <div className="w-24 shrink-0">
                  <label className="label" htmlFor="label-qty">
                    Qtd.
                  </label>
                  <input
                    id="label-qty"
                    type="number"
                    min={1}
                    max={999}
                    className="input text-center font-semibold"
                    value={qtyToAdd}
                    onChange={(e) => setQtyToAdd(parseInt(e.target.value) || 1)}
                  />
                </div>
                <div className="flex-1 relative">
                  <label className="label" htmlFor="label-search">
                    Buscar produto (nome, código ou código de barras)
                  </label>
                  <div className="relative">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
                    <input
                      id="label-search"
                      type="text"
                      className="input pl-9"
                      placeholder="Digite para buscar..."
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      autoComplete="off"
                    />
                    {search && (
                      <button
                        type="button"
                        className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-gray-400 hover:text-gray-600"
                        onClick={() => setSearch('')}
                        aria-label="Limpar busca"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>

                  {search.trim() && (
                    <div className="absolute z-30 top-full left-0 right-0 mt-1 bg-white rounded-lg shadow-xl border border-gray-200 max-h-80 overflow-y-auto">
                      {productsQuery.isLoading ? (
                        <div className="p-4 text-center text-sm text-gray-500">Carregando produtos...</div>
                      ) : matches.length === 0 ? (
                        <div className="p-4 text-center text-sm text-gray-500">
                          Nenhum produto encontrado.
                        </div>
                      ) : (
                        matches.map((product) => (
                          <button
                            key={product.id}
                            type="button"
                            onClick={() => addProduct(product)}
                            className="w-full text-left px-4 py-3 hover:bg-primary-50 border-b border-gray-100 last:border-none flex items-center justify-between gap-3 group"
                          >
                            <div className="min-w-0">
                              <p className="font-medium text-sm text-gray-900 truncate group-hover:text-primary-700">
                                {product.name}
                              </p>
                              <p className="text-xs text-gray-500">
                                {product.code}
                                {product.barcode ? ` · ${product.barcode}` : ''} · {formatPrice(product.price)}
                              </p>
                            </div>
                            <span className="inline-flex items-center gap-1 text-xs font-semibold text-primary-600 shrink-0">
                              <Plus className="w-4 h-4" />
                              {Math.min(Math.max(Math.floor(qtyToAdd) || 1, 1), 999)}x
                            </span>
                          </button>
                        ))
                      )}
                    </div>
                  )}
                </div>
              </div>
              <p className="text-xs text-gray-500">
                Defina a quantidade, busque pelo nome/código e clique no produto para adicioná-lo à fila.
                O código de barras usa o campo <span className="font-mono">barcode</span>; se vazio, usa o{' '}
                <span className="font-mono">code</span> do produto.
              </p>
            </div>
          </div>

          <div className="card">
            <div className="card-header flex items-center justify-between">
              <h2 className="text-lg font-semibold text-gray-900 flex items-center gap-2">
                <span className="bg-gray-800 text-white text-xs px-2 py-0.5 rounded-full">
                  {queue.length}
                </span>
                Fila de impressão
              </h2>
              {queue.length > 0 && (
                <button
                  type="button"
                  className="text-xs text-danger-600 hover:text-danger-700 font-medium"
                  onClick={() => setQueue([])}
                >
                  Limpar fila
                </button>
              )}
            </div>
            <div className="card-body p-0">
              {queue.length === 0 ? (
                <div className="p-10 text-center">
                  <Printer className="w-10 h-10 text-gray-300 mx-auto mb-2" />
                  <p className="text-sm text-gray-500">Sua fila de impressão está vazia.</p>
                </div>
              ) : (
                <ul className="divide-y divide-gray-100">
                  {queue.map((item) => (
                    <li key={item.product.id} className="px-4 py-3 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-gray-900 truncate">
                          {item.product.name}
                        </p>
                        <p className="text-xs text-gray-500 font-mono truncate">
                          {barcodeValue(item.product)} · {formatPrice(item.product.price)}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <div className="flex items-center border border-gray-300 rounded-lg overflow-hidden">
                          <button
                            type="button"
                            className="px-2 py-1.5 hover:bg-gray-100 text-gray-600"
                            onClick={() => updateQty(item.product.id, item.qty - 1)}
                            aria-label="Diminuir quantidade"
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </button>
                          <input
                            type="number"
                            min={1}
                            max={999}
                            className="w-12 text-center text-sm font-semibold py-1.5 focus:outline-none"
                            value={item.qty}
                            onChange={(e) => updateQty(item.product.id, parseInt(e.target.value) || 1)}
                          />
                          <button
                            type="button"
                            className="px-2 py-1.5 hover:bg-gray-100 text-gray-600"
                            onClick={() => updateQty(item.product.id, item.qty + 1)}
                            aria-label="Aumentar quantidade"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <button
                          type="button"
                          className="p-1.5 text-gray-400 hover:text-danger-600 rounded-lg hover:bg-gray-100"
                          onClick={() => removeProduct(item.product.id)}
                          aria-label="Remover produto"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="px-4 py-4 border-t border-gray-200 bg-gray-50 flex items-center justify-between">
              <div className="text-sm text-gray-600">
                Total de etiquetas:{' '}
                <span className="font-bold text-primary-700 text-lg">{totalLabels}</span>
              </div>
              <button
                type="button"
                className="btn-primary"
                onClick={() => window.print()}
                disabled={totalLabels === 0}
              >
                <Printer className="w-4 h-4" />
                Imprimir
              </button>
            </div>
          </div>
        </div>

        {/* Pré-visualização */}
        <div className="xl:col-span-7">
          <div className="card h-full">
            <div className="card-header flex items-center justify-between">
              <div>
                <h2 className="text-lg font-semibold text-gray-900">Pré-visualização</h2>
                <p className="text-xs text-gray-500 mt-0.5">
                  {totalLabels} etiqueta(s) · {rows} linha(s) · {template.name}
                </p>
              </div>
            </div>
            <div className="card-body bg-gray-100 min-h-[320px] flex items-start justify-center overflow-auto">
              {totalLabels === 0 ? (
                <div className="py-16 text-center">
                  <Tag className="w-12 h-12 text-gray-300 mx-auto mb-3" />
                  <p className="text-gray-500">
                    Adicione produtos à fila para visualizar as etiquetas.
                  </p>
                </div>
              ) : (
                <div
                  className="bg-white shadow-lg"
                  style={{
                    display: 'grid',
                    gridTemplateColumns: `repeat(${template.columns}, ${template.widthMm}mm)`,
                    width: `${template.columns * template.widthMm}mm`,
                  }}
                >
                  {flatLabels.map(({ key, product }) => (
                    <div
                      key={key}
                      style={{
                        borderRight: '1px dashed #e5e7eb',
                        borderBottom: '1px dashed #e5e7eb',
                      }}
                    >
                      <LabelCard product={product} template={template} />
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {totalLabels > 0 &&
        createPortal(
          <div id="printable-area">
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: `repeat(${template.columns}, ${template.widthMm}mm)`,
                width: `${template.columns * template.widthMm}mm`,
                backgroundColor: '#ffffff',
              }}
            >
              {flatLabels.map(({ key, product }) => (
                <LabelCard key={key} product={product} template={template} />
              ))}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
