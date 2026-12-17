import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiHelpers } from '../../lib/api';
import { Receipt, ArrowUp, ArrowDown, X, CheckCircle, AlertTriangle, ListFilter, Database, Clock, RotateCcw } from 'lucide-react';
import { format } from 'date-fns';
import { useToast } from '../../components/Toast';
import { useAuth } from '../../contexts/AuthContext';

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

const statusLabels: Record<string, { label: string; icon: React.ReactNode; color: string }> = {
  OPEN: { label: 'Aberto', icon: <CheckCircle className="w-3 h-3" />, color: 'badge-success' },
  CLOSED: { label: 'Fechado', icon: <X className="w-3 h-3" />, color: 'badge-secondary' },
  COUNTING: { label: 'Contando', icon: <Clock className="w-3 h-3" />, color: 'badge-warning' },
};

export function CashRegisterPage() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { user } = useAuth();
  const isAdmin = user?.role === 'ADMIN';

  const [activeTab, setActiveTab] = useState<'current' | 'closed' | 'open' | 'all-transactions'>('current');
  const [openAmount, setOpenAmount] = useState('');
  const [txType, setTxType] = useState<'SUPPLY' | 'BLEED'>('SUPPLY');
  const [txAmount, setTxAmount] = useState('');
  const [txDescription, setTxDescription] = useState('');
  const [countedAmount, setCountedAmount] = useState('');
  const [showCloseModal, setShowCloseModal] = useState(false);
  const [forceCloseId, setForceCloseId] = useState<string | null>(null);
  const [forceCloseAmount, setForceCloseAmount] = useState('');
  const [forceCloseDesc, setForceCloseDesc] = useState('Fechamento forçado pelo administrador');

  // Current register (operator view)
  const { data: currentData, isLoading: currentLoading } = useQuery({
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

  // Admin: Closed registers
  const { data: closedData, isLoading: closedLoading, refetch: refetchClosed } = useQuery({
    queryKey: ['cash-register-closed'],
    queryFn: () => apiHelpers.listClosedRegisters({ limit: 50 }),
    enabled: isAdmin && activeTab === 'closed',
  });
  const closedRegisters = closedData?.data?.results ?? [];

  // Admin: Open registers
  const { data: openData, isLoading: openLoading, refetch: refetchOpen } = useQuery({
    queryKey: ['cash-register-open'],
    queryFn: () => apiHelpers.listOpenRegisters({ limit: 50 }),
    enabled: isAdmin && activeTab === 'open',
  });
  const openRegisters = openData?.data?.results ?? [];

  // Admin: All transactions
  const { data: allTxData, isLoading: allTxLoading, refetch: refetchAllTx } = useQuery({
    queryKey: ['cash-register-all-transactions'],
    queryFn: () => apiHelpers.listAllTransactions({ limit: 100 }),
    enabled: isAdmin && activeTab === 'all-transactions',
  });
  const allTransactions = allTxData?.data?.results ?? [];

  // Mutations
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

  const forceCloseMutation = useMutation({
    mutationFn: () => apiHelpers.forceCloseRegister(forceCloseId!, { user_counted: Number(forceCloseAmount) || 0, description: forceCloseDesc }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['cash-register-current'] });
      queryClient.invalidateQueries({ queryKey: ['cash-register-closed'] });
      queryClient.invalidateQueries({ queryKey: ['cash-register-open'] });
      setForceCloseId(null);
      setForceCloseAmount('');
      setForceCloseDesc('Fechamento forçado pelo administrador');
      toast({ title: 'Caixa fechado à força', message: 'Fechamento forçado realizado', type: 'success' });
    },
    onError: (e: any) =>
      toast({ title: 'Erro', message: e.response?.data?.error || 'Falha no fechamento forçado', type: 'error' }),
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

  const handleForceClose = (e: React.FormEvent) => {
    e.preventDefault();
    if (!forceCloseId) return;
    forceCloseMutation.mutate();
  };

  const openForceCloseModal = (id: string) => {
    setForceCloseId(id);
    setForceCloseAmount('');
    setForceCloseDesc('Fechamento forçado pelo administrador');
  };

  // Loading states
  if (currentLoading && activeTab === 'current') {
    return <div className="p-8 text-center"><div className="animate-spin rounded-full h-8 w-8 border-4 border-primary-500 border-t-transparent mx-auto" /></div>;
  }
  if (isAdmin && closedLoading && activeTab === 'closed') {
    return <div className="p-8 text-center"><div className="animate-spin rounded-full h-8 w-8 border-4 border-primary-500 border-t-transparent mx-auto" /></div>;
  }
  if (isAdmin && openLoading && activeTab === 'open') {
    return <div className="p-8 text-center"><div className="animate-spin rounded-full h-8 w-8 border-4 border-primary-500 border-t-transparent mx-auto" /></div>;
  }
  if (isAdmin && allTxLoading && activeTab === 'all-transactions') {
    return <div className="p-8 text-center"><div className="animate-spin rounded-full h-8 w-8 border-4 border-primary-500 border-t-transparent mx-auto" /></div>;
  }

  // No register open (operator view)
  if (activeTab === 'current' && !register) {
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
      {/* Header with tabs for admin */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <Receipt className="w-7 h-7 text-primary-600" /> Caixa
          </h1>
          {activeTab === 'current' && register && (
            <p className="text-gray-500 mt-1">
              Aberto em {dateTime(register.opened_at)} por {register.operator_name || 'operador'}
            </p>
          )}
        </div>

        {isAdmin && (
          <div className="flex gap-2 border-b border-gray-200 pb-2">
            <button
              onClick={() => setActiveTab('current')}
              className={`px-3 py-2 text-sm font-medium rounded-t-lg transition-colors ${
                activeTab === 'current'
                  ? 'bg-primary-50 text-primary-600 border-b-2 border-primary-600'
                  : 'text-gray-500 hover:text-gray-700'
              }`}
            >
              <Database className="w-4 h-4 inline mr-1" /> Caixa Atual
            </button>
            <button
              onClick={() => { setActiveTab('closed'); refetchClosed(); }}
              className={`px-3 py-2 text-sm font-medium rounded-t-lg transition-colors ${
                activeTab === 'closed'
                  ? 'bg-primary-50 text-primary-600 border-b-2 border-primary-600'
                  : 'text-gray-500 hover:text-gray-700'
              }`}
            >
              <ListFilter className="w-4 h-4 inline mr-1" /> Caixas Fechados
            </button>
            <button
              onClick={() => { setActiveTab('open'); refetchOpen(); }}
              className={`px-3 py-2 text-sm font-medium rounded-t-lg transition-colors ${
                activeTab === 'open'
                  ? 'bg-primary-50 text-primary-600 border-b-2 border-primary-600'
                  : 'text-gray-500 hover:text-gray-700'
              }`}
            >
              <RotateCcw className="w-4 h-4 inline mr-1" /> Caixas Abertos
            </button>
            <button
              onClick={() => { setActiveTab('all-transactions'); refetchAllTx(); }}
              className={`px-3 py-2 text-sm font-medium rounded-t-lg transition-colors ${
                activeTab === 'all-transactions'
                  ? 'bg-primary-50 text-primary-600 border-b-2 border-primary-600'
                  : 'text-gray-500 hover:text-gray-700'
              }`}
            >
              <Receipt className="w-4 h-4 inline mr-1" /> Todas Transações
            </button>
          </div>
        )}

        {activeTab === 'current' && register && (
          <button onClick={() => { setCountedAmount(''); setShowCloseModal(true); }} className="btn-danger">
            <X className="w-4 h-4" /> Fechar Caixa
          </button>
        )}
      </div>

      {/* Tab Content */}
      {activeTab === 'current' && register && (
        <CashRegisterCurrentView
          register={register}
          transactions={transactions}
          txType={txType}
          setTxType={setTxType}
          txAmount={txAmount}
          setTxAmount={setTxAmount}
          txDescription={txDescription}
          setTxDescription={setTxDescription}
          txMutation={txMutation}
          handleTransaction={handleTransaction}
          money={money}
          dateTime={dateTime}
          typeLabels={typeLabels}
        />
      )}

      {isAdmin && activeTab === 'closed' && (
        <CashRegisterListView
          title="Caixas Fechados"
          icon={<ListFilter className="w-5 h-5 text-primary-600" />}
          registers={closedRegisters}
          money={money}
          dateTime={dateTime}
          statusLabels={statusLabels}
          loading={closedLoading}
          emptyMessage="Nenhum caixa fechado encontrado"
        />
      )}

      {isAdmin && activeTab === 'open' && (
        <CashRegisterListView
          title="Caixas Abertos"
          icon={<RotateCcw className="w-5 h-5 text-primary-600" />}
          registers={openRegisters}
          money={money}
          dateTime={dateTime}
          statusLabels={statusLabels}
          loading={openLoading}
          emptyMessage="Nenhum caixa aberto no momento"
          showForceClose={true}
          onForceClose={openForceCloseModal}
        />
      )}

      {isAdmin && activeTab === 'all-transactions' && (
        <AllTransactionsView
          transactions={allTransactions}
          loading={allTxLoading}
          dateTime={dateTime}
          typeLabels={typeLabels}
          money={money}
        />
      )}

      {/* Modals */}
      {showCloseModal && register && (
        <CloseModal
          register={register}
          countedAmount={countedAmount}
          setCountedAmount={setCountedAmount}
          closeMutation={closeMutation}
          handleClose={handleClose}
          setShowCloseModal={setShowCloseModal}
          money={money}
        />
      )}

      {forceCloseId && (
        <ForceCloseModal
          forceCloseId={forceCloseId}
          forceCloseAmount={forceCloseAmount}
          setForceCloseAmount={setForceCloseAmount}
          forceCloseDesc={forceCloseDesc}
          setForceCloseDesc={setForceCloseDesc}
          forceCloseMutation={forceCloseMutation}
          handleForceClose={handleForceClose}
          setForceCloseId={setForceCloseId}
        />
      )}
    </div>
  );
}

// === Sub-components ===

function CashRegisterCurrentView({
  register,
  transactions,
  txType,
  setTxType,
  txAmount,
  setTxAmount,
  txDescription,
  setTxDescription,
  txMutation,
  handleTransaction,
  money,
  dateTime,
  typeLabels,
}: any) {
  return (
    <div className="space-y-6">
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
                    {transactions.map((tx: any) => (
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
    </div>
  );
}

function CashRegisterListView({
  title,
  icon,
  registers,
  money,
  dateTime,
  statusLabels,
  loading,
  emptyMessage,
  showForceClose = false,
  onForceClose,
}: any) {
  return (
    <div className="card">
      <div className="card-header flex items-center gap-2">
        {icon}
        <h2 className="text-lg font-semibold text-gray-900">{title}</h2>
        <span className="text-sm text-gray-500 ml-auto">{registers.length} caixa(s)</span>
      </div>
      <div className="card-body p-0">
        {loading ? (
          <div className="p-12 text-center">
            <div className="animate-spin rounded-full h-8 w-8 border-4 border-primary-500 border-t-transparent mx-auto" />
          </div>
        ) : registers.length === 0 ? (
          <div className="p-12 text-center">
            <Database className="w-12 h-12 text-gray-300 mx-auto mb-2" />
            <p className="text-gray-500">{emptyMessage}</p>
          </div>
        ) : (
          <div className="table-container">
            <table className="table">
              <thead>
                <tr>
                  <th>Operador</th>
                  <th>Abertura</th>
                  <th>Fechamento</th>
                  <th>Abertura (R$)</th>
                  <th>Fechamento (R$)</th>
                  <th>Diferença</th>
                  <th>Status</th>
                  {showForceClose && <th className="w-24">Ação</th>}
                </tr>
              </thead>
              <tbody>
                {registers.map((reg: any) => {
                  const statusInfo = statusLabels[reg.status] || { label: reg.status, icon: null, color: 'badge-secondary' };
                  const diff = reg.final_count !== null && reg.system_calculated !== null
                    ? Number(reg.final_count) - Number(reg.system_calculated)
                    : 0;
                  return (
                    <tr key={reg.id}>
                      <td>{reg.operator_name || '—'}</td>
                      <td>{dateTime(reg.opened_at)}</td>
                      <td>{dateTime(reg.closed_at)}</td>
                      <td className="font-mono">{money(reg.opening_balance)}</td>
                      <td className="font-mono">{reg.final_count !== null ? money(reg.final_count) : '—'}</td>
                      <td className="font-mono">{diff !== 0 ? money(diff) : '—'}</td>
                      <td>
                        <span className={`badge ${statusInfo.color} flex items-center gap-1`}>
                          {statusInfo.icon} {statusInfo.label}
                        </span>
                      </td>
                      {showForceClose && reg.status === 'OPEN' && (
                        <td>
                          <button
                            onClick={() => onForceClose?.(reg.id)}
                            className="btn-danger text-sm px-2 py-1"
                          >
                            Fechar à força
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function AllTransactionsView({
  transactions,
  loading,
  dateTime,
  typeLabels,
  money,
}: any) {
  return (
    <div className="card">
      <div className="card-header flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Receipt className="w-5 h-5 text-primary-600" />
          <h2 className="text-lg font-semibold text-gray-900">Todas as Transações</h2>
        </div>
        <span className="text-sm text-gray-500">{transactions.length} registro(s)</span>
      </div>
      <div className="card-body p-0">
        {loading ? (
          <div className="p-12 text-center">
            <div className="animate-spin rounded-full h-8 w-8 border-4 border-primary-500 border-t-transparent mx-auto" />
          </div>
        ) : transactions.length === 0 ? (
          <div className="p-12 text-center">
            <Receipt className="w-12 h-12 text-gray-300 mx-auto mb-2" />
            <p className="text-gray-500">Nenhuma transação encontrada</p>
          </div>
        ) : (
          <div className="table-container">
            <table className="table">
              <thead>
                <tr>
                  <th>Data</th>
                  <th>Caixa</th>
                  <th>Tipo</th>
                  <th>Descrição</th>
                  <th>Operador</th>
                  <th className="text-right">Valor</th>
                  <th>Status Caixa</th>
                </tr>
              </thead>
              <tbody>
                {transactions.map((tx: any) => (
                  <tr key={tx.id}>
                    <td>{dateTime(tx.date)}</td>
                    <td>{tx.register_id?.slice(0, 8)}...</td>
                    <td><span className="badge badge-info">{typeLabels[tx.type] || tx.type}</span></td>
                    <td>{tx.description}</td>
                    <td>{tx.operator_name || '—'}</td>
                    <td className="text-right font-mono">
                      {tx.type === 'BLEED' || tx.type === 'SALE' ? '-' : '+'} {money(tx.amount)}
                    </td>
                    <td>{tx.register_status || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function CloseModal({
  register,
  countedAmount,
  setCountedAmount,
  closeMutation,
  handleClose,
  setShowCloseModal,
  money,
}: any) {
  return (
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
  );
}

function ForceCloseModal({
  forceCloseId: _forceCloseId,
  forceCloseAmount,
  setForceCloseAmount,
  forceCloseDesc,
  setForceCloseDesc,
  forceCloseMutation,
  handleForceClose,
  setForceCloseId,
}: any) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-md">
        <div className="p-6 border-b border-gray-200 flex items-center justify-between">
          <h2 className="text-xl font-semibold text-gray-900 flex items-center gap-2">
            <AlertTriangle className="w-5 h-5 text-danger-500" /> Fechamento Forçado
          </h2>
          <button onClick={() => setForceCloseId(null)} className="p-2 rounded hover:bg-gray-100">
            <X className="w-5 h-5 text-gray-500" />
          </button>
        </div>
        <form onSubmit={handleForceClose} className="p-6 space-y-4">
          <div className="bg-danger-50 rounded-lg p-4 text-sm space-y-1 border border-danger-200">
            <p className="font-medium text-danger-700">⚠ Fechamento forçado pelo administrador</p>
            <p className="text-danger-600">Esta ação fechará o caixa sem a contagem do operador. Use apenas em situações excepcionais.</p>
          </div>
          <div>
            <label className="label">Valor Contado (R$) <span className="text-danger-500">(opcional)</span></label>
            <input
              type="number"
              step="0.01"
              min="0"
              className="input"
              value={forceCloseAmount}
              onChange={(e) => setForceCloseAmount(e.target.value)}
              placeholder="0,00 (deixe vazio para usar 0)"
            />
          </div>
          <div>
            <label className="label">Motivo / Descrição</label>
            <textarea
              className="input"
              rows={3}
              value={forceCloseDesc}
              onChange={(e) => setForceCloseDesc(e.target.value)}
              placeholder="Ex.: Operador esqueceu de fechar, final de expediente"
            />
          </div>
          <div className="flex justify-end gap-3 pt-4 border-t">
            <button type="button" onClick={() => setForceCloseId(null)} className="btn-secondary">Cancelar</button>
            <button type="submit" className="btn-danger" disabled={forceCloseMutation.isPending}>
              {forceCloseMutation.isPending ? 'Fechando...' : 'Confirmar Fechamento Forçado'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}