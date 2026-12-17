import { useRef, useState } from 'react';
import { X, Upload, Download, FileSpreadsheet, AlertCircle, CheckCircle } from 'lucide-react';
import { apiHelpers } from '../../lib/api';
import { useToast } from '../../components/Toast';

const PRODUCT_HEADERS = [
  { label: 'CODIGO_BARRAS', key: 'code' },
  { label: 'NOME_PRODUTO', key: 'name' },
  { label: 'PRECO_VENDA', key: 'price' },
  { label: 'PRECO_CUSTO', key: 'cost' },
  { label: 'ESTOQUE_ATUAL', key: 'stock' },
  { label: 'ESTOQUE_MINIMO', key: 'minStock' },
  { label: 'UNIDADE', key: 'unit' },
  { label: 'NCM', key: 'ncm' },
  { label: 'CEST', key: 'cest' },
  { label: 'ORIGEM', key: 'origin' },
  { label: 'GRUPO_TRIB', key: 'taxGroup' },
] as const;

type ProductKey = (typeof PRODUCT_HEADERS)[number]['key'];

const HEADER_ALIASES: Record<string, ProductKey> = {
  CODIGO_BARRAS: 'code',
  CODIGO: 'code',
  CODE: 'code',
  CODBARRAS: 'code',
  CODIGO_PRODUTO: 'code',
  NOME_PRODUTO: 'name',
  NOME: 'name',
  NAME: 'name',
  DESCRICAO_PRODUTO: 'name',
  PRECO_VENDA: 'price',
  PRECO: 'price',
  PRICE: 'price',
  VALOR_VENDA: 'price',
  PRECO_CUSTO: 'cost',
  CUSTO: 'cost',
  COST: 'cost',
  VALOR_CUSTO: 'cost',
  ESTOQUE_ATUAL: 'stock',
  ESTOQUE: 'stock',
  STOCK: 'stock',
  QUANTIDADE: 'stock',
  ESTOQUE_MINIMO: 'minStock',
  ESTOQUE_MIN: 'minStock',
  MIN_STOCK: 'minStock',
  UNIDADE: 'unit',
  UN: 'unit',
  UNIT: 'unit',
  NCM: 'ncm',
  CEST: 'cest',
  ORIGEM: 'origin',
  ORIGEM_PROD: 'origin',
  GRUPO_TRIB: 'taxGroup',
  GRUPO_TRIBUTARIO: 'taxGroup',
  TAX_GROUP: 'taxGroup',
};

interface ImportProduct {
  code: string;
  name: string;
  price?: number;
  cost?: number;
  stock?: number;
  minStock?: number;
  unit?: string;
  ncm?: string;
  cest?: string;
  origin?: string;
  taxGroup?: string;
}

function normalizeHeader(value: string) {
  return value
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, '_');
}

function detectDelimiter(firstLine: string) {
  const counts: Array<[string, number]> = [
    [';', (firstLine.match(/;/g) || []).length],
    [',', (firstLine.match(/,/g) || []).length],
    ['\t', (firstLine.match(/\t/g) || []).length],
  ];
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 0 ? counts[0][0] : ';';
}

function splitCsv(text: string, delimiter: string): string[][] {
  const rows: string[][] = [[]];
  let field = '';
  let quoted = false;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      if (quoted && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (quoted || field === '') {
        quoted = !quoted;
      } else {
        throw new Error('Aspas inválidas no CSV.');
      }
    } else if (!quoted && char === delimiter) {
      rows[rows.length - 1].push(field);
      field = '';
    } else if (!quoted && (char === '\n' || char === '\r')) {
      if (char === '\r' && text[i + 1] === '\n') i++;
      rows[rows.length - 1].push(field);
      field = '';
      rows.push([]);
    } else {
      field += char;
    }
  }
  if (quoted) throw new Error('Há um campo com aspas abertas no CSV.');
  rows[rows.length - 1].push(field);
  return rows;
}

