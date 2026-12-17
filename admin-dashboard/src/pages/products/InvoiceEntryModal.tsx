import { useRef, useState } from 'react';
import { X, Upload, FileText, AlertCircle, CheckCircle, Truck } from 'lucide-react';
import { apiHelpers } from '../../lib/api';
import { useToast } from '../../components/Toast';

interface ParsedNfeProduct {
  code: string;
  name: string;
  ncm?: string;
  unit?: string;
  quantity: number;
  cost: number;
  suggestedPrice: number;
}

interface ParsedNfe {
  accessKey: string;
  number: string;
  series: string;
  date: string;
  supplier: {
    name: string;
    document: string;
    email?: string;
    phone?: string;
    address?: string;
  };
  products: ParsedNfeProduct[];
  totalValue: number;
}

const NFCE_NS = 'http://www.portalfiscal.inf.br/nfe';

function parseNfeXml(xmlString: string): ParsedNfe {
  const parser = new DOMParser();
  const xmlDoc = parser.parseFromString(xmlString, 'text/xml');

  const parserError = xmlDoc.getElementsByTagName('parsererror')[0];
  if (parserError) {
    throw new Error('Erro ao processar XML. Verifique se o arquivo é uma NF-e válida.');
  }

  const getTagValue = (parent: Element | Document | null, tagName: string): string => {
    if (!parent) return '';
    let el = parent.getElementsByTagNameNS(NFCE_NS, tagName)[0];
    if (!el) el = parent.getElementsByTagName(tagName)[0];
    return el ? (el.textContent || '').trim() : '';
  };

  const getElement = (parent: Element | Document, tagName: string): Element | null => {
    let el = parent.getElementsByTagNameNS(NFCE_NS, tagName)[0];
    if (!el) el = parent.getElementsByTagName(tagName)[0];
    return el || null;
  };

  const infNFe = getElement(xmlDoc, 'infNFe');
  if (!infNFe) {
    throw new Error('XML inválido: tag infNFe não encontrada. Verifique se é uma NF-e válida.');
  }
  const accessKey = infNFe.getAttribute('Id')?.replace(/^NFe/i, '') || '';

  const ide = getElement(xmlDoc, 'ide');
  if (!ide) throw new Error('XML inválido: tag ide não encontrada.');
  const number = getTagValue(ide, 'nNF') || '';
  const series = getTagValue(ide, 'serie') || '';
  const date = getTagValue(ide, 'dhEmi') || getTagValue(ide, 'dEmi') || '';
  if (!number) throw new Error('XML inválido: número da NF-e não encontrado.');

  const emit = getElement(xmlDoc, 'emit');
  if (!emit) throw new Error('XML inválido: dados do emitente não encontrados.');
  const supplierName = getTagValue(emit, 'xNome') || getTagValue(emit, 'xFant') || '';
  const supplierDoc = getTagValue(emit, 'CNPJ') || getTagValue(emit, 'CPF') || '';
  if (!supplierName || !supplierDoc) {
    throw new Error('XML inválido: dados incompletos do fornecedor (nome ou documento faltando).');
  }

  const endereco = getElement(emit, 'enderEmit');
  let address = '';
  if (endereco) {
    const parts = [
      getTagValue(endereco, 'xLgr'),
      getTagValue(endereco, 'nro'),
      getTagValue(endereco, 'xBairro'),
      getTagValue(endereco, 'xMun'),
      getTagValue(endereco, 'UF'),
    ].filter(Boolean);
    address = parts.join(', ');
    const cep = getTagValue(endereco, 'CEP');
    if (cep) address += ` - CEP: ${cep}`;
  }

  const products: ParsedNfeProduct[] = [];
  const detList = xmlDoc.getElementsByTagName('det');
  if (detList.length === 0) throw new Error('XML inválido: nenhum produto encontrado na NF-e.');

  for (let i = 0; i < detList.length; i++) {
    const det = detList[i];
    if (!det) continue;
    const prod = getElement(det, 'prod');
    if (!prod) continue;

    const codeEAN = getTagValue(prod, 'cEAN');
    const codeProd = getTagValue(prod, 'cProd');
    const code = codeEAN && codeEAN !== 'SEM GTIN' && codeEAN !== '0' ? codeEAN : codeProd;
    const name = getTagValue(prod, 'xProd');
    const quantity = parseFloat(getTagValue(prod, 'qCom') || '0') || 1;
    const cost = parseFloat(getTagValue(prod, 'vUnCom') || '0') || 0;

    if (!name || !code) continue;
    products.push({
      code,
      name,
      ncm: getTagValue(prod, 'NCM') || undefined,
      unit: getTagValue(prod, 'uCom') || 'UN',
      quantity,
      cost,
      suggestedPrice: cost > 0 ? Math.round(cost * 1.5 * 100) / 100 : 0,
    });
  }

  if (products.length === 0) throw new Error('Nenhum produto válido encontrado na NF-e.');

  let totalValue = 0;
  const total = getElement(xmlDoc, 'total');
  if (total) {
    const icmsTot = getElement(total, 'ICMSTot');
    if (icmsTot) totalValue = parseFloat(getTagValue(icmsTot, 'vNF') || '0') || 0;
  }
  if (totalValue === 0) {
    totalValue = products.reduce((sum, p) => sum + p.cost * p.quantity, 0);
  }

  return {
    accessKey,
    number,
    series,
    date,
    supplier: {
      name: supplierName,
      document: supplierDoc.replace(/\D/g, ''),
      email: getTagValue(emit, 'email') || undefined,
      phone: getTagValue(emit, 'fone') || undefined,
      address: address || undefined,
    },
    products,
    totalValue,
  };
}

