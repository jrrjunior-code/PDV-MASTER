import { useState, useEffect, useCallback } from 'react';
import { ICashRegister } from '../../types';
import { StorageService } from '../../services/storageService';
import { AuditService } from '../../services/auditService';

type CashRegisterModal = 'NONE' | 'OPEN_BOX' | 'CLOSE_BOX' | 'GENERIC';
type GenericType = 'SANGRIA' | 'SUPRIMENTO';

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
  type Summary = Awaited<ReturnType<typeof StorageService.getRegisterSummary>>;
  const [closingSummary, setClosingSummary] = useState<Summary>(null);
  const [closedSummary, setClosedSummary] = useState<Summary>(null);
  const [closingCount, setClosingCount] = useState('');
  const [closedRegisterData, setClosedRegisterData] = useState<ICashRegister | null>(null);

  // Initial load
  useEffect(() => {
    const loadRegister = async () => {
      const user = StorageService.getCurrentUser();
      if (!user) return;

      try {
        setRegister(await StorageService.getCurrentRegister(user.id));
      } finally {
        setLoadingRegister(false);
      }
    };
    loadRegister();
  }, []);

  const openRegister = useCallback(async () => {
    const value = parseFloat(openingBalance.replace(',', '.'));
    if (isNaN(value)) {
      // Consider returning an error message
      return;
    }

    const user = StorageService.getCurrentUser();
    if (!user) {
      console.error('No user logged in');
      return;
    }

    const newReg = await StorageService.openRegister(value, user.id);
    setRegister(newReg);
    setModal('NONE');
    setOpeningBalance('');
  }, [openingBalance]);

  const handleGenericAction = useCallback(async () => {
    const value = parseFloat(genericValue.replace(',', '.'));
    if (isNaN(value) || !genericNote) {
      return;
    }

    if (!register) return;

    const type = genericType === 'SUPRIMENTO' ? 'SUPPLY' : 'BLEED';

    await StorageService.addCashTransaction({
      id: crypto.randomUUID(),
      registerId: register.id,
      type: type,
      amount: value,
      description: genericNote,
      date: new Date().toISOString()
    });

    AuditService.log(
      'CASH_OPERATION',
      `${genericType}: ${value.toFixed(2)}. Motivo: ${genericNote}`,
      genericType === 'SANGRIA' ? 'WARNING' : 'INFO'
    );

    const user = StorageService.getCurrentUser();
    if (user) {
      const updatedReg = await StorageService.getCurrentRegister(user.id);
      setRegister(updatedReg);
    }
    setModal('NONE');
    setGenericValue('');
    setGenericNote('');
  }, [genericValue, genericNote, genericType, register]);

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
    const summary = await StorageService.getRegisterSummary(register.id);
    if (!summary) throw new Error('Resumo do caixa indisponível');
    setClosingSummary(summary);
    setClosingCount('');
    setModal('CLOSE_BOX');
  }, [register]);

  const executeCloseRegister = useCallback(async () => {
    if (!register) return null;
    const count = parseFloat(closingCount.replace(',', '.'));
    if (!Number.isFinite(count) || count < 0) {
      // Return error
      return null;
    }
    const closedReg = await StorageService.closeRegister(register.id, count);
    if (closedReg) {
      setClosedSummary(null);
      setClosedRegisterData(closedReg);
      setRegister(null);
      setModal('NONE');
      // Releia o turno encerrado para não imprimir o resumo de uma conferência anterior.
      setClosedSummary(await StorageService.getRegisterSummary(register.id));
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