function parseCsvText(input: string): ImportProduct[] {
  const text = input.replace(/^\uFEFF/, '');
  const normalized = text.replace(/\r\n?/g, '\n');
  const firstLine = normalized.split('\n').find((line) => line.trim()) || '';
  if (!firstLine) throw new Error('O arquivo está vazio.');
  const delimiter = detectDelimiter(firstLine);

  const rows = splitCsv(normalized, delimiter).filter((row) => row.some((value) => value.trim()));
  if (rows.length < 2) throw new Error('O arquivo precisa conter o cabeçalho e ao menos um produto.');

  const columns = rows[0].map((value) => normalizeHeader(value));
  if (new Set(columns).size !== columns.length) {
    throw new Error('O cabeçalho contém colunas duplicadas.');
  }
  if (!columns.includes('CODIGO_BARRAS') && !columns.includes('CODIGO')) {
    throw new Error('O cabeçalho precisa conter a coluna CODIGO_BARRAS.');
  }
  if (!columns.includes('NOME_PRODUTO') && !columns.includes('NOME')) {
    throw new Error('O cabeçalho precisa conter a coluna NOME_PRODUTO.');
  }

  const products: ImportProduct[] = [];
  for (let index = 1; index < rows.length; index++) {
    const values = rows[index];
    const line = index + 1;
    if (values.length !== columns.length) {
      throw new Error(`Quantidade de campos inválida no registro ${line}.`);
    }
    const product: Record<string, string | number> = {};
    for (let c = 0; c < columns.length; c++) {
      const key = HEADER_ALIASES[columns[c]];
      if (!key) continue;
      const value = values[c]?.trim();
      if (!value) continue;
      if (key === 'price' || key === 'cost' || key === 'stock' || key === 'minStock') {
        if (!/^\d+(?:[.,]\d+)?$/.test(value) || !Number.isFinite(Number(value.replace(',', '.')))) {
          throw new Error(`Valor inválido em ${columns[c]}, registro ${line}.`);
        }
        product[key] = Number(value.replace(',', '.'));
      } else {
        product[key] = value;
      }
    }
    if (!product.code || !product.name) {
      throw new Error(`Informe código e nome no registro ${line}.`);
    }
    products.push(product as unknown as ImportProduct);
  }

  if (products.length === 0) throw new Error('Nenhum produto encontrado no arquivo.');
  if (products.length > 1000) throw new Error('Limite de 1000 produtos por importação excedido.');
  return products;
}

const TEMPLATE_EXAMPLE =
  'CODIGO_BARRAS;NOME_PRODUTO;PRECO_VENDA;PRECO_CUSTO;ESTOQUE_ATUAL;ESTOQUE_MINIMO;UNIDADE;NCM;CEST;ORIGEM;GRUPO_TRIB\n' +
  '7890000000001;PRODUTO EXEMPLO;10,00;5,00;100;10;UN;0000.00.00;00.000.00;0;A';