const money = (v: number) =>
  Number(v ?? 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

export function InvoiceEntryModal({
  onClose,
  onImported,
}: {
  onClose: () => void;
  onImported: (count: number) => void;
}) {
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState('');
  const [parsed, setParsed] = useState<ParsedNfe | null>(null);
  const [error, setError] = useState('');
  const [importing, setImporting] = useState(false);

  const handleFile = async (file: File | undefined | null) => {
    if (!file) return;
    setError('');
    setParsed(null);
    setFileName(file.name);
    try {
      const text = await file.text();
      const data = parseNfeXml(text);
      setParsed(data);
    } catch (err: any) {
      setError(err?.message || 'Não foi possível ler o XML da NF-e.');
    }
  };

  const validationError = parsed
    ? !/^\d{44}$/.test(parsed.accessKey)
      ? 'Chave de acesso da NF-e inválida (esperados 44 dígitos).'
      : !/^\d{14}$/.test(parsed.supplier.document)
        ? 'O emitente da NF-e precisa ter CNPJ (14 dígitos).'
        : parsed.products.some((p) => p.code.length > 20)
          ? 'Há produto com código acima de 20 caracteres.'
          : parsed.products.some((p) => p.name.length > 100)
            ? 'Há produto com nome acima de 100 caracteres.'
            : ''
    : '';

  const handleImport = async () => {
    if (!parsed || validationError) return;
    setImporting(true);
    setError('');
    try {
      const response = await apiHelpers.invoiceEntry({
        accessKey: parsed.accessKey,
        supplier: {
          name: parsed.supplier.name,
          document: parsed.supplier.document,
          email: parsed.supplier.email || undefined,
          phone: parsed.supplier.phone || undefined,
          address: parsed.supplier.address || undefined,
        },
        products: parsed.products.map((p) => ({
          code: p.code,
          name: p.name,
          cost: p.cost,
          quantity: p.quantity,
          unit: p.unit,
          ncm: p.ncm || undefined,
        })),
      });
      const imported = response.data.imported;
      toast({
        title: 'NF-e importada',
        message: `${imported} item(ns) lançado(s) no estoque.`,
        type: 'success',
      });
      onImported(imported);
      onClose();
    } catch (err: any) {
      const message = err?.response?.data?.error || 'Falha ao importar a NF-e.';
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
              <FileText className="w-5 h-5 text-primary-600" /> Entrada de Produtos por NF-e
            </h2>
            <p className="text-sm text-gray-500 mt-1">
              Importe o XML da NF-e para cadastrar/atualizar produtos e dar entrada no estoque.
            </p>
          </div>
          <button onClick={onClose} className="p-2 rounded hover:bg-gray-100" disabled={importing}>
            <X className="w-5 h-5 text-gray-500" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          <div className="flex flex-col sm:flex-row gap-3 sm:items-center">
            <input
              ref={fileInputRef}
              type="file"
              accept=".xml,application/xml,text/xml"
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
              <Upload className="w-4 h-4" /> Selecionar XML da NF-e
            </button>
            {fileName && (
              <span className="text-sm text-gray-600">
                {fileName}
                {parsed && (
                  <span className="ml-2 text-success-700 font-medium">
                    <CheckCircle className="w-4 h-4 inline -mt-0.5 mr-1" />
                    XML lido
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

          {parsed && (
            <>
              {validationError && (
                <div className="flex items-start gap-2 bg-warning-50 border border-warning-200 text-warning-800 rounded-lg p-3 text-sm">
                  <AlertCircle className="w-5 h-5 flex-shrink-0 mt-0.5" />
                  <span>{validationError}</span>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="border border-gray-200 rounded-lg p-4 space-y-1">
                  <p className="text-xs font-semibold text-gray-500 uppercase flex items-center gap-1">
                    <Truck className="w-4 h-4" /> Fornecedor (Emitente)
                  </p>
                  <p className="font-medium text-gray-900">{parsed.supplier.name}</p>
                  <p className="text-sm text-gray-600">CNPJ: {parsed.supplier.document}</p>
                  {parsed.supplier.phone && <p className="text-sm text-gray-600">Telefone: {parsed.supplier.phone}</p>}
                  {parsed.supplier.email && <p className="text-sm text-gray-600">E-mail: {parsed.supplier.email}</p>}
                  {parsed.supplier.address && <p className="text-xs text-gray-500">{parsed.supplier.address}</p>}
                </div>
                <div className="border border-gray-200 rounded-lg p-4 space-y-1">
                  <p className="text-xs font-semibold text-gray-500 uppercase">Dados da NF-e</p>
                  <p className="text-sm text-gray-700">
                    Número <span className="font-medium">{parsed.number}</span> · Série{' '}
                    <span className="font-medium">{parsed.series || '1'}</span>
                  </p>
                  {parsed.date && (
                    <p className="text-sm text-gray-600">Emissão: {new Date(parsed.date).toLocaleString('pt-BR')}</p>
                  )}
                  <p className="text-sm text-gray-600 break-all">Chave: {parsed.accessKey}</p>
                  <p className="text-sm font-semibold text-gray-900">Valor total: {money(parsed.totalValue)}</p>
                </div>
              </div>

              <div>
                <h3 className="font-semibold text-gray-900 mb-2">
                  Itens da NF-e ({parsed.products.length})
                </h3>
                <div className="table-container border border-gray-200 rounded-lg max-h-72 overflow-y-auto">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Código</th>
                        <th>Produto</th>
                        <th className="text-right">Qtd.</th>
                        <th className="text-right">Custo un.</th>
                        <th className="text-right">Preço sugerido</th>
                        <th>Un.</th>
                        <th>NCM</th>
                      </tr>
                    </thead>
                    <tbody>
                      {parsed.products.map((p, index) => (
                        <tr key={`${p.code}-${index}`}>
                          <td className="font-mono text-xs">{p.code}</td>
                          <td>{p.name}</td>
                          <td className="text-right">{p.quantity}</td>
                          <td className="text-right">{money(p.cost)}</td>
                          <td className="text-right">{money(p.suggestedPrice)}</td>
                          <td>{p.unit || 'UN'}</td>
                          <td className="font-mono text-xs">{p.ncm || '-'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="text-xs text-gray-500 mt-2">
                  Produtos novos são cadastrados com preço sugerido de custo + 50%. Produtos existentes têm o custo
                  atualizado e o estoque acrescido. A chave da NF-e evita importação duplicada.
                </p>
              </div>
            </>
          )}

          <div className="flex justify-end gap-3 pt-4 border-t">
            <button type="button" onClick={onClose} className="btn-secondary" disabled={importing}>
              Cancelar
            </button>
            <button
              type="button"
              onClick={handleImport}
              className="btn-primary"
              disabled={importing || !parsed || !!validationError}
            >
              {importing ? 'Importando...' : 'Confirmar entrada no estoque'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
