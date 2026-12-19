import { useState, useEffect, useCallback } from 'react';
import { apiHelpers } from '../../lib/api';
import type { ICashRegister, IRegisterSummary } from '../../components/pos/types';

type CashRegisterModal = 'NONE' | 'OPEN_BOX' | 'CLOSE_BOX' | 'GENERIC';
type GenericType = 'SANGRIA' | 'SUPRIMENTO';

const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
const toNumber = (value: unknown, fallback = 0) => {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
};

/** Converte o caixa retornado pelo Worker (snake_case) no formato do POS. */
function normalizeRegister(raw: any): ICashRegister | null {
  if (!raw || !raw.id) return null;
  return {
    id: String(raw.id),
    status: raw.status === 'CLOSED' ? 'CLOSED' : raw.status === 'COUNTING' ? 'COUNTING' : 'OPEN',
    openedAt: raw.opened_at ?? raw.openedAt ?? new Date().toISOString(),
    closedAt: raw.closed_at ?? raw.closedAt ?? undefined,
    openingBalance: toNumber(raw.opening_balance ?? raw.openingBalance),
    currentBalance: toNumber(raw.current_balance ?? raw.currentBalance),
    finalCount: raw.final_count ?? raw.finalCount ?? raw.user_counted ?? undefined,
    difference: raw.difference === null || raw.difference === undefined ? undefined : toNumber(raw.difference),
    operatorId: raw.operator_id ?? raw.operatorId ?? '',
    operatorName: raw.operator_name ?? raw.operatorName ?? undefined,
  };
}

/** Transforma { register, transactions, totalSales } no resumo usado pelo POS. */
function buildSummary(data: any, fallbackRegister?: ICashRegister | null): IRegisterSummary {
  const transactions: any[] = Array.isArray(data?.transactions) ? data.transactions : [];
  const sumType = (type: string) =>
    round2(transactions.filter(t => t.type === type).reduce((acc, t) => acc + toNumber(t.amount), 0));
  const register = normalizeRegister(data?.register) ?? fallbackRegister ?? null;
  return {
    opening: register?.openingBalance ?? 0,
    salesCash: sumType('SALE'),
    supply: sumType('SUPPLY'),
    bleed: sumType('BLEED'),
    calculated: register?.currentBalance ?? 0,
    totalSales: toNumber(data?.totalSales),
  };
}

export const useCashRegister = () => {
  const [register, setRegister] = useState<ICashRegister | null>(null);
  const [loadingRegister, setLoadingRegister] = useState(true);
  const [modal, setModal] = useState<CashRegisterModal>('NONE');

  // Form states for modals
  const [openingBalance, setOpeningBalance] = useState('');
  const [genericType, setGenericType] = useState<GenericType>('SUPRIMENTO');
  const [genericValue, setGenericValue] = useState('');
  const [genericNote, setGenericNote] = useState('');

  // Closing register states
  const [closingSummary, setClosingSummary] = useState<IRegisterSummary | null>(null);
  const [closedSummary, setClosedSummary] = useState<IRegisterSummary | null>(null);
  const [closingCount, setClosingCount] = useState('');
  const [closedRegisterData, setClosedRegisterData] = useState<ICashRegister | null>(null);

  const refreshRegister = useCallback(async () => {
    const response = await apiHelpers.getCurrentRegister();
    const next = normalizeRegister(response.data?.register);
    setRegister(next);
    return next;
  }, []);

  // Initial load
  useEffect(() => {
    refreshRegister()
      .catch(() => setRegister(null))
      .finally(() => setLoadingRegister(false));
  }, [refreshRegister]);

  const openRegister = useCallback(async () => {
    const value = parseFloat(openingBalance.replace(',', '.'));
    if (!Number.isFinite(value)) return;
    await apiHelpers.openRegister(value, 'Abertura de caixa');
    await refreshRegister();
    setModal('NONE');
    setOpeningBalance('');
  }, [openingBalance, refreshRegister]);

  const handleGenericAction = useCallback(async () => {
    const value = parseFloat(genericValue.replace(',', '.'));
    if (!Number.isFinite(value) || value <= 0 || !genericNote.trim()) {
      return;
    }

    if (!register) return;

    const type = genericType === 'SUPRIMENTO' ? 'SUPPLY' : 'BLEED';

    await apiHelpers.recordTransaction({
      type,
      amount: value,
      description: genericNote.trim(),
    });

    await refreshRegister();
    setModal('NONE');
    setGenericValue('');
    setGenericNote('');
  }, [genericValue, genericNote, genericType, register, refreshRegister]);

  const openGenericModal = useCallback((type: GenericType) => {
    setGenericType(type);
    setGenericValue('');
    setGenericNote('');
    setModal('GENERIC');
  }, []);

  const closeGenericModal = useCallback(() => {
    setModal('NONE');
  }, []);

  const initiateCloseRegister = useCallback(async () => {
    if (!register) return;
    const response = await apiHelpers.getSummary(register.id);
    if (!response.data) throw new Error('Resumo do caixa indisponível');
    setClosingSummary(buildSummary(response.data, register));
    setClosingCount('');
    setModal('CLOSE_BOX');
  }, [register]);

  const executeCloseRegister = useCallback(async () => {
    if (!register) return null;
    const count = parseFloat(closingCount.replace(',', '.'));
    if (!Number.isFinite(count) || count < 0) {
      return null;
    }
    const response = await apiHelpers.closeRegister(count);
    const closedReg = normalizeRegister(response.data);
    if (closedReg) {
      setClosedSummary(null);
      setClosedRegisterData(closedReg);
      setRegister(null);
      setModal('NONE');
      // Releia o turno encerrado para não imprimir o resumo de uma conferência anterior.
      try {
        const summaryResponse = await apiHelpers.getSummary(closedReg.id);
        setClosedSummary(summaryResponse.data ? buildSummary(summaryResponse.data, closedReg) : null);
      } catch {
        setClosedSummary(null);
      }
    }
    return closedReg;
  }, [closingCount, register]);

  return {
    // State
    register,
    loadingRegister,
    modal,
    openingBalance,
    genericType,
    genericValue,
    genericNote,
    closingSummary,
    closingCount,
    closedRegisterData,
    closedSummary,

    // State Setters
    setModal,
    setOpeningBalance,
    setGenericValue,
    setGenericNote,
    setClosingCount,

    // Actions
    openRegister,
    handleGenericAction,
    openGenericModal,
    closeGenericModal,
    initiateCloseRegister,
    executeCloseRegister,
    closeRegister: initiateCloseRegister,
  };
};