export function ProductImportModal({
  onClose,
  onImported,
}: {
  onClose: () => void;
  onImported: (count: number) => void;
}) {
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState('');
  const [products, setProducts] = useState<ImportProduct[]>([]);
  const [error, setError] = useState('');
  const [importing, setImporting] = useState(false);

  const handleFile = async (file: File | undefined | null) => {
    if (!file) return;
    setError('');
    setProducts([]);
    setFileName(file.name);
    try {
      const text = await file.text();
      const parsed = parseCsvText(text);
      setProducts(parsed);
    } catch (err: any) {
      setError(err?.message || 'Não foi possível ler o arquivo.');
      setFileName(file.name);
    }
  };

  const downloadTemplate = () => {
    const blob = new Blob(['\uFEFF' + TEMPLATE_EXAMPLE], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'modelo_importacao_produtos.csv';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleImport = async () => {
    if (products.length === 0) return;
    setImporting(true);
    setError('');
    try {
      const response = await apiHelpers.importProducts(products);
      const imported = response.data.imported;
      toast({
        title: 'Importação concluída',
        message: `${imported} produto(s) importado(s) com sucesso.`,
        type: 'success',
      });
      onImported(imported);
      onClose();
    } catch (err: any) {
      const message = err?.response?.data?.error || 'Falha ao importar os produtos.';
      setError(message);
      toast({ title: 'Erro na importação', message, type: 'error' });
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-4xl max-h-[90vh] overflow-y-auto">
        <div className="p-6 border-b border-gray-200 flex items-center justify-between sticky top-0 bg-white z-10">
          <div>
            <h2 className="text-xl font-semibold text-gray-900 flex items-center gap-2">
              <FileSpreadsheet className="w-5 h-5 text-primary-600" /> Importar Produtos (CSV)
            </h2>
            <p className="text-sm text-gray-500 mt-1">
              Produtos existentes são atualizados pelo código; divergências de estoque geram ajuste no Kardex.
            </p>
          </div>
          <button onClick={onClose} className="p-2 rounded hover:bg-gray-100" disabled={importing}>
            <X className="w-5 h-5 text-gray-500" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          <div className="bg-gray-50 border border-gray-200 rounded-lg p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <p className="text-sm text-gray-600">
                Use um arquivo CSV com separador <strong>;</strong> (ou vírgula) contendo o cabeçalho:
              </p>
              <button type="button" onClick={downloadTemplate} className="btn-secondary self-start">
                <Download className="w-4 h-4" /> Baixar modelo
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {PRODUCT_HEADERS.map((header) => (
                <span key={header.label} className="font-mono text-xs bg-white border border-gray-200 rounded px-2 py-1">
                  {header.label}
                </span>
              ))}
            </div>
            <p className="text-xs text-gray-500">
              Campos obrigatórios: CODIGO_BARRAS e NOME_PRODUTO. Valores numéricos podem usar vírgula ou ponto.
              NCM (8 dígitos), CEST (7 dígitos), ORIGEM (0/1/2) e GRUPO_TRIB (A/B/C) são opcionais.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row gap-3 sm:items-center">
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,text/csv,text/plain"
              className="hidden"
              onChange={(e) => {
                handleFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="btn-primary self-start"
              disabled={importing}
            >
              <Upload className="w-4 h-4" /> Selecionar arquivo CSV
            </button>
            {fileName && (
              <span className="text-sm text-gray-600">
                {fileName}
                {products.length > 0 && (
                  <span className="ml-2 text-success-700 font-medium">
                    <CheckCircle className="w-4 h-4 inline -mt-0.5 mr-1" />
                    {products.length} produto(s) lido(s)
                  </span>
                )}
              </span>
            )}
          </div>

          {error && (
            <div className="flex items-start gap-2 bg-danger-50 border border-danger-200 text-danger-700 rounded-lg p-3 text-sm">
              <AlertCircle className="w-5 h-5 flex-shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {products.length > 0 && (
            <div>
              <h3 className="font-semibold text-gray-900 mb-2">
                Prévia ({products.length > 20 ? `primeiros 20 de ${products.length}` : `${products.length} itens`})
              </h3>
              <div className="table-container border border-gray-200 rounded-lg">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Código</th>
                      <th>Nome</th>
                      <th className="text-right">Preço</th>
                      <th className="text-right">Custo</th>
                      <th className="text-right">Estoque</th>
                      <th>Un.</th>
                      <th>NCM</th>
                    </tr>
                  </thead>
                  <tbody>
                    {products.slice(0, 20).map((p, index) => (
                      <tr key={`${p.code}-${index}`}>
                        <td className="font-mono text-xs">{p.code}</td>
                        <td>{p.name}</td>
                        <td className="text-right">{p.price !== undefined ? p.price.toFixed(2) : '-'}</td>
                        <td className="text-right">{p.cost !== undefined ? p.cost.toFixed(2) : '-'}</td>
                        <td className="text-right">{p.stock !== undefined ? p.stock : '-'}</td>
                        <td>{p.unit || '-'}</td>
                        <td className="font-mono text-xs">{p.ncm || '-'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="flex justify-end gap-3 pt-4 border-t">
            <button type="button" onClick={onClose} className="btn-secondary" disabled={importing}>
              Cancelar
            </button>
            <button
              type="button"
              onClick={handleImport}
              className="btn-primary"
              disabled={importing || products.length === 0}
            >
              {importing ? 'Importando...' : `Importar ${products.length || ''} produto(s)`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
