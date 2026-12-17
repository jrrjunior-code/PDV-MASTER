import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiHelpers } from '../../lib/api';
import { Receipt, ArrowUp, ArrowDown, X, CheckCircle, AlertTriangle } from 'lucide-react';
import { format } from 'date-fns';
import { useToast } from '../../components/Toast';

const money = (v: number | null | undefined) =>
  Number(v ?? 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

const dateTime = (v?: string | null) => {
  if (!v) return '—';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? '—' : format(d, 'dd/MM/yyyy HH:mm');
};

const typeLabels: Record<string, string> = {
  OPENING: 'Abertura',
  SALE: 'Venda',
  SUPPLY: 'Suprimento',
  BLEED: 'Sangria',
  ADJUSTMENT: 'Ajuste',
  CLOSING: 'Fechamento',
};

export function CashRegisterPage() {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const [openAmount, setOpenAmount] = useState('');
  const [txType, setTxType] = useState<'SUPPLY' | 'BLEED'>('SUPPLY');
  const [txAmount, setTxAmount] = useState('');
  const [txDescription, setTxDescription] = useState('');
  const [countedAmount, setCountedAmount] = useState('');
  const [showCloseModal, setShowCloseModal] = useState(false);

  const { data: currentData, isLoading } = useQuery({
    queryKey: ['cash-register-current'],
    queryFn: apiHelpers.getCurrentRegister,
  });
  const register = currentData?.data?.register ?? null;

  const { data: txData } = useQuery({
    queryKey: ['cash-register-transactions', register?.id],
    queryFn: () => apiHelpers.getTransactions(register!.id, { limit: 100 }),
    enabled: !!register?.id,
  });
  const transactions = txData?.data?.results ?? [];

  const openMutation = useMutation({
    mutationFn: () => apiHelpers.openRegister(Number(openAmount) || 0),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['cash-register-current'] });
      setOpenAmount('');
      toast({ title: 'Caixa aberto', message: 'Caixa aberto com sucesso', type: 'success' });
    },
    onError: (e: any) =>
      toast({ title: 'Erro', message: e.response?.data?.error || 'Falha ao abrir o caixa', type: 'error' }),
  });

  const txMutation = useMutation({
    mutationFn: () =>
      apiHelpers.recordTransaction({
        type: txType,
        amount: Number(txAmount) || 0,
        description: txDescription || (txType === 'SUPPLY' ? 'Suprimento de caixa' : 'Sangria de caixa'),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['cash-register-current'] });
      queryClient.invalidateQueries({ queryKey: ['cash-register-transactions'] });
      setTxAmount('');
      setTxDescription('');
      toast({ title: 'Sucesso', message: 'Movimentação registrada', type: 'success' });
    },
    onError: (e: any) =>
      toast({ title: 'Erro', message: e.response?.data?.error || 'Falha ao registrar movimentação', type: 'error' }),
  });

  const closeMutation = useMutation({
    mutationFn: () => apiHelpers.closeRegister(Number(countedAmount) || 0),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['cash-register-current'] });
      queryClient.invalidateQueries({ queryKey: ['cash-register-transactions'] });
      setShowCloseModal(false);
      setCountedAmount('');
      toast({ title: 'Caixa fechado', message: 'Caixa fechado com sucesso', type: 'success' });
    },
    onError: (e: any) =>
      toast({ title: 'Erro', message: e.response?.data?.error || 'Falha ao fechar o caixa', type: 'error' }),
  });

  const handleOpen = (e: React.FormEvent) => {
    e.preventDefault();
    const value = Number(openAmount || 0);
    if (Number.isNaN(value) || value < 0) {
      toast({ title: 'Valor inválido', message: 'Informe um valor de abertura válido', type: 'error' });
      return;
    }
    openMutation.mutate();
  };

  const handleTransaction = (e: React.FormEvent) => {
    e.preventDefault();
    const value = Number(txAmount);
    if (!value || value <= 0) {
      toast({ title: 'Valor inválido', message: 'Informe um valor maior que zero', type: 'error' });
      return;
    }
    txMutation.mutate();
  };

  const handleClose = (e: React.FormEvent) => {
    e.preventDefault();
    if (countedAmount === '' || Number.isNaN(Number(countedAmount))) {
      toast({ title: 'Valor inválido', message: 'Informe o valor contado', type: 'error' });
      return;
    }
    closeMutation.mutate();
  };

  if (isLoading) {
    return (
      <div className="p-8 text-center">
        <div className="animate-spin rounded-full h-8 w-8 border-4 border-primary-500 border-t-transparent mx-auto" />
      </div>
    );
  }

  if (!register) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <Receipt className="w-7 h-7 text-primary-600" /> Caixa
          </h1>
          <p className="text-gray-500 mt-1">Nenhum caixa aberto no momento</p>
        </div>

        <div className="card max-w-md">
          <div className="card-body">
            <h2 className="text-lg font-semibold text-gray-900 mb-4">Abrir Caixa</h2>
            <form onSubmit={handleOpen} className="space-y-4">
              <div>
                <label className="label">Valor de Abertura (R$)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  className="input"
                  value={openAmount}
                  onChange={(e) => setOpenAmount(e.target.value)}
                  placeholder="0,00"
                  required
                />
              </div>
              <button type="submit" className="btn-primary w-full" disabled={openMutation.isPending}>
                <ArrowUp className="w-4 h-4" />
                {openMutation.isPending ? 'Abrindo...' : 'Abrir Caixa'}
              </button>
            </form>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <Receipt className="w-7 h-7 text-primary-600" /> Caixa
          </h1>
          <p className="text-gray-500 mt-1">
            Aberto em {dateTime(register.opened_at)} por {register.operator_name || 'operador'}
          </p>
        </div>
        <button onClick={() => { setCountedAmount(''); setShowCloseModal(true); }} className="btn-danger">
          <X className="w-4 h-4" /> Fechar Caixa
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="card">
          <div className="card-body">
            <p className="text-sm text-gray-500">Saldo de Abertura</p>
            <p className="text-2xl font-bold text-gray-900 mt-1">{money(register.opening_balance)}</p>
          </div>
        </div>
        <div className="card">
          <div className="card-body">
            <p className="text-sm text-gray-500">Saldo Atual</p>
            <p className="text-2xl font-bold text-primary-600 mt-1">{money(register.current_balance)}</p>
          </div>
        </div>
        <div className="card">
          <div className="card-body">
            <p className="text-sm text-gray-500">Status</p>
            <p className="mt-1">
              <span className="badge badge-success">
                <CheckCircle className="w-3 h-3" /> {register.status === 'OPEN' ? 'Aberto' : register.status}
              </span>
            </p>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="card lg:col-span-1">
          <div className="card-header">
            <h2 className="text-lg font-semibold text-gray-900">Movimentar Caixa</h2>
          </div>
          <div className="card-body">
            <form onSubmit={handleTransaction} className="space-y-4">
              <div>
                <label className="label">Tipo</label>
                <select className="input" value={txType} onChange={(e) => setTxType(e.target.value as 'SUPPLY' | 'BLEED')}>
                  <option value="SUPPLY">Suprimento (entrada)</option>
                  <option value="BLEED">Sangria (saída)</option>
                </select>
              </div>
              <div>
                <label className="label">Valor (R$)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  className="input"
                  value={txAmount}
                  onChange={(e) => setTxAmount(e.target.value)}
                  placeholder="0,00"
                  required
                />
              </div>
              <div>
                <label className="label">Descrição</label>
                <input
                  className="input"
                  value={txDescription}
                  onChange={(e) => setTxDescription(e.target.value)}
                  placeholder={txType === 'SUPPLY' ? 'Ex.: Troco inicial' : 'Ex.: Retirada para depósito'}
                />
              </div>
              <button type="submit" className="btn-primary w-full" disabled={txMutation.isPending}>
                {txType === 'SUPPLY' ? <ArrowUp className="w-4 h-4" /> : <ArrowDown className="w-4 h-4" />}
                {txMutation.isPending ? 'Registrando...' : 'Registrar'}
              </button>
            </form>
          </div>
        </div>

        <div className="card lg:col-span-2">
          <div className="card-header flex items-center justify-between">
            <h2 className="text-lg font-semibold text-gray-900">Movimentações</h2>
            <span className="text-sm text-gray-500">{transactions.length} registro(s)</span>
          </div>
          <div className="card-body p-0">
            {transactions.length === 0 ? (
              <div className="p-12 text-center">
                <Receipt className="w-12 h-12 text-gray-300 mx-auto mb-2" />
                <p className="text-gray-500">Nenhuma movimentação registrada</p>
              </div>
            ) : (
              <div className="table-container">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Data</th>
                      <th>Tipo</th>
                      <th>Descrição</th>
                      <th>Operador</th>
                      <th className="text-right">Valor</th>
                    </tr>
                  </thead>
                  <tbody>
                    {transactions.map((tx) => (
                      <tr key={tx.id}>
                        <td>{dateTime(tx.date)}</td>
                        <td>
                          <span className="badge badge-info">{typeLabels[tx.type] || tx.type}</span>
                        </td>
                        <td>{tx.description}</td>
                        <td>{tx.operator_name || '—'}</td>
                        <td className="text-right font-mono">
                          {tx.type === 'BLEED' || tx.type === 'SALE' ? '-' : '+'} {money(tx.amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>

      {showCloseModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div className="bg-white rounded-xl shadow-xl w-full max-w-md">
            <div className="p-6 border-b border-gray-200 flex items-center justify-between">
              <h2 className="text-xl font-semibold text-gray-900 flex items-center gap-2">
                <AlertTriangle className="w-5 h-5 text-warning-500" /> Fechar Caixa
              </h2>
              <button onClick={() => setShowCloseModal(false)} className="p-2 rounded hover:bg-gray-100">
                <X className="w-5 h-5 text-gray-500" />
              </button>
            </div>
            <form onSubmit={handleClose} className="p-6 space-y-4">
              <div className="bg-gray-50 rounded-lg p-4 text-sm space-y-1">
                <div className="flex justify-between">
                  <span className="text-gray-500">Saldo do sistema</span>
                  <span className="font-medium">{money(register.current_balance)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-500">Diferença</span>
                  <span
                    className={
                      Number(countedAmount || 0) - Number(register.current_balance) === 0
                        ? 'font-medium text-gray-700'
                        : 'font-medium text-warning-600'
                    }
                  >
                    {money(Number(countedAmount || 0) - Number(register.current_balance))}
                  </span>
                </div>
              </div>
              <div>
                <label className="label">Valor Contado (R$)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  className="input"
                  value={countedAmount}
                  onChange={(e) => setCountedAmount(e.target.value)}
                  placeholder="0,00"
                  required
                />
              </div>
              <div className="flex justify-end gap-3 pt-4 border-t">
                <button type="button" onClick={() => setShowCloseModal(false)} className="btn-secondary">Cancelar</button>
                <button type="submit" className="btn-danger" disabled={closeMutation.isPending}>
                  {closeMutation.isPending ? 'Fechando...' : 'Confirmar Fechamento'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
