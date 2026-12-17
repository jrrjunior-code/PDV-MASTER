import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiHelpers, Customer, Product } from '../../lib/api';
import {
  Store, Search, Plus, Minus, Trash2, ShoppingCart, Banknote, QrCode,
  CreditCard, Layers, X, Printer, FileText, CheckCircle, Receipt, User, Copy,
} from 'lucide-react';
import { useToast } from '../../components/Toast';
import { useAuth } from '../../contexts/AuthContext';
import { format } from 'date-fns';

const money = (v: number | null | undefined) =>
  Number(v ?? 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const round2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

const PAYMENT_METHODS = [
  { value: 'CASH', label: 'Dinheiro', icon: Banknote },
  { value: 'PIX', label: 'PIX', icon: QrCode },
  { value: 'CARD', label: 'Cartão', icon: CreditCard },
  { value: 'CREDIT', label: 'Crédito', icon: CreditCard },
  { value: 'DEBIT', label: 'Débito', icon: CreditCard },
] as const;

const paymentLabels: Record<string, string> = {
  CASH: 'Dinheiro', PIX: 'PIX', CARD: 'Cartão', CREDIT: 'Crédito', DEBIT: 'Débito',
};

interface CartItem {
  productId: string;
  code: string;
  name: string;
  unit: string;
  price: number;
  stock: number;
  qty: number;
  discount: number;
}

interface PaymentPart {
  method: string;
  amount: number;
}

export function PosPage() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { user } = useAuth();
  const canManageRegister = user?.role === 'ADMIN' || user?.role === 'MANAGER';

  const [searchTerm, setSearchTerm] = useState('');
  const [debouncedTerm, setDebouncedTerm] = useState('');
  const [cart, setCart] = useState<CartItem[]>([]);
  const [customerId, setCustomerId] = useState('');
  const [globalDiscountType, setGlobalDiscountType] = useState<'AMOUNT' | 'PERCENT'>('AMOUNT');
  const [globalDiscountValue, setGlobalDiscountValue] = useState('');
  const [openAmount, setOpenAmount] = useState('');
  const [showPayment, setShowPayment] = useState(false);
  const [payMode, setPayMode] = useState<'single' | 'split'>('single');
  const [singleMethod, setSingleMethod] = useState('CASH');
  const [cashReceived, setCashReceived] = useState('');
  const [splitParts, setSplitParts] = useState<PaymentPart[]>([
    { method: 'CASH', amount: 0 },
    { method: 'PIX', amount: 0 },
  ]);
  const [processing, setProcessing] = useState(false);
  const [lastSale, setLastSale] = useState<any>(null);
  const [emitting, setEmitting] = useState(false);
  const [pixQrCode, setPixQrCode] = useState<string | null>(null);
  const [pixLoading, setPixLoading] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedTerm(searchTerm.trim()), 250);
    return () => clearTimeout(timer);
  }, [searchTerm]);

  const registerQuery = useQuery({
    queryKey: ['pos-register'],
    queryFn: apiHelpers.getCurrentRegister,
  });
  const register = registerQuery.data?.data?.register ?? null;

  const customersQuery = useQuery({
    queryKey: ['pos-customers'],
    queryFn: () => apiHelpers.listCustomers({ limit: 100 }),
  });
  const customers: Customer[] = customersQuery.data?.data?.results ?? [];
  const selectedCustomer = customers.find((c) => c.id === customerId) || null;

  const searchQuery = useQuery({
    queryKey: ['pos-product-search', debouncedTerm],
    queryFn: () => apiHelpers.searchProducts(debouncedTerm),
    enabled: debouncedTerm.length > 0,
  });
  const suggestions: Product[] = searchQuery.data?.data?.results ?? [];

  const openMutation = useMutation({
    mutationFn: () => apiHelpers.openRegister(Number(openAmount) || 0, 'Abertura pelo PDV'),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['pos-register'] });
      queryClient.invalidateQueries({ queryKey: ['cash-register-current'] });
      setOpenAmount('');
      toast({ title: 'Caixa aberto', message: 'Caixa aberto com sucesso', type: 'success' });
    },
    onError: (e: any) =>
      toast({ title: 'Erro', message: e.response?.data?.error || 'Falha ao abrir o caixa', type: 'error' }),
  });

  const subtotal = useMemo(() => round2(cart.reduce((acc, i) => acc + i.price * i.qty, 0)), [cart]);
  const itemDiscounts = useMemo(
    () => round2(cart.reduce((acc, i) => acc + Math.max(0, Math.min(i.discount || 0, round2(i.price * i.qty))), 0)),
    [cart]
  );
  const remaining = useMemo(() => round2(subtotal - itemDiscounts), [subtotal, itemDiscounts]);

  const globalDiscountAmount = useMemo(() => {
    const raw = Number(globalDiscountValue);
    if (!globalDiscountValue || !Number.isFinite(raw) || raw <= 0) return 0;
    if (globalDiscountType === 'PERCENT') {
      const value = Math.min(100, Math.max(0, raw));
      return round2(remaining * (value / 100));
    }
    return round2(Math.min(raw, Math.max(0, remaining)));
  }, [globalDiscountType, globalDiscountValue, remaining]);

  const total = useMemo(() => Math.max(0, round2(remaining - globalDiscountAmount)), [remaining, globalDiscountAmount]);
  const totalDiscount = useMemo(() => round2(itemDiscounts + globalDiscountAmount), [itemDiscounts, globalDiscountAmount]);
  const cartCount = useMemo(() => cart.reduce((acc, i) => acc + i.qty, 0), [cart]);

  const addProduct = (product: Product) => {
    const stock = Number(product.stock ?? 0);
    if (stock <= 0) {
      toast({ title: 'Sem estoque', message: `${product.name} está sem estoque`, type: 'warning' });
      return;
    }
    setCart((prev) => {
      const existing = prev.find((i) => i.productId === product.id);
      if (existing) {
        if (existing.qty + 1 > stock) {
          toast({ title: 'Estoque insuficiente', message: `Disponível: ${stock} ${product.unit}`, type: 'warning' });
          return prev;
        }
        return prev.map((i) => (i.productId === product.id ? { ...i, qty: i.qty + 1 } : i));
      }
      return [...prev, {
        productId: product.id,
        code: product.code,
        name: product.name,
        unit: product.unit || 'UN',
        price: Number(product.price),
        stock,
        qty: 1,
        discount: 0,
      }];
    });
    setSearchTerm('');
    setDebouncedTerm('');
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const term = searchTerm.trim();
    if (!term) return;
    const exact = suggestions.find((p) => p.code === term || p.barcode === term);
    const target = exact || (suggestions.length === 1 ? suggestions[0] : null);
    if (target) addProduct(target);
  };

  const updateQty = (productId: string, qty: number) => {
    setCart((prev) => {
      if (!Number.isFinite(qty) || qty <= 0) return prev.filter((i) => i.productId !== productId);
      return prev.map((i) => {
        if (i.productId !== productId) return i;
        if (qty > i.stock) {
          toast({ title: 'Estoque insuficiente', message: `Disponível: ${i.stock} ${i.unit}`, type: 'warning' });
          return { ...i, qty: i.stock };
        }
        return { ...i, qty };
      });
    });
  };

  const updateItemDiscount = (productId: string, value: number) => {
    setCart((prev) => prev.map((i) => {
      if (i.productId !== productId) return i;
      const line = round2(i.price * i.qty);
      const safe = !Number.isFinite(value) || value < 0 ? 0 : Math.min(round2(value), line);
      return { ...i, discount: safe };
    }));
  };

  const removeItem = (productId: string) => setCart((prev) => prev.filter((i) => i.productId !== productId));

  const clearCart = () => {
    setCart([]);
    setCustomerId('');
    setGlobalDiscountValue('');
    setGlobalDiscountType('AMOUNT');
  };

  const openPayment = () => {
    if (!register) {
      toast({ title: 'Caixa fechado', message: 'Abra o caixa antes de vender', type: 'warning' });
      return;
    }
    if (cart.length === 0) {
      toast({ title: 'Carrinho vazio', message: 'Adicione produtos à venda', type: 'warning' });
      return;
    }
    if (total <= 0) {
      toast({ title: 'Total inválido', message: 'O total da venda deve ser maior que zero', type: 'warning' });
      return;
    }
    setPayMode('single');
    setSingleMethod('CASH');
    setCashReceived('');
    setSplitParts([{ method: 'CASH', amount: 0 }, { method: 'PIX', amount: 0 }]);
    setPixQrCode(null);
    setShowPayment(true);
  };

  const fetchPixQrCode = async (amount: number) => {
    setPixLoading(true);
    try {
      const response = await apiHelpers.getPixQrCode({ amount, tx_id: crypto.randomUUID() });
      setPixQrCode(response.data?.qrCode || null);
    } catch (error: any) {
      console.error('Erro ao gerar QR Code PIX:', error);
      setPixQrCode(null);
      toast({ title: 'Erro', message: 'Não foi possível gerar QR Code PIX', type: 'error' });
    } finally {
      setPixLoading(false);
    }
  };

  const singlePayments = (): PaymentPart[] => [{ method: singleMethod, amount: round2(total) }];
  const splitPaid = round2(splitParts.reduce((acc, p) => acc + (Number(p.amount) || 0), 0));
  const splitRemaining = round2(total - splitPaid);

  const confirmPayment = async () => {
    if (!register || cart.length === 0) return;

    let payments: PaymentPart[];
    let change = 0;
    if (payMode === 'single') {
      if (singleMethod === 'CASH') {
        const received = Number(cashReceived);
        if (cashReceived === '' || !Number.isFinite(received) || received < total) {
          toast({ title: 'Valor insuficiente', message: 'Informe um valor recebido maior ou igual ao total', type: 'error' });
          return;
        }
        change = round2(received - total);
      }
      payments = singlePayments();
    } else {
      if (splitParts.some((p) => !p.method || !(Number(p.amount) > 0))) {
        toast({ title: 'Pagamentos inválidos', message: 'Preencha todos os pagamentos com valor maior que zero', type: 'error' });
        return;
      }
      if (Math.abs(splitRemaining) > 0.005) {
        toast({ title: 'Valores divergentes', message: `Faltam ${money(splitRemaining)} para completar o total`, type: 'error' });
        return;
      }
      payments = splitParts.map((p) => ({ method: p.method, amount: round2(Number(p.amount)) }));
    }

    setProcessing(true);
    try {
      const globalValue = Number(globalDiscountValue);
      const payload = {
        requestId: crypto.randomUUID(),
        registerId: register.id,
        items: cart.map((i) => ({
          productId: i.productId,
          quantity: i.qty,
          price: i.price,
          discount: round2(i.discount || 0),
        })),
        discount: globalDiscountValue && Number.isFinite(globalValue) && globalValue > 0
          ? { type: globalDiscountType, value: round2(globalValue) }
          : undefined,
        customerId: selectedCustomer?.id || undefined,
        paymentMethod: payments[0].method,
        payments,
        notes: selectedCustomer ? `Cliente: ${selectedCustomer.name}` : undefined,
      };
      const response = await apiHelpers.createSale(payload);
      const snapshot = response.data;
      const sale = snapshot.sale ?? snapshot;
      setLastSale({ ...sale, items: snapshot.items ?? [], payments: snapshot.payments ?? payments, change });
      clearCart();
      setShowPayment(false);
      queryClient.invalidateQueries({ queryKey: ['pos-register'] });
      queryClient.invalidateQueries({ queryKey: ['cash-register-current'] });
      queryClient.invalidateQueries({ queryKey: ['pos-product-search'] });
      queryClient.invalidateQueries({ queryKey: ['sales'] });
      queryClient.invalidateQueries({ queryKey: ['products'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      toast({ title: 'Venda registrada', message: `Total ${money(sale.total)}`, type: 'success' });
    } catch (error: any) {
      const message = error?.response?.data?.error || 'Falha ao registrar a venda.';
      toast({ title: 'Venda não registrada', message, type: 'error' });
      queryClient.invalidateQueries({ queryKey: ['pos-product-search'] });
    } finally {
      setProcessing(false);
    }
  };

  const handleEmitNfce = async () => {
    if (!lastSale?.id) return;
    setEmitting(true);
    try {
      const response = await apiHelpers.emitNfce(lastSale.id);
      setLastSale((prev: any) => ({
        ...prev,
        fiscal_status: 'AUTHORIZED',
        access_key: response.data?.accessKey ?? prev.access_key,
      }));
      toast({ title: 'NFC-e emitida', message: response.data?.message || 'Documento autorizado', type: 'success' });
    } catch (error: any) {
      toast({ title: 'Erro ao emitir NFC-e', message: error?.response?.data?.message || error?.response?.data?.error || 'Falha na emissão', type: 'error' });
    } finally {
      setEmitting(false);
    }
  };

  const printReceipt = () => {
    if (!lastSale) return;
    const itemsHtml = (lastSale.items || []).map((item: any) => `
      <tr>
        <td>${item.product_name || item.name || ''}</td>
        <td style="text-align:center">${item.quantity ?? item.qty}</td>
        <td style="text-align:right">${money(item.total)}</td>
      </tr>`).join('');
    const paymentsHtml = (lastSale.payments || []).map((p: any) =>
      `<div style="display:flex;justify-content:space-between"><span>${paymentLabels[p.method] || p.method}</span><span>${money(p.amount)}</span></div>`
    ).join('');
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Comprovante</title>
      <style>
        body{font-family:Arial,Helvetica,sans-serif;font-size:12px;width:80mm;margin:0 auto;padding:8px;color:#000}
        h1{font-size:14px;text-align:center;margin:0 0 4px}
        .muted{color:#555;text-align:center;font-size:10px;margin-bottom:8px}
        table{width:100%;border-collapse:collapse;margin:8px 0}
        td,th{padding:3px 0;font-size:11px}
        th{text-align:left;border-bottom:1px solid #000}
        .total{font-size:14px;font-weight:bold;display:flex;justify-content:space-between;border-top:1px solid #000;padding-top:6px;margin-top:6px}
        .line{border-top:1px dashed #000;margin:8px 0}
        @media print{@page{margin:4mm}}
      </style></head><body>
      <h1>PDV MASTER</h1>
      <div class="muted">${lastSale.fiscal_status === 'AUTHORIZED' ? 'NFC-e Autorizada' : 'CUPOM NÃO FISCAL'}</div>
      <div>Venda: ${String(lastSale.id).slice(0, 8).toUpperCase()}</div>
      <div>Data: ${lastSale.date ? format(new Date(lastSale.date), 'dd/MM/yyyy HH:mm') : format(new Date(), 'dd/MM/yyyy HH:mm')}</div>
      <div>Operador: ${lastSale.operator_name || ''}</div>
      ${lastSale.customer_name || lastSale.customer_id ? `<div>Cliente: ${lastSale.customer_name || ''}</div>` : ''}
      <table><thead><tr><th>Produto</th><th style="text-align:center">Qtd</th><th style="text-align:right">Total</th></tr></thead>
      <tbody>${itemsHtml}</tbody></table>
      <div class="line"></div>
      <div style="display:flex;justify-content:space-between"><span>Subtotal</span><span>${money(lastSale.subtotal)}</span></div>
      <div style="display:flex;justify-content:space-between"><span>Desconto</span><span>- ${money(lastSale.discount)}</span></div>
      <div class="total"><span>TOTAL</span><span>${money(lastSale.total)}</span></div>
      <div class="line"></div>
      ${paymentsHtml}
      ${lastSale.change > 0 ? `<div style="display:flex;justify-content:space-between"><span>Troco</span><span>${money(lastSale.change)}</span></div>` : ''}
      ${lastSale.access_key ? `<div style="margin-top:8px;font-size:9px;word-break:break-all">Chave: ${lastSale.access_key}</div>` : ''}
      <div class="line"></div>
      <div class="muted">Obrigado pela preferência!</div>
      </body></html>`;
    const win = window.open('', '_blank', 'width=420,height=640');
    if (!win) {
      toast({ title: 'Popup bloqueado', message: 'Permita popups para imprimir o comprovante', type: 'warning' });
      return;
    }
    win.document.write(html);
    win.document.close();
    win.focus();
    setTimeout(() => win.print(), 250);
  };

  // ---------- Caixa fechado ----------
  if (registerQuery.isLoading) {
    return (
      <div className="p-12 text-center">
        <div className="animate-spin rounded-full h-10 w-10 border-4 border-primary-500 border-t-transparent mx-auto" />
      </div>
    );
  }

  if (!register) {
    return (
      <div className="max-w-lg mx-auto space-y-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <Store className="w-7 h-7 text-primary-600" /> PDV / Frente de Caixa
          </h1>
          <p className="text-gray-500 mt-1">Abra o caixa para iniciar as vendas</p>
        </div>
        <div className="card">
          <div className="card-body space-y-4">
            <div className="flex items-center gap-3 text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-3 text-sm">
              <Receipt className="w-5 h-5 flex-shrink-0" />
              Nenhum caixa aberto para o seu usuário. Informe o valor inicial (fundo de troco).
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const value = Number(openAmount || 0);
                if (Number.isNaN(value) || value < 0) {
                  toast({ title: 'Valor inválido', message: 'Informe um valor de abertura válido', type: 'error' });
                  return;
                }
                openMutation.mutate();
              }}
              className="space-y-4"
            >
              <div>
                <label className="label">Valor de abertura (R$)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  className="input"
                  placeholder="0,00"
                  value={openAmount}
                  onChange={(e) => setOpenAmount(e.target.value)}
                  autoFocus
                />
              </div>
              <button type="submit" className="btn-primary w-full justify-center" disabled={openMutation.isPending}>
                {openMutation.isPending ? 'Abrindo...' : 'Abrir Caixa'}
              </button>
            </form>
          </div>
        </div>
      </div>
    );
  }

  // ---------- PDV ----------
  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <Store className="w-7 h-7 text-primary-600" /> PDV / Frente de Caixa
          </h1>
          <p className="text-gray-500 mt-1">
            Caixa aberto desde {register.opened_at ? format(new Date(register.opened_at), 'dd/MM/yyyy HH:mm') : '—'} · Saldo {money(register.current_balance)}
          </p>
        </div>
        {canManageRegister && (
          <Link to="/cash-register" className="btn-secondary self-start">
            <Receipt className="w-4 h-4" /> Gerenciar Caixa
          </Link>
        )}
      </div>

      {lastSale && (
        <div className="card border-success-200 bg-success-50">
          <div className="card-body">
            <div className="flex flex-col lg:flex-row lg:items-center gap-4 justify-between">
              <div className="flex items-start gap-3">
                <CheckCircle className="w-6 h-6 text-success-600 flex-shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold text-gray-900">
                    Venda #{String(lastSale.id).slice(0, 8).toUpperCase()} registrada — {money(lastSale.total)}
                  </p>
                  <p className="text-sm text-gray-600">
                    {lastSale.change > 0 ? `Troco: ${money(lastSale.change)} · ` : ''}
                    Status fiscal: {lastSale.fiscal_status === 'AUTHORIZED' ? 'NFC-e autorizada' : 'Pendente'}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button onClick={printReceipt} className="btn-secondary">
                  <Printer className="w-4 h-4" /> Comprovante
                </button>
                <button
                  onClick={handleEmitNfce}
                  className="btn-primary"
                  disabled={emitting || lastSale.fiscal_status === 'AUTHORIZED'}
                >
                  <FileText className="w-4 h-4" /> {emitting ? 'Emitindo...' : lastSale.fiscal_status === 'AUTHORIZED' ? 'NFC-e emitida' : 'Emitir NFC-e'}
                </button>
                <button onClick={() => setLastSale(null)} className="btn-ghost">
                  <X className="w-4 h-4" /> Fechar
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-5 gap-4">
        {/* Busca e produtos */}
        <div className="lg:col-span-3 space-y-4">
          <div className="card">
            <div className="card-body space-y-3">
              <form onSubmit={handleSearchSubmit} className="flex gap-2">
                <div className="relative flex-1">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400" />
                  <input
                    type="text"
                    className="input pl-10"
                    placeholder="Digite o código de barras, código ou nome do produto e pressione Enter..."
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    autoFocus
                  />
                </div>
                {searchTerm && (
                  <button type="button" onClick={() => { setSearchTerm(''); setDebouncedTerm(''); }} className="btn-secondary">
                    Limpar
                  </button>
                )}
              </form>

              {debouncedTerm.length > 0 && (
                <div className="border border-gray-200 rounded-lg divide-y divide-gray-100 max-h-80 overflow-y-auto">
                  {searchQuery.isFetching && suggestions.length === 0 ? (
                    <div className="p-4 text-sm text-gray-500">Buscando...</div>
                  ) : suggestions.length === 0 ? (
                    <div className="p-4 text-sm text-gray-500">Nenhum produto encontrado para "{debouncedTerm}"</div>
                  ) : (
                    suggestions.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => addProduct(p)}
                        disabled={Number(p.stock) <= 0}
                        className="w-full flex items-center justify-between gap-3 p-3 text-left hover:bg-primary-50 disabled:opacity-50 disabled:hover:bg-transparent"
                      >
                        <div className="min-w-0">
                          <p className="font-medium text-gray-900 truncate">{p.name}</p>
                          <p className="text-xs text-gray-500">
                            {p.code}{p.barcode ? ` · ${p.barcode}` : ''} · Estoque: {p.stock} {p.unit}
                          </p>
                        </div>
                        <div className="text-right flex-shrink-0">
                          <p className="font-semibold text-gray-900">{money(p.price)}</p>
                          <p className="text-xs text-primary-600">Adicionar</p>
                        </div>
                      </button>
                    ))
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="label flex items-center gap-1"><User className="w-4 h-4" /> Cliente</label>
                  <select className="input" value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
                    <option value="">Consumidor Final</option>
                    {customers.map((c) => (
                      <option key={c.id} value={c.id}>{c.name}{c.document ? ` — ${c.document}` : ''}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="label">Desconto global</label>
                  <div className="flex gap-2">
                    <select
                      className="input w-28"
                      value={globalDiscountType}
                      onChange={(e) => setGlobalDiscountType(e.target.value as 'AMOUNT' | 'PERCENT')}
                    >
                      <option value="AMOUNT">R$</option>
                      <option value="PERCENT">%</option>
                    </select>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      className="input"
                      placeholder="0,00"
                      value={globalDiscountValue}
                      onChange={(e) => setGlobalDiscountValue(e.target.value)}
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="card">
            <div className="card-header flex items-center justify-between">
              <h2 className="font-semibold text-gray-900 flex items-center gap-2">
                <ShoppingCart className="w-5 h-5" /> Carrinho
                <span className="badge badge-info">{cart.length} item(ns)</span>
              </h2>
              {cart.length > 0 && (
                <button onClick={clearCart} className="text-sm text-danger-600 hover:underline">Limpar carrinho</button>
              )}
            </div>
            <div className="card-body p-0">
              {cart.length === 0 ? (
                <div className="p-10 text-center text-gray-500">
                  <ShoppingCart className="w-10 h-10 text-gray-300 mx-auto mb-2" />
                  Busque um produto para adicionar à venda
                </div>
              ) : (
                <div className="table-container">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Produto</th>
                        <th className="text-center">Qtd.</th>
                        <th className="text-right">Preço</th>
                        <th className="text-right">Desconto</th>
                        <th className="text-right">Total</th>
                        <th className="w-10"></th>
                      </tr>
                    </thead>
                    <tbody>
                      {cart.map((item) => {
                        const lineGross = round2(item.price * item.qty);
                        const lineNet = round2(lineGross - Math.min(item.discount || 0, lineGross));
                        return (
                          <tr key={item.productId}>
                            <td>
                              <p className="font-medium text-gray-900">{item.name}</p>
                              <p className="text-xs text-gray-500">{item.code} · estoque {item.stock} {item.unit}</p>
                            </td>
                            <td>
                              <div className="flex items-center justify-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => updateQty(item.productId, round2(item.qty - 1))}
                                  className="p-1 rounded hover:bg-gray-100 border border-gray-200"
                                >
                                  <Minus className="w-3 h-3" />
                                </button>
                                <input
                                  type="number"
                                  min="0"
                                  step="0.001"
                                  className="w-16 text-center input py-1 px-1"
                                  value={item.qty}
                                  onChange={(e) => updateQty(item.productId, Number(e.target.value))}
                                />
                                <button
                                  type="button"
                                  onClick={() => updateQty(item.productId, round2(item.qty + 1))}
                                  className="p-1 rounded hover:bg-gray-100 border border-gray-200"
                                >
                                  <Plus className="w-3 h-3" />
                                </button>
                              </div>
                            </td>
                            <td className="text-right">{money(item.price)}</td>
                            <td className="text-right">
                              <input
                                type="number"
                                min="0"
                                step="0.01"
                                className="w-20 text-right input py-1 px-2"
                                value={item.discount}
                                onChange={(e) => updateItemDiscount(item.productId, Number(e.target.value))}
                              />
                            </td>
                            <td className="text-right font-semibold">{money(lineNet)}</td>
                            <td>
                              <button
                                type="button"
                                onClick={() => removeItem(item.productId)}
                                className="p-1.5 rounded hover:bg-danger-50 text-danger-600"
                                title="Remover"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Resumo / pagamento */}
        <div className="lg:col-span-2 space-y-4">
          <div className="card sticky top-20">
            <div className="card-header">
              <h2 className="font-semibold text-gray-900">Resumo da Venda</h2>
            </div>
            <div className="card-body space-y-3">
              <div className="flex justify-between text-sm">
                <span className="text-gray-500">Itens</span>
                <span>{cartCount}</span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-gray-500">Subtotal</span>
                <span>{money(subtotal)}</span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-gray-500">Descontos</span>
                <span className="text-danger-600">- {money(totalDiscount)}</span>
              </div>
              <div className="border-t pt-3 flex justify-between items-center">
                <span className="font-semibold text-gray-900">Total</span>
                <span className="text-2xl font-bold text-primary-700">{money(total)}</span>
              </div>
              <button
                type="button"
                onClick={openPayment}
                disabled={cart.length === 0 || total <= 0}
                className="btn-primary w-full justify-center py-3 text-base"
              >
                <Banknote className="w-5 h-5" /> Finalizar Venda
              </button>
              {selectedCustomer && (
                <p className="text-xs text-gray-500 text-center">Cliente: {selectedCustomer.name}</p>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Modal de pagamento */}
      {showPayment && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div className="bg-white rounded-xl shadow-xl w-full max-w-lg max-h-[90vh] overflow-y-auto">
            <div className="p-5 border-b border-gray-200 flex items-center justify-between">
              <h2 className="text-lg font-semibold text-gray-900">Pagamento — {money(total)}</h2>
              <button onClick={() => setShowPayment(false)} className="p-2 rounded hover:bg-gray-100" disabled={processing}>
                <X className="w-5 h-5 text-gray-500" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setPayMode('single')}
                  className={`btn ${payMode === 'single' ? 'btn-primary' : 'btn-secondary'} justify-center`}
                >
                  Forma única
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPayMode('split');
                    setSplitParts([
                      { method: singleMethod, amount: 0 },
                      { method: 'PIX', amount: 0 },
                    ]);
                  }}
                  className={`btn ${payMode === 'split' ? 'btn-primary' : 'btn-secondary'} justify-center`}
                >
                  <Layers className="w-4 h-4" /> Múltiplos
                </button>
              </div>

              {payMode === 'single' ? (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {PAYMENT_METHODS.map((m) => {
                      const Icon = m.icon;
                      const active = singleMethod === m.value;
                      return (
                        <button
                          key={m.value}
                          type="button"
                          onClick={() => { setSingleMethod(m.value); }}
                          className={`flex flex-col items-center gap-1 p-3 rounded-lg border text-sm font-medium transition-colors ${
                            active
                              ? 'border-primary-500 bg-primary-50 text-primary-700'
                              : 'border-gray-200 hover:bg-gray-50 text-gray-700'
                          }`}
                        >
                          <Icon className="w-5 h-5" />
                          {m.label}
                        </button>
                      );
                    })}
                  </div>
                  {singleMethod === 'CASH' && (
                    <div className="grid grid-cols-2 gap-3 items-end">
                      <div>
                        <label className="label">Valor recebido (R$)</label>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          className="input"
                          placeholder={total.toFixed(2)}
                          value={cashReceived}
                          onChange={(e) => setCashReceived(e.target.value)}
                          autoFocus
                        />
                      </div>
                      <div className="bg-gray-50 rounded-lg p-3">
                        <p className="text-xs text-gray-500">Troco</p>
                        <p className="text-lg font-semibold text-gray-900">
                          {money(Math.max(0, (Number(cashReceived) || 0) - total))}
                        </p>
                      </div>
                    </div>
                  )}

                  {singleMethod === 'PIX' && (
                    <div className="space-y-3">
                      <button
                        type="button"
                        onClick={() => fetchPixQrCode(total)}
                        disabled={pixLoading}
                        className="btn-secondary w-full justify-center"
                      >
                        {pixLoading ? (
                          <span className="flex items-center gap-2">
                            <QrCode className="w-4 h-4 animate-spin" />
                            Gerando QR Code...
                          </span>
                        ) : pixQrCode ? (
                          <span className="flex items-center gap-2">
                            <CheckCircle className="w-4 h-4 text-success-600" />
                            QR Code gerado — clique para atualizar
                          </span>
                        ) : (
                          <span className="flex items-center gap-2">
                            <QrCode className="w-4 h-4" />
                            Gerar QR Code PIX
                          </span>
                        )}
                      </button>

                      {pixQrCode && (
                        <div className="bg-white border border-gray-200 rounded-lg p-4 text-center">
                          <div className="mb-2 text-sm font-medium text-gray-900">Escaneie para pagar</div>
                          <div className="inline-block bg-white p-2">
                            <img
                              src={`https://api.qrserver.com/v1/create-qr-code/?size=256x256&data=${encodeURIComponent(pixQrCode)}`}
                              alt="PIX QR Code"
                              className="w-48 h-48"
                            />
                          </div>
                          <div className="mt-3 space-y-2 text-xs text-gray-600 font-mono break-all">
                            <p>{pixQrCode}</p>
                            <button
                              type="button"
                              onClick={() => {
                                navigator.clipboard.writeText(pixQrCode);
                                toast({ title: 'Copiado', message: 'PIX copiado para a área de transferência', type: 'success' });
                              }}
                              className="flex items-center gap-1 text-primary-600 hover:underline"
                            >
                              <Copy className="w-4 h-4" /> Copiar código PIX
                            </button>
                          </div>
                          <div className="mt-3 p-2 bg-green-50 rounded text-green-800 text-xs">
                            Valor: {money(total)}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-3">
                  {splitParts.map((part, index) => (
                    <div key={index} className="grid grid-cols-12 gap-2 items-center">
                      <select
                        className="input col-span-5"
                        value={part.method}
                        onChange={(e) => setSplitParts((prev) => prev.map((p, i) => (i === index ? { ...p, method: e.target.value } : p)))}
                      >
                        {PAYMENT_METHODS.map((m) => (
                          <option key={m.value} value={m.value}>{m.label}</option>
                        ))}
                      </select>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        className="input col-span-5"
                        placeholder="0,00"
                        value={part.amount || ''}
                        onChange={(e) => setSplitParts((prev) => prev.map((p, i) => (i === index ? { ...p, amount: Number(e.target.value) || 0 } : p)))}
                      />
                      <button
                        type="button"
                        onClick={() => setSplitParts((prev) => prev.filter((_, i) => i !== index))}
                        className="col-span-2 p-2 rounded hover:bg-danger-50 text-danger-600 flex justify-center"
                        disabled={splitParts.length <= 2}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={() => setSplitParts((prev) => [...prev, { method: 'CASH', amount: 0 }])}
                    className="btn-secondary w-full justify-center"
                  >
                    <Plus className="w-4 h-4" /> Adicionar forma de pagamento
                  </button>
                  <div className="bg-gray-50 rounded-lg p-3 space-y-1 text-sm">
                    <div className="flex justify-between"><span className="text-gray-500">Total pago</span><span>{money(splitPaid)}</span></div>
                    <div className="flex justify-between font-medium">
                      <span className="text-gray-500">{splitRemaining >= 0 ? 'Faltam' : 'Excedente'}</span>
                      <span className={splitRemaining === 0 ? 'text-success-600' : 'text-danger-600'}>{money(Math.abs(splitRemaining))}</span>
                    </div>
                  </div>
                </div>
              )}

              <div className="border-t pt-4 flex justify-end gap-3">
                <button type="button" onClick={() => setShowPayment(false)} className="btn-secondary" disabled={processing}>
                  Cancelar
                </button>
                <button type="button" onClick={confirmPayment} className="btn-primary" disabled={processing}>
                  {processing ? 'Registrando...' : `Confirmar ${money(total)}`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
