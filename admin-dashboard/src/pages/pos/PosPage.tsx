import React, { useState, useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import {
    Search, CheckCircle, Home, User, Menu, X, AlertOctagon, TrendingUp, TrendingDown, Lock,
    ChevronRight, Monitor, Printer, Package, Copy, Smartphone, FileText, Calendar, Clock,
    PlusCircle, MinusCircle, Trash2, History, Settings as SettingsIcon, Zap
} from 'lucide-react';
import QRCode from 'qrcode';

import { apiHelpers, Customer, Product } from '../../lib/api';
import {
    enqueueSale,
    flushQueuedSales,
    countQueuedSales,
    listRejectedSales,
    discardRejectedSale,
    isQueueableError,
    type QueuedSale,
} from '../../lib/offlineQueue';
import { useAuth } from '../../contexts/AuthContext';
import {
    IProduct, ICustomer, ISettings, ISale, ISaleItem, ISalePayment
} from '../../components/pos/types';
import { formatCurrency, Button, Input, ConfirmModal, AlertModal, ModalOverlay } from '../../components/pos/UI';
import { useCart } from '../../hooks/pos/useCart';
import { useCashRegister } from '../../hooks/pos/useCashRegister';
import { PaymentDialog } from '../../components/pos/PaymentDialog';
import { CartPanel } from '../../components/pos/CartPanel';

// Modals gerenciados diretamente pelo componente POS
type POSModal = 'NONE' | 'CUSTOMER' | 'PAYMENT' | 'MENU' | 'PIX_WAITING' | 'PRINT_RECEIPT';

const mapProduct = (p: Product): IProduct => ({
    id: p.id,
    code: p.code,
    name: p.name,
    price: Number(p.price),
    cost: Number(p.cost ?? 0),
    stock: Number(p.stock ?? 0),
    unit: p.unit || 'UN',
    barcode: p.barcode,
    description: p.description,
    imageUrl: p.image_url ?? null,
});

const mapCustomer = (c: Customer): ICustomer => ({
    id: c.id,
    name: c.name,
    document: c.document ?? '',
    email: c.email,
    phone: c.phone,
    address: c.address,
});

export const PosPage: React.FC = () => {
    const { user } = useAuth();

    // State that remains in the main component
    const [customers, setCustomers] = useState<ICustomer[]>([]);
    const [documentMatches, setDocumentMatches] = useState<ICustomer[]>([]);
    const [customerSearch, setCustomerSearch] = useState('');
    const [showClosingDetails, setShowClosingDetails] = useState(false);
    const [search, setSearch] = useState('');
    const [suggestions, setSuggestions] = useState<IProduct[]>([]);
    const [isOffline, setIsOffline] = useState(false);
    const [pendingSales, setPendingSales] = useState(0);
    const [rejectedSales, setRejectedSales] = useState<QueuedSale[]>([]);
    const [rejectedModalOpen, setRejectedModalOpen] = useState(false);
    const customerTerm = customerSearch.trim().toLowerCase();
    const documentTerm = customerTerm.replace(/\D/g, '');
    const isDocumentSearch = documentTerm.length >= 3 && /^[\d./\s-]+$/.test(customerTerm);
    const matchingCustomers = isDocumentSearch
        ? documentMatches
        : customerTerm.length >= 2
            ? customers.filter(customer => customer.name.toLowerCase().includes(customerTerm)).slice(0, 10)
            : [];
    const [processing, setProcessing] = useState(false);
    const [selectedCustomer, setSelectedCustomer] = useState<ICustomer | null>(null);
    const [settings, setSettings] = useState<ISettings | null>(null);

    // Custom hooks for complex logic
    const cartControl = useCart();
    const cashRegister = useCashRegister();
    // Turno encerrado nesta sessão: o PDV fica bloqueado até abrir um novo caixa.
    const shiftClosed = !cashRegister.register && !!cashRegister.closedRegisterData;

    // State for modals managed by this component
    const [activeModal, setActiveModal] = useState<POSModal>('NONE');

    // Custom Alert/Confirm States
    const [confirmState, setConfirmState] = useState<{ isOpen: boolean, title: string, message: string, onConfirm: () => void, variant?: 'primary' | 'danger' }>({
        isOpen: false, title: '', message: '', onConfirm: () => { }
    });
    const [alertState, setAlertState] = useState<{ isOpen: boolean, title: string, message: string, type: 'info' | 'error' | 'success' }>({
        isOpen: false, title: '', message: '', type: 'info'
    });

    const showAlert = (message: string, title: string = 'Atenção', type: 'info' | 'error' | 'success' = 'info') => {
        setAlertState({ isOpen: true, message, title, type });
    };

    // UI-specific state
    const [paymentSubView, setPaymentSubView] = useState<'METHODS' | 'CASH'>('METHODS');
    // Data for specific modals
    const [pixData, setPixData] = useState<{ payload: string, img: string } | null>(null);
    const [saleNotice, setSaleNotice] = useState('');
    const [lastSale, setLastSale] = useState<ISale | null>(null);
    const [qrCodeUrl, setQrCodeUrl] = useState<string>('');
    const [receiptType, setReceiptType] = useState<'NFCE' | 'RECIBO'>('RECIBO');
    const [printType, setPrintType] = useState<'SALE' | 'CLOSING'>('SALE');
    const [fiscalLoading, setFiscalLoading] = useState(false);

    const searchInputRef = useRef<HTMLInputElement>(null);
    const [customersLoaded, setCustomersLoaded] = useState(false);

    // Load Initial Data (only settings - required for POS header, PIX, fiscal config)
    useEffect(() => {
        let cancelled = false;
        const loadSettings = async () => {
            try {
                const configRes = await apiHelpers.getPosConfig();
                if (cancelled) return;
                const config = configRes.data;
                setSettings({
                    company: {
                        corporateName: config?.company?.corporateName ?? '',
                        fantasyName: config?.company?.fantasyName ?? '',
                        cnpj: config?.company?.cnpj ?? '',
                        ie: config?.company?.ie ?? '',
                        address: config?.company?.address ?? '',
                        phone: config?.company?.phone ?? '',
                    },
                    fiscal: { environment: config?.fiscal?.environment ?? '2' },
                    payment: {
                        pixKey: config?.payment?.pixKey ?? '',
                        pixKeyType: config?.payment?.pixKeyType ?? '',
                    },
                    appearance: { logoUrl: config?.appearance?.logoUrl ?? null },
                    acbr: { enabled: !!config?.acbr?.enabled },
                });
            } catch (error: any) {
                if (!cancelled) {
                    showAlert(
                        error?.response?.data?.error || error?.message || 'Falha ao carregar configurações do PDV.',
                        'Erro ao carregar',
                        'error'
                    );
                }
            }
        };

        loadSettings();

        const updateOnlineStatus = () => setIsOffline(!navigator.onLine);
        updateOnlineStatus();
        window.addEventListener('online', updateOnlineStatus);
        window.addEventListener('offline', updateOnlineStatus);
        return () => {
            cancelled = true;
            window.removeEventListener('online', updateOnlineStatus);
            window.removeEventListener('offline', updateOnlineStatus);
        };
    }, []);

    // Fila offline: sincroniza vendas pendentes na montagem e ao voltar a conexão.
    useEffect(() => {
        if (!user?.id) return;
        let cancelled = false;
        const syncQueue = async () => {
            if (navigator.onLine) {
                const result = await flushQueuedSales(String(user.id), (payload) => apiHelpers.createSale(payload));
                if (!cancelled && (result.sent > 0 || result.rejected > 0)) {
                    const parts: string[] = [];
                    if (result.sent > 0) parts.push(`${result.sent} venda(s) offline sincronizada(s).`);
                    if (result.rejected > 0) parts.push(`${result.rejected} venda(s) offline rejeitada(s) pela API (verifique estoque/preço).`);
                    setSaleNotice(parts.join(' '));
                }
            }
            if (!cancelled) {
                setPendingSales(await countQueuedSales(String(user.id)));
                setRejectedSales(await listRejectedSales(String(user.id)));
            }
        };
        syncQueue();
        window.addEventListener('online', syncQueue);
        return () => {
            cancelled = true;
            window.removeEventListener('online', syncQueue);
        };
    }, [user?.id]);

    // Focus no campo de busca quando nenhum modal está aberto
    useEffect(() => {
        if (cashRegister.modal === 'NONE' && !shiftClosed) {
            searchInputRef.current?.focus();
        }
    }, [cashRegister.modal, shiftClosed]);

    // Load customers when CUSTOMER modal opens (lazy loading)
    useEffect(() => {
        if (activeModal !== 'CUSTOMER' || customersLoaded) return;
        let cancelled = false;
        const loadCustomers = async () => {
            try {
                const res = await apiHelpers.listCustomers({ limit: 500 });
                if (!cancelled) {
                    setCustomers((res.data?.results ?? []).map(mapCustomer));
                    setCustomersLoaded(true);
                }
            } catch {
                if (!cancelled) setCustomersLoaded(true);
            }
        };
        loadCustomers();
        return () => { cancelled = true; };
    }, [activeModal, customersLoaded]);

    // Document search (CPF/CNPJ) - debounced API call when modal is open
    useEffect(() => {
        if (activeModal !== 'CUSTOMER' || !isDocumentSearch) return;
        let current = true;
        const searchTimer = window.setTimeout(async () => {
            try {
                const response = await apiHelpers.listCustomers({ limit: 10, search: documentTerm });
                if (current) setDocumentMatches((response.data?.results ?? []).map(mapCustomer));
            } catch {
                if (current) setDocumentMatches([]);
            }
        }, 250);
        return () => {
            current = false;
            window.clearTimeout(searchTimer);
        };
    }, [activeModal, documentTerm, isDocumentSearch]);

    // A QR code is only meaningful for a SEFAZ-authorized NFC-e
    const isNfceAuthorized = !!lastSale
        && lastSale.fiscalStatus === 'AUTHORIZED'
        && !!lastSale.accessKey;

    const isDfePrint = receiptType === 'NFCE' && isNfceAuthorized;

    useEffect(() => {
        if (activeModal !== 'PRINT_RECEIPT' || printType !== 'SALE') return;
        if (!lastSale || !isNfceAuthorized) {
            setQrCodeUrl('');
            return;
        }
        const ambiente = settings?.fiscal?.environment || '2';
        const url = `http://www.sefaz.gov.br/nfce/qrcode?p=${lastSale.accessKey}|${ambiente}|1|1|${lastSale.total.toFixed(2).replace('.', '')}|${lastSale.date}`;
        QRCode.toDataURL(url, { width: 150, margin: 0 }).then(setQrCodeUrl);
    }, [activeModal, lastSale, printType, isNfceAuthorized, settings]);

    // --- Actions ---

    const handleInput = (e: React.ChangeEvent<HTMLInputElement>) => {
        setSaleNotice('');
        const val = e.target.value;
        setSearch(val);

        if (val.trim().length >= 2) {
            // Debounced search via API
            clearTimeout((window as any).__posSearchTimer);
            (window as any).__posSearchTimer = window.setTimeout(async () => {
                try {
                    const res = await apiHelpers.searchProducts(val.trim());
                    const matches = (res.data?.results ?? []).slice(0, 6).map(mapProduct);
                    setSuggestions(matches);
                } catch {
                    setSuggestions([]);
                }
            }, 200);
        } else {
            setSuggestions([]);
        }
    };

    const handleSearch = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!search.trim()) return;

        const term = search.trim();
        try {
            // First try exact code/barcode match
            const res = await apiHelpers.searchProducts(term);
            const matches = (res.data?.results ?? []).map(mapProduct);
            
            const exactMatch = matches.find(p => p.code === term || p.barcode === term);
            if (exactMatch) {
                cartControl.addToCart(exactMatch);
                setSearch('');
                setSuggestions([]);
                return;
            }

            if (matches.length === 1) {
                cartControl.addToCart(matches[0]);
                setSearch('');
                setSuggestions([]);
                return;
            }

            const nameMatch = matches.find(p => p.name.toLowerCase().includes(term.toLowerCase()));
            if (nameMatch) {
                cartControl.addToCart(nameMatch);
                setSearch('');
                setSuggestions([]);
                return;
            }

            showAlert('Produto não encontrado!');
        } catch {
            showAlert('Erro ao buscar produto');
        }
        setSearch('');
        setSuggestions([]);
    };

    const handleSelectSuggestion = (product: IProduct) => {
        cartControl.addToCart(product);
        setSearch('');
        setSuggestions([]);
        searchInputRef.current?.focus();
    };

    const handlePixPayment = async () => {
        const pixKey = settings?.payment?.pixKey?.trim();
        if (!pixKey || pixKey.replace(/\D/g, '') === '00000000000000') {
            showAlert('Configure uma chave Pix válida antes de usar essa forma de pagamento.');
            return;
        }
        const txId = crypto.randomUUID().replace(/-/g, '').substring(0, 25);

        try {
            const response = await apiHelpers.getPixQrCode({ amount: cartControl.total, tx_id: txId });
            const payload = response.data?.qrCode;
            if (!payload) {
                showAlert('Erro ao gerar QR Code');
                return;
            }
            const img = await QRCode.toDataURL(payload, { width: 300, margin: 2 });
            setPixData({ payload, img });
            setActiveModal('PIX_WAITING');
        } catch (error: any) {
            showAlert(error?.response?.data?.error || 'Erro ao gerar QR Code');
        }
    };

    const copyPixPayload = () => {
        if (pixData) {
            navigator.clipboard.writeText(pixData.payload);
            showAlert('Código PIX copiado!', 'Sucesso', 'success');
        }
    };

    const finalizeSale = async (method: 'CREDIT' | 'DEBIT' | 'CASH' | 'PIX', cashData?: { paid: number, change: number }, payments?: ISalePayment[]) => {
        if (cartControl.cart.length === 0) return;

        if (!user) {
            showAlert('Usuário não autenticado', 'Erro', 'error');
            return;
        }

        if (!cashRegister.register) {
            showAlert('Caixa não está aberto', 'Erro', 'error');
            return;
        }

        if (processing) return;
        setSaleNotice('');
        setProcessing(true);

        const salePayload = {
            requestId: crypto.randomUUID(),
            registerId: cashRegister.register.id,
            items: cartControl.cart.map(item => ({
                productId: item.id,
                quantity: item.qty,
                price: item.price,
                discount: item.discount ?? 0,
            })),
            discount: cartControl.globalDiscount ?? undefined,
            customerId: selectedCustomer?.id,
            paymentMethod: payments && payments.length > 0 ? payments[0].method : method,
            payments,
            notes: selectedCustomer ? `Cliente: ${selectedCustomer.name}` : undefined,
        };
        const clearAfterOfflineSale = () => {
            cartControl.clearCart();
            setSelectedCustomer(null);
            setActiveModal('NONE');
            setPaymentSubView('METHODS');
            setPixData(null);
            setReceiptType('RECIBO');
        };

        if (isOffline || !navigator.onLine) {
            await enqueueSale(salePayload, String(user.id));
            setPendingSales(await countQueuedSales(String(user.id)));
            setProcessing(false);
            clearAfterOfflineSale();
            setSaleNotice('Sem conexão: venda salva na fila offline e será sincronizada automaticamente.');
            return;
        }

        let saleData: ISale | null = null;
        try {
            const response = await apiHelpers.createSale(salePayload);

            const snapshot = response.data ?? {};
            const sale = snapshot.sale ?? snapshot;
            if (sale?.id) {
                const items: ISaleItem[] = (snapshot.items ?? []).map((item: any) => ({
                    id: item.product_id ?? item.id,
                    code: item.product_code ?? '',
                    name: item.product_name ?? item.name ?? '',
                    unit: item.unit ?? 'UN',
                    price: Number(item.unit_price ?? item.price ?? 0),
                    qty: Number(item.quantity ?? item.qty ?? 0),
                    total: Number(item.total ?? 0),
                    discount: Number(item.discount ?? 0),
                }));
                saleData = {
                    id: String(sale.id),
                    date: sale.date ?? new Date().toISOString(),
                    items,
                    total: Number(sale.total ?? cartControl.total),
                    subtotal: Number(sale.subtotal ?? cartControl.subtotal),
                    discount: Number(sale.discount ?? cartControl.discountTotal),
                    paymentMethod: (sale.payment_method ?? (payments && payments.length > 0 ? payments[0].method : method)) as ISale['paymentMethod'],
                    payments: snapshot.payments ?? payments,
                    fiscalStatus: 'PENDING',
                    operatorId: sale.operator_id ?? user.id,
                    registerId: sale.register_id ?? cashRegister.register.id,
                    customerId: sale.customer_id ?? selectedCustomer?.id,
                    amountPaid: cashData?.paid ?? (payments?.length === 1 && method === 'CASH' ? payments[0].amount : undefined),
                    change: cashData?.change,
                };
            }
        } catch (error: any) {
            if (isQueueableError(error)) {
                await enqueueSale(salePayload, String(user.id));
                setPendingSales(await countQueuedSales(String(user.id)));
                setProcessing(false);
                clearAfterOfflineSale();
                setSaleNotice('Falha de conexão: venda salva na fila offline e será sincronizada automaticamente.');
                return;
            }
            setProcessing(false);
            const message = error?.response?.data?.error || error?.message || 'Falha ao registrar a venda.';
            showAlert(
                `${message}\n\nRecarregue a página para atualizar a tabela de preços antes de tentar novamente.`,
                'Venda não registrada',
                'error'
            );
            return;
        }

        setProcessing(false);
        if (!saleData) {
            showAlert('O servidor não devolveu o comprovante. Confira a venda antes de repetir.', 'Resposta incompleta', 'error');
            return;
        }
        setLastSale(saleData);
        setSaleNotice('Venda registrada.');
        cartControl.clearCart();
        setSelectedCustomer(null);
        setPrintType('SALE');
        setPaymentSubView('METHODS');
        setActiveModal('NONE');
        setPixData(null);
        setReceiptType('RECIBO');
    };

    const handlePrint = () => {
        // Get the preview element content
        const previewElement = document.querySelector('.bg-white.shadow-2xl.w-\\[80mm\\]');
        let globalPrintArea = document.getElementById('printable-area');
        let createdPrintArea = false;
        if (!globalPrintArea) {
            globalPrintArea = document.createElement('div');
            globalPrintArea.id = 'printable-area';
            document.body.appendChild(globalPrintArea);
            createdPrintArea = true;
        }

        if (!previewElement || !globalPrintArea) {
            if (createdPrintArea) globalPrintArea.remove();
            showAlert('Erro ao preparar impressão.', 'Erro', 'error');
            return;
        }

        // Inject content into global print area
        globalPrintArea.innerHTML = previewElement.innerHTML;

        // Trigger print
        window.print();

        // Clear print area after a short delay
        setTimeout(() => {
            globalPrintArea.innerHTML = '';
            if (createdPrintArea) globalPrintArea.remove();
            closePrintModal();
        }, 500);
    };

    const handleEmitirNFCe = async () => {
        if (!lastSale) return;
        setFiscalLoading(true);
        try {
            const response = await apiHelpers.emitNfce(lastSale.id);
            const data = response.data ?? {};
            if (data.success && data.accessKey) {
                setLastSale(current => current?.id === lastSale.id
                    ? { ...current, fiscalStatus: 'AUTHORIZED', accessKey: data.accessKey }
                    : current);
                setReceiptType('NFCE');
                showAlert('NFC-e emitida com sucesso!', 'Sucesso', 'success');
            } else {
                showAlert('Erro ao emitir NFC-e: ' + (data.message || 'Falha na emissão'), 'Erro', 'error');
            }
        } catch (error: any) {
            showAlert('Erro ao emitir NFC-e: ' + (error?.response?.data?.message || error?.message || 'Falha na emissão'), 'Erro', 'error');
        } finally {
            setFiscalLoading(false);
        }
    };

    const closePrintModal = () => {
        setActiveModal('NONE');
        setQrCodeUrl('');
        searchInputRef.current?.focus();
    };

    const handleConfirmCloseRegister = async () => {
        try {
            const closedReg = await cashRegister.executeCloseRegister();
            if (!closedReg) {
                showAlert('Informe o valor contado na gaveta.');
                return;
            }
            // O turno terminou: o PDV não pode continuar "aberto" com o
            // carrinho anterior nem recebendo novos itens.
            cartControl.clearCart();
            setSelectedCustomer(null);
            setSearch('');
            setSuggestions([]);
            setActiveModal('NONE');
            setSaleNotice('Caixa encerrado.');
        } catch (error) {
            showAlert(error instanceof Error ? error.message : 'Falha ao fechar o caixa.', 'Erro', 'error');
        }
    };

    const handleCancelItem = () => {
        if (cartControl.cart.length > 0) {
            const itemToRemove = cartControl.cart[cartControl.cart.length - 1];
            setConfirmState({
                isOpen: true,
                title: 'Cancelar Item',
                message: `Deseja remover o item "${itemToRemove.name}" do carrinho?`,
                variant: 'danger',
                onConfirm: () => {
                    cartControl.removeLastItem();
                }
            });
        }
    };

    // Keyboard Shortcuts
    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if (shiftClosed || cashRegister.modal !== 'NONE' || activeModal !== 'NONE' || confirmState.isOpen || alertState.isOpen) return;

            switch (e.key) {
                case 'F1':
                    e.preventDefault();
                    searchInputRef.current?.focus();
                    break;
                case 'F2':
                    e.preventDefault();
                    setCustomerSearch('');
                    setDocumentMatches([]);
                    setActiveModal('CUSTOMER');
                    break;
                case 'F5':
                    e.preventDefault();
                    if (cashRegister.register && cartControl.cart.length > 0 && cartControl.total > 0) {
                        setPaymentSubView('METHODS');
                        setActiveModal('PAYMENT');
                    }
                    break;
                case 'F8':
                    e.preventDefault();
                    handleCancelItem();
                    break;
                case 'F9':
                    e.preventDefault();
                    if (cashRegister.register && cartControl.cart.length > 0 && cartControl.total > 0) {
                        setPaymentSubView('CASH');
                        setActiveModal('PAYMENT');
                    }
                    break;
                case 'F10':
                    e.preventDefault();
                    setActiveModal('MENU');
                    break;
                case 'Escape':
                    e.preventDefault();
                    if (suggestions.length > 0) {
                        setSuggestions([]);
                    } else {
                        searchInputRef.current?.focus();
                    }
                    break;
                default:
                    break;
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [activeModal, cashRegister.modal, cashRegister.register, cartControl.cart.length, cartControl.total, suggestions, confirmState.isOpen, alertState.isOpen, paymentSubView, shiftClosed]);

    const lastItem = cartControl.cart[cartControl.cart.length - 1];
    const count = Number(cashRegister.closingCount.replace(',', '.'));
    const validCount = cashRegister.closingCount !== '' && Number.isFinite(count) && count >= 0 && /^\d+([.,]\d{1,2})?$/.test(cashRegister.closingCount);
    const difference = cashRegister.closingSummary && validCount
        ? (Math.round(count * 100) - Math.round(cashRegister.closingSummary.calculated * 100)) / 100 : null;

    // Loading state while settings are being fetched
    if (!settings) {
        return (
            <div className="h-[100dvh] flex items-center justify-center bg-slate-900 text-white">
                <div className="text-center">
                    <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-white mx-auto mb-4"></div>
                    <p>Carregando configurações...</p>
                </div>
            </div>
        );
    }

    return (
        <div className="h-[100dvh] flex flex-col bg-slate-900 text-slate-800 font-sans overflow-hidden">

            <ConfirmModal
                isOpen={confirmState.isOpen}
                onClose={() => setConfirmState(prev => ({ ...prev, isOpen: false }))}
                onConfirm={confirmState.onConfirm}
                title={confirmState.title}
                message={confirmState.message}
                variant={confirmState.variant}
            />

            <AlertModal
                isOpen={alertState.isOpen}
                onClose={() => setAlertState(prev => ({ ...prev, isOpen: false }))}
                title={alertState.title}
                message={alertState.message}
                type={alertState.type}
            />

            {/* TOP BAR */}
            <header className="h-14 bg-gradient-to-r from-blue-950 via-slate-900 to-blue-950 flex items-center justify-between px-6 shrink-0 z-30 shadow-xl border-b border-blue-800/50">
                <div className="flex items-center gap-6">
                    <Link to="/" className="text-blue-300 hover:text-white transition-all transform hover:scale-110 active:scale-95">
                        <Home size={22} />
                    </Link>
                    <div className="h-6 w-[1px] bg-blue-800/50"></div>
                    <div className="flex flex-col">
                        <h1 className="font-black text-xs tracking-[0.2em] text-blue-100 uppercase drop-shadow-sm">
                            {settings?.company?.fantasyName || 'PDV MASTER'}
                        </h1>
                        <span className="text-[9px] text-blue-400 font-bold tracking-wider uppercase">Sistema de Gestão ERP</span>
                    </div>
                </div>
                <div className="flex items-center gap-6">
                    {!cashRegister.loadingRegister && !cashRegister.register && (
                        <Button onClick={() => {
                            cashRegister.setOpeningBalance('');
                            cashRegister.setModal('OPEN_BOX');
                        }}>Abrir Caixa</Button>
                    )}
                    <div className={`hidden md:flex items-center gap-2 px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-widest shadow-inner ${isOffline ? 'bg-red-500/10 text-red-400 border border-red-500/20' : 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'}`}>
                        <div className={`w-2 h-2 rounded-full ${isOffline ? 'bg-red-500 animate-pulse' : 'bg-emerald-500'}`}></div>
                        {isOffline ? 'OFFLINE' : 'SISTEMA ONLINE'}
                        {pendingSales > 0 && <span>• {pendingSales} na fila</span>}
                        {rejectedSales.length > 0 && (
                            <button
                                type="button"
                                onClick={() => setRejectedModalOpen(true)}
                                className="ml-1 underline text-amber-300 hover:text-amber-200"
                            >
                                • {rejectedSales.length} rejeitada(s)
                            </button>
                        )}
                    </div>
                    <div className="hidden lg:flex items-center gap-3 text-[11px] text-blue-200 font-mono bg-blue-900/30 px-3 py-1.5 rounded-lg border border-blue-800/30">
                        <span className="opacity-50">CAIXA:</span>
                        <span className="font-bold text-blue-100">{cashRegister.register?.id.slice(0, 4) || 'FECHADO'}</span>
                        <div className="w-[1px] h-3 bg-blue-800"></div>
                        <span className="opacity-50">OP:</span>
                        <span className="font-bold text-blue-100 uppercase">{user?.role || 'ADMIN'}</span>
                    </div>
                </div>
            </header>

            {saleNotice && <p role="status" className="bg-blue-50 px-6 py-2 text-sm text-blue-900">{saleNotice}</p>}

            {/* MAIN CONTENT SPLIT 50/50 */}
            <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-y-auto md:overflow-hidden">
                {shiftClosed ? (
                    <div className="flex-1 min-h-0 overflow-y-auto bg-slate-900 p-4 sm:p-8 flex items-start sm:items-center justify-center">
                        <div className="w-full max-w-xl bg-white rounded-[2.5rem] p-6 sm:p-10 shadow-[0_30px_100px_rgba(0,0,0,0.45)] text-center animate-scaleIn">
                            <div className="mx-auto mb-5 w-16 h-16 rounded-3xl bg-slate-900 text-white flex items-center justify-center shadow-lg">
                                <Lock size={30} />
                            </div>
                            <h2 className="text-2xl font-black text-slate-900 tracking-tight">Caixa encerrado</h2>
                            <p className="text-sm text-slate-500 font-medium mt-2">Abra um novo caixa para voltar a registrar vendas.</p>

                            {cashRegister.closedSummary && (
                                <dl className="mt-6 divide-y divide-slate-100 rounded-3xl bg-slate-50 px-4 text-sm">
                                    <div className="flex justify-between py-2">
                                        <dt className="text-slate-500 font-bold">Fundo de abertura</dt>
                                        <dd className="font-black">{formatCurrency(cashRegister.closedSummary.opening)}</dd>
                                    </div>
                                    <div className="flex justify-between py-2 text-emerald-700">
                                        <dt className="font-bold">Vendas em dinheiro</dt>
                                        <dd className="font-black">{formatCurrency(cashRegister.closedSummary.salesCash)}</dd>
                                    </div>
                                    <div className="flex justify-between py-2">
                                        <dt className="text-slate-500 font-bold">Saldo esperado</dt>
                                        <dd className="font-black">{formatCurrency(cashRegister.closedSummary.calculated)}</dd>
                                    </div>
                                    {cashRegister.closedRegisterData && (
                                        <>
                                            <div className="flex justify-between py-2">
                                                <dt className="text-slate-500 font-bold">Saldo físico (gaveta)</dt>
                                                <dd className="font-black">{formatCurrency(cashRegister.closedRegisterData.finalCount ?? 0)}</dd>
                                            </div>
                                            <div className={`flex justify-between py-2 ${cashRegister.closedRegisterData.difference === 0 ? 'text-emerald-700' : 'text-red-700'}`}>
                                                <dt className="font-bold">Diferença</dt>
                                                <dd className="font-black">{formatCurrency(cashRegister.closedRegisterData.difference ?? 0)}</dd>
                                            </div>
                                        </>
                                    )}
                                </dl>
                            )}

                            <div className="mt-8 flex flex-col gap-3">
                                <Button
                                    onClick={() => {
                                        cashRegister.setOpeningBalance('');
                                        cashRegister.setModal('OPEN_BOX');
                                    }}
                                    className="w-full py-4 text-base"
                                >
                                    Abrir novo caixa
                                </Button>
                                {cashRegister.closedRegisterData && (
                                    <Button
                                        variant="ghost"
                                        onClick={() => {
                                            setPrintType('CLOSING');
                                            setActiveModal('PRINT_RECEIPT');
                                        }}
                                        className="w-full py-3"
                                    >
                                        Comprovante de fechamento
                                    </Button>
                                )}
                                <button
                                    onClick={() => { window.location.href = '/'; }}
                                    className="py-2 text-xs font-black uppercase tracking-widest text-slate-500 hover:text-slate-900 transition-colors"
                                >
                                    Sair do PDV
                                </button>
                            </div>
                        </div>
                    </div>
                ) : (
                    <>
                <CartPanel
                    cart={cartControl.cart}
                    cartEndRef={cartControl.cartEndRef}
                    logoUrl={settings?.appearance?.logoUrl ?? undefined}
                    subtotal={cartControl.subtotal}
                    discountTotal={cartControl.discountTotal}
                    globalDiscount={cartControl.globalDiscount}
                    onGlobalDiscount={cartControl.setGlobalDiscount}
                    onItemDiscount={cartControl.applyItemDiscount}
                />

                {/* RIGHT: INFO PANEL (50%) */}
                <div className="w-full shrink-0 md:w-1/2 flex flex-col bg-slate-50 relative border-l border-slate-300">

                    {/* 1. TOP BAR */}
                    <div className="h-16 bg-white/80 backdrop-blur-md border-b border-slate-200 flex items-center justify-between px-3 sm:px-8 z-10 shadow-sm shrink-0">
                        <div className="flex items-center gap-4">
                            <div className={`p-3 rounded-2xl shadow-sm transition-all duration-300 ${selectedCustomer ? 'bg-blue-600 text-white rotate-3' : 'bg-slate-100 text-slate-400'}`}>
                                <User size={24} />
                            </div>
                            <div>
                                <p className="text-[10px] font-black uppercase text-slate-400 tracking-[0.15em] mb-0.5">Cliente Identificado</p>
                                <p className={`font-black text-sm sm:text-xl leading-none truncate max-w-[38vw] sm:max-w-[250px] transition-colors ${selectedCustomer ? 'text-slate-800' : 'text-slate-300'}`}>
                                    {selectedCustomer ? selectedCustomer.name : 'CONSUMIDOR FINAL'}
                                </p>
                            </div>
                        </div>
                        <button
                            onClick={() => { setCustomerSearch(''); setDocumentMatches([]); setActiveModal('CUSTOMER'); }}
                            className="group flex items-center gap-2 px-2 sm:px-5 py-2.5 bg-slate-900 hover:bg-blue-600 text-white rounded-xl text-xs font-black uppercase tracking-widest transition-all shadow-lg hover:shadow-blue-200 active:scale-95"
                        >
                            <span>Trocar</span>
                            <span className="bg-white/20 px-1.5 py-0.5 rounded text-[10px] group-hover:bg-white/30">F2</span>
                        </button>
                    </div>

                    {/* 2. MIDDLE: HERO LAST ITEM */}
                    <div className="hidden md:flex flex-1 flex-col justify-center items-center p-6 z-10 relative overflow-hidden bg-gradient-to-b from-slate-50 to-white">
                        {/* Decorative Background Elements */}
                        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[500px] h-[500px] bg-blue-50 rounded-full blur-[100px] opacity-50 pointer-events-none"></div>

                        <p className="text-blue-600 font-black uppercase tracking-[0.3em] text-[9px] mb-4 flex items-center gap-3 self-center bg-blue-50 px-4 py-1.5 rounded-full border border-blue-100 shadow-sm">
                            <Monitor size={14} className="animate-pulse" /> Último Registro
                        </p>

                        {lastItem ? (
                            <div className="animate-slideInRight w-full max-w-2xl text-center relative z-10">
                                <h1 className="text-3xl md:text-4xl font-black text-slate-900 leading-tight mb-4 drop-shadow-sm uppercase break-words line-clamp-2 py-2 px-4 tracking-tight">
                                    {lastItem.name}
                                </h1>
                                <div className="flex items-center justify-center gap-8 border-t border-slate-100 pt-6">
                                    <div className="text-center">
                                        <p className="text-slate-400 text-[9px] font-black uppercase tracking-[0.2em] mb-1">Unitário</p>
                                        <p className="text-2xl font-bold text-slate-500">{formatCurrency(lastItem.price)}</p>
                                    </div>
                                    <div className="w-[1px] h-10 bg-slate-100"></div>
                                    <div className="text-center">
                                        <p className="text-blue-400 text-[9px] font-black uppercase tracking-[0.2em] mb-1">Total Item</p>
                                        <p className="text-5xl font-black text-blue-600 tracking-tighter drop-shadow-md">{formatCurrency(lastItem.total)}</p>
                                    </div>
                                </div>
                            </div>
                        ) : (
                            <div className="text-center opacity-10 select-none">
                                <h1 className="text-6xl md:text-[8rem] font-black text-slate-900 uppercase tracking-tighter leading-none">LIVRE</h1>
                                <p className="text-xl font-bold tracking-[1em] mt-2">AGUARDANDO PRODUTO</p>
                            </div>
                        )}
                    </div>

                    {/* 3. SEARCH BAR INTEGRATED */}
                    <div className="px-3 pb-3 md:px-6 md:pb-6 pt-2 z-40 shrink-0 w-full max-w-5xl mx-auto">
                        <form onSubmit={handleSearch} className="relative group">
                            <div className="absolute inset-y-0 left-0 pl-6 flex items-center pointer-events-none">
                                <Search className="text-blue-500 group-focus-within:text-blue-600 transition-colors" size={24} />
                            </div>
                            <input
                                ref={searchInputRef}
                                value={search}
                                onChange={handleInput}
                                className="block w-full pl-14 pr-6 py-3 md:py-4 border-2 border-slate-200 rounded-2xl leading-5 bg-white placeholder-slate-300 focus:outline-none focus:border-blue-500 focus:ring-8 focus:ring-blue-500/10 text-base md:text-xl font-black transition-all shadow-2xl group-hover:border-slate-300"
                                placeholder="Digitar código ou nome (F1)"
                                autoComplete="off"
                            />
                            <div className="absolute inset-y-0 right-0 pr-6 flex items-center">
                                <kbd className="hidden sm:inline-flex items-center gap-1 bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 text-xs font-black text-slate-400 shadow-sm uppercase tracking-tighter">
                                    Enter <ChevronRight size={12} />
                                </kbd>
                            </div>

                            {suggestions.length > 0 && (
                                <div className="absolute top-full md:top-auto md:bottom-full left-0 w-full md:mb-4 bg-white/95 backdrop-blur-xl rounded-2xl shadow-[0_20px_50px_rgba(0,0,0,0.2)] border border-slate-200 overflow-hidden z-50 animate-fadeInUp origin-bottom">
                                    <div className="bg-slate-900 px-6 py-3 text-[10px] font-black text-white uppercase flex justify-between tracking-widest">
                                        <span>Produtos Sugeridos</span>
                                        <span className="opacity-50">Selecione para adicionar</span>
                                    </div>
                                    <div className="max-h-48 md:max-h-[400px] overflow-y-auto custom-scrollbar">
                                        {suggestions.map((p, idx) => (
                                            <button
                                                key={p.id}
                                                type="button"
                                                onClick={() => handleSelectSuggestion(p)}
                                                className={`w-full text-left px-6 py-4 border-b border-slate-100 last:border-0 hover:bg-blue-50 hover:pl-8 transition-all duration-300 group flex justify-between items-center ${idx === 0 ? 'bg-blue-50/30' : ''}`}
                                            >
                                                <div className="flex items-center gap-4">
                                                    <div className="w-12 h-12 bg-slate-100 rounded-xl flex items-center justify-center text-slate-400 group-hover:bg-white group-hover:text-blue-600 group-hover:shadow-md transition-all duration-300">
                                                        <Package size={24} />
                                                    </div>
                                                    <div>
                                                        <p className="font-black text-slate-800 text-lg leading-tight group-hover:text-blue-700">{p.name}</p>
                                                        <p className="text-xs text-slate-400 font-mono mt-1 tracking-wider">{p.code}</p>
                                                    </div>
                                                </div>
                                                <div className="text-right">
                                                    <p className="font-black text-slate-900 text-xl group-hover:text-blue-600">{formatCurrency(p.price)}</p>
                                                </div>
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            )}
                        </form>
                    </div>

                    {/* 4. BOTTOM: TOTAL & PAY */}
                    <div className="bg-slate-900 p-3 sm:p-6 z-20 text-white shadow-[0_-10px_40px_rgba(0,0,0,0.3)] shrink-0 border-t border-white/5">
                        <div className="flex justify-between items-center mb-4">
                            <div className="flex flex-col">
                                <span className="text-blue-400 font-black uppercase tracking-[0.3em] text-[9px] mb-1">Total a Pagar</span>
                                <span className="text-slate-500 text-[10px] font-bold uppercase tracking-widest">{cartControl.cart.length} Itens no carrinho</span>
                            </div>
                            <div className="text-3xl sm:text-5xl font-black tracking-tighter text-white drop-shadow-2xl">
                                {formatCurrency(cartControl.total)}
                            </div>
                        </div>
                        <button
                            disabled={!cashRegister.register || cartControl.total <= 0}
                            onClick={() => {
                                setPaymentSubView('METHODS');
                                setActiveModal('PAYMENT');
                            }}
                            className="w-full py-3 md:py-4 bg-emerald-500 hover:bg-emerald-400 disabled:opacity-20 disabled:grayscale disabled:cursor-not-allowed text-white text-base sm:text-2xl font-black uppercase tracking-widest rounded-2xl shadow-[0_10px_30px_rgba(16,185,129,0.3)] transition-all transform hover:-translate-y-1 active:scale-[0.98] flex items-center justify-center gap-4 group"
                        >
                            <span>Finalizar Venda</span>
                            <div className="flex items-center gap-2">
                                <span className="bg-white/20 px-2 py-1 rounded text-[10px] group-hover:bg-white/30 transition-colors">F5</span>
                                <ChevronRight size={24} strokeWidth={3} className="group-hover:translate-x-1 transition-transform" />
                            </div>
                        </button>
                    </div>
                </div>
                    </>
                )}
            </div>

            {/* FOOTER SHORTCUTS */}
            {!shiftClosed && (
            <div className="bg-slate-900 border-t border-white/5 grid grid-cols-4 md:grid-cols-7 text-[9px] uppercase font-black text-slate-400 xl:tracking-[0.2em] shrink-0">
{[
                    { k: 'F1', l: 'Busca' }, { k: 'F2', l: 'Cliente' }, { k: 'F5', l: 'Pagamento' },
                    { k: 'F9', l: 'Dinheiro' }, { k: 'F8', l: 'Cancela Item' }, { k: 'F10', l: 'Menu' }, { k: 'ESC', l: 'Voltar' }
                ].map(s => (
                    <button
                        key={s.k}
                        className="flex flex-col xl:flex-row items-center justify-center gap-1 xl:gap-3 py-1 xl:py-2 min-h-11 hover:text-white whitespace-nowrap group"
                        onClick={() => {
                            const key = s.k === 'ESC' ? 'Escape' : s.k;
                            window.dispatchEvent(new KeyboardEvent('keydown', { key }));
                        }}
                    >
                        <span className="bg-white/10 border border-white/10 px-2 py-0.5 rounded-lg text-blue-400 font-black shadow-lg group-hover:bg-blue-600 group-hover:text-white transition-colors">{s.k}</span>
                        <span className="group-hover:translate-x-1 transition-transform">{s.l}</span>
                    </button>
                ))
                }
            </div>
            )}


            {/* --- MODALS --- */}

            {/* OPEN REGISTER MODAL */}
            {
                cashRegister.modal === 'OPEN_BOX' && (
                    <ModalOverlay label="Abertura de Caixa" onClose={() => cashRegister.setModal('NONE')}>
                        <div className="bg-white rounded-[2.5rem] w-full max-w-xl shadow-[0_30px_100px_rgba(0,0,0,0.4)] animate-scaleIn overflow-hidden border border-white/20">
                            <div className="bg-slate-50/50 p-4 sm:p-6 border-b border-slate-100 flex justify-between items-center">
                                <div className="flex items-center gap-5">
                                    <div className="hidden sm:block p-4 bg-blue-600 rounded-3xl text-white shadow-lg shadow-blue-200 rotate-3"><Lock size={28} /></div>
                                    <div>
                                        <h2 className="text-2xl font-black text-slate-900 tracking-tight">Abertura de Caixa</h2>
                                        <p className="text-xs text-slate-400 font-bold uppercase tracking-widest mt-1">Inicie seu turno de trabalho</p>
                                    </div>
                                </div>
                                <div className="hidden sm:block text-right">
                                    <p className="text-sm font-black text-slate-700 flex items-center justify-end gap-2"><Calendar size={16} className="text-blue-500" /> {new Date().toLocaleDateString()}</p>
                                    <p className="text-xs text-slate-400 font-bold flex items-center justify-end gap-2 mt-1"><Clock size={14} /> {new Date().toLocaleTimeString().slice(0, 5)}</p>
                                </div>
                            </div>
                            <div className="p-4 sm:p-6">
                                <div className="mb-12">
                                    <label className="block text-slate-400 font-black mb-4 text-[10px] uppercase tracking-[0.3em] text-center">Informe o Fundo de Troco (R$)</label>
                                    <div className="relative max-w-xs mx-auto">
                                        <input
                                            data-initial-focus
                                            type="number" min="0" step="0.01" inputMode="decimal"
                                            value={cashRegister.openingBalance}
                                            onChange={e => cashRegister.setOpeningBalance(e.target.value)}
                                            className="w-full text-center text-3xl py-6 font-black border-none bg-slate-50 focus:ring-0 text-slate-900 rounded-[2rem] shadow-inner placeholder-slate-200"
                                            placeholder="0,00"
                                        />
                                        <div className="absolute -bottom-2 left-1/2 -translate-x-1/2 w-24 h-1 bg-blue-500 rounded-full shadow-[0_0_15px_rgba(59,130,246,0.5)]"></div>
                                    </div>
                                </div>
                                <button
                                    onClick={cashRegister.openRegister}
                                    className="w-full py-4 text-base font-black shadow-2xl bg-slate-900 hover:bg-blue-600 text-white rounded-3xl transition-all transform hover:-translate-y-1 active:scale-95 uppercase tracking-widest"
                                >
                                    Confirmar Abertura
                                </button>
                                <div className="mt-8 text-center">
                                    <button onClick={() => cashRegister.setModal('NONE')} className="text-slate-500 hover:text-blue-600 text-xs font-bold">Cancelar abertura</button>
                                </div>
                            </div>
                        </div>
                    </ModalOverlay>
                )
            }

            {/* CLOSE REGISTER MODAL */}
            {
                cashRegister.modal === 'CLOSE_BOX' && cashRegister.closingSummary && (
                    <ModalOverlay label="Fechamento de Caixa" onClose={() => cashRegister.setModal('NONE')}>
                        <div className="bg-white rounded-[3rem] w-full max-w-xl shadow-[0_50px_150px_rgba(0,0,0,0.5)] animate-scaleIn overflow-hidden border border-white/20">
                            <div className="bg-slate-50/50 p-4 sm:p-6 border-b border-slate-100 flex justify-between items-center">
                                <div className="flex items-center gap-5">
                                    <div className="hidden sm:block p-4 bg-red-600 rounded-3xl text-white shadow-lg shadow-red-200 rotate-3"><AlertOctagon size={28} /></div>
                                    <div>
                                        <h2 className="text-lg sm:text-2xl font-black text-slate-900 tracking-tight">Fechamento de Caixa</h2>
                                        <p className="text-xs text-slate-400 font-bold uppercase tracking-widest mt-1">Encerramento do turno</p>
                                    </div>
                                </div>
                                <button onClick={() => cashRegister.setModal('NONE')} className="p-3 hover:bg-white rounded-2xl transition-colors text-slate-400 hover:text-slate-900 shadow-sm">
                                    <X size={24} />
                                </button>
                            </div>
                            <div className="p-4 sm:p-6">
                                <button type="button" onClick={() => setShowClosingDetails(previous => !previous)}
                                    aria-expanded={showClosingDetails} className="mb-4 text-sm font-bold text-blue-700">
                                    {showClosingDetails ? 'Ocultar resumo do caixa' : 'Consultar resumo do caixa'}
                                </button>
                                {showClosingDetails && (
                                    <div className="space-y-1 mb-4">
                                        <div className="flex justify-between items-center bg-slate-50 p-2 rounded-2xl border border-slate-100">
                                            <span className="text-slate-500 font-bold uppercase text-[10px] tracking-widest">Fundo de Abertura</span>
                                            <span className="font-black text-lg">{formatCurrency(cashRegister.closingSummary.opening)}</span>
                                        </div>
                                        <div className="flex justify-between items-center bg-emerald-50/50 p-2 rounded-2xl border border-emerald-100 text-emerald-700">
                                            <span className="flex items-center gap-2 font-bold uppercase text-[10px] tracking-widest"><TrendingUp size={14} /> Vendas em Dinheiro</span>
                                            <span className="font-black text-lg">+ {formatCurrency(cashRegister.closingSummary.salesCash)}</span>
                                        </div>
                                        <div className="flex justify-between items-center bg-blue-50/50 p-2 rounded-2xl border border-blue-100 text-blue-700">
                                            <span className="flex items-center gap-2 font-bold uppercase text-[10px] tracking-widest"><TrendingUp size={14} /> Suprimentos</span>
                                            <span className="font-black text-lg">+ {formatCurrency(cashRegister.closingSummary.supply)}</span>
                                        </div>
                                        <div className="flex justify-between items-center bg-red-50/50 p-2 rounded-2xl border border-red-100 text-red-700">
                                            <span className="flex items-center gap-2 font-bold uppercase text-[10px] tracking-widest"><TrendingDown size={14} /> Sangrias</span>
                                            <span className="font-black text-lg">- {formatCurrency(cashRegister.closingSummary.bleed)}</span>
                                        </div>
                                        <p className="flex justify-between font-bold">Saldo esperado <span>{formatCurrency(cashRegister.closingSummary.calculated)}</span></p>
                                    </div>

                                )}
                                <div className="bg-slate-900 p-4 rounded-[2rem] mb-4 shadow-2xl">
                                    <label className="block text-blue-400 font-black mb-4 text-[10px] uppercase tracking-[0.3em] text-center">Conferência Física (Gaveta)</label>
                                    <div className="relative max-w-xs mx-auto">
                                        <input
                                            data-initial-focus
                                            type="number" min="0" step="0.01" inputMode="decimal"
                                            value={cashRegister.closingCount}
                                            onChange={e => cashRegister.setClosingCount(e.target.value)}
                                            className="w-full text-center text-3xl py-4 font-black border-none bg-white/5 focus:ring-0 text-white rounded-2xl placeholder-white/10"
                                            placeholder="0,00"
                                        />
                                        <div className="absolute -bottom-2 left-1/2 -translate-x-1/2 w-24 h-1 bg-blue-500 rounded-full shadow-lg"></div>
                                    </div>
                                    {showClosingDetails && difference !== null && (
                                        <div className={`text-center mt-3 font-bold ${difference === 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                                            Diferença: {formatCurrency(difference)}
                                        </div>
                                    )}
                                </div>

                                <button
                                    disabled={!validCount} onClick={() => setConfirmState({ isOpen: true, title: 'Fechar Caixa', message: 'Deseja realmente fechar o caixa agora?', variant: 'danger', onConfirm: handleConfirmCloseRegister })}
                                    className="w-full py-4 text-base font-black shadow-2xl bg-red-600 hover:bg-red-700 text-white rounded-3xl transition-all transform hover:-translate-y-1 active:scale-95 uppercase tracking-widest"
                                >
                                    Confirmar Fechamento
                                </button>
                            </div>
                        </div>
                    </ModalOverlay>
                )
            }

            {/* PRINT RECEIPT MODAL */}
            {
                activeModal === 'PRINT_RECEIPT' && ((lastSale && printType === 'SALE') || (cashRegister.closedRegisterData && printType === 'CLOSING')) && (
                    <ModalOverlay label="Comprovante" onClose={closePrintModal}>
                        <div className="bg-white rounded-[3rem] w-full max-w-5xl flex flex-col md:flex-row shadow-[0_50px_150px_rgba(0,0,0,0.5)] overflow-hidden animate-scaleIn border border-white/20">
                            <div className="w-full md:w-1/2 bg-slate-100 p-3 sm:p-6 flex items-start justify-center shadow-inner">
                                <div className="bg-white shadow-2xl w-[80mm] max-w-full min-h-[120mm] p-6 text-[10px] font-mono leading-tight text-slate-800 border-t-8 border-slate-900">
                                    {printType === 'SALE' && lastSale ? (
                                        <>
                                            <div className="text-center mb-4">
                                                <h2 className="font-black text-sm uppercase tracking-tighter">{settings?.company?.fantasyName || 'PDV MASTER'}</h2>
                                                <p className="text-[8px]">{settings?.company?.corporateName || ''}</p>
                                                <p className="text-[8px]">{settings?.company?.address || ''}</p>
                                                <p className="text-[8px]">CNPJ: {settings?.company?.cnpj || ''}  IE: {settings?.company?.ie || ''}</p>
                                                <div className="border-b border-dashed border-slate-300 my-3"></div>
                                                <h3 className="font-black uppercase mb-1 text-[9px]">{isDfePrint ? 'Documento Auxiliar da Nota Fiscal de Consumidor Eletrônica' : 'CUPOM NÃO FISCAL'}</h3>
                                                {isDfePrint
                                                    ? <p className="text-[7px]">Não permite aproveitamento de crédito de ICMS</p>
                                                    : <p className="text-[7px] font-black uppercase">Documento sem valor fiscal - NFC-e não autorizada pela SEFAZ</p>}
                                            </div>
                                            <table className="w-full mb-4">
                                                <thead><tr className="border-b border-slate-900"><th className="text-left py-1">ITEM</th><th className="text-right py-1">QTD</th><th className="text-right py-1">TOTAL</th></tr></thead>
                                                <tbody>{lastSale.items.map((item, idx) => (<tr key={idx} className="border-b border-slate-100"><td className="py-1 truncate max-w-[35mm] uppercase font-bold">{item.name}</td><td className="text-right py-1">{item.qty}</td><td className="text-right py-1 font-bold">{item.total.toFixed(2)}</td></tr>))}</tbody>
                                            </table>
                                            {lastSale.discount > 0 && <div className="flex justify-between"><span>DESCONTOS</span><span>-{formatCurrency(lastSale.discount)}</span></div>}
                                            <div className="flex justify-between font-black text-sm mb-1"><span>TOTAL R$</span><span>{lastSale.total.toFixed(2).replace('.', ',')}</span></div>
                                            <div className="flex justify-between text-[9px] mb-3"><span>FORMA PGTO</span><span className="font-bold uppercase">{lastSale.payments && lastSale.payments.length > 1 ? 'MÚLTIPLO' : lastSale.paymentMethod}</span></div>
                                            {lastSale.payments && lastSale.payments.length > 1 ? (
                                                lastSale.payments.map((p, idx) => (
                                                    <div key={idx} className="flex justify-between text-[8px] ml-2"><span>{p.method === 'CASH' ? 'Dinheiro' : p.method === 'PIX' ? 'PIX' : p.method === 'CREDIT' ? 'Crédito' : 'Débito'}</span><span>{formatCurrency(p.amount)}</span></div>
                                                ))
                                            ) : lastSale.paymentMethod === 'CASH' ? (<><div className="flex justify-between text-[8px]"><span>RECEBIDO</span><span>{formatCurrency(lastSale.amountPaid || 0)}</span></div><div className="flex justify-between font-black text-[10px] mt-1"><span>TROCO</span><span>{formatCurrency(lastSale.change || 0)}</span></div></>) : null}
                                            <div className="border-b border-dashed border-slate-300 my-4"></div>
                                            <div className="text-center text-[8px]"><p className="font-bold">CONSUMIDOR: {customers.find(c => c.id === lastSale.customerId)?.name || 'NÃO IDENTIFICADO'}</p>{customers.find(c => c.id === lastSale.customerId)?.document && (<p>CPF: {customers.find(c => c.id === lastSale.customerId)?.document}</p>)}</div>
                                            {isDfePrint && qrCodeUrl && (<div className="mt-6 text-center"><p className="mb-2 text-[8px] font-bold">CONSULTA VIA QR CODE</p><div className="flex justify-center mb-3 bg-white p-2 border border-slate-100 inline-block mx-auto"><img src={qrCodeUrl} className="w-28 h-28" alt="QR Code" /></div><p className="break-all text-[7px] mb-2 font-black leading-relaxed">CHAVE DE ACESSO:<br />{lastSale.accessKey?.replace(/(.{4})/g, '$1 ')}</p><p className="text-[7px]">DATA: {new Date(lastSale.date).toLocaleString()}</p></div>)}
                                            <div className="mt-8 text-center border-t border-slate-900 pt-4"><p className="text-[7px] uppercase font-bold">Obrigado pela preferência!</p><p className="mt-2 font-black italic text-[9px] tracking-widest">PDV MASTER ERP</p></div>
                                        </>
                                    ) : (cashRegister.closedRegisterData && (
                                        <>
                                            <div className="text-center mb-6">
                                                <h2 className="font-black text-sm uppercase tracking-widest">Fechamento de Caixa</h2>
                                                <div className="border-b-2 border-slate-900 w-12 mx-auto my-3"></div>
                                                <p className="font-bold">CAIXA: {cashRegister.closedRegisterData.id.slice(0, 8).toUpperCase()}</p>
                                                <p>OPERADOR: {user?.name || 'ADMIN'}</p>
                                            </div>
                                            <div className="space-y-2 text-[9px] mb-8">
                                                <div className="flex justify-between"><span>ABERTURA:</span><span className="font-bold">{new Date(cashRegister.closedRegisterData.openedAt).toLocaleString()}</span></div>
                                                <div className="flex justify-between"><span>FECHAMENTO:</span><span className="font-bold">{new Date(cashRegister.closedRegisterData.closedAt!).toLocaleString()}</span></div>
                                            </div>
                                            <div className="border-b border-slate-900 mb-4"></div>
                                            <div className="space-y-3">
                                                <div className="flex justify-between"><span>(+) FUNDO ABERTURA</span><span className="font-bold">{formatCurrency(cashRegister.closedRegisterData.openingBalance)}</span></div>
                                                    {cashRegister.closedSummary ? <>
                                                    <div className="flex justify-between text-blue-600"><span>TOTAL VENDAS (TODOS OS MEIOS)</span><span>{formatCurrency(cashRegister.closedSummary.totalSales)}</span></div>
                                                    <div className="flex justify-between"><span>(+) VENDAS EM DINHEIRO</span><span>{formatCurrency(cashRegister.closedSummary.salesCash)}</span></div>
                                                    <div className="flex justify-between"><span>(+) SUPRIMENTOS</span><span>{formatCurrency(cashRegister.closedSummary.supply)}</span></div>
                                                    <div className="flex justify-between"><span>(-) SANGRIAS</span><span>{formatCurrency(cashRegister.closedSummary.bleed)}</span></div>
                                                </> : <p>Resumo das vendas indisponível</p>}
                                                <div className="flex justify-between font-black text-xs pt-2 border-t border-slate-200"><span>(=) SALDO SISTEMA</span><span>{formatCurrency(cashRegister.closedRegisterData.currentBalance)}</span></div>
                                                <div className="flex justify-between font-black text-xs"><span>(=) SALDO FÍSICO</span><span>{formatCurrency(cashRegister.closedRegisterData.finalCount || 0)}</span></div>
                                                <div className="flex justify-between font-black text-sm pt-3 border-t-2 border-slate-900"><span>DIFERENÇA</span><span className={(cashRegister.closedRegisterData.difference ?? 0) < 0 ? 'text-red-600' : 'text-emerald-600'}>{formatCurrency(cashRegister.closedRegisterData.difference || 0)}</span></div>
                                            </div>
                                            <div className="mt-6 text-center text-[8px] uppercase font-black border-t border-dashed border-slate-300 pt-8"><p className="mb-4">Assinatura do Responsável</p><p>_______________________________________</p></div>
                                        </>
                                    )
                                    )}
                                </div>
                            </div>
                            <div className="w-full md:w-1/2 p-5 sm:p-8 bg-white flex flex-col justify-between relative overflow-hidden">
                                {/* Decorative Background */}
                                <div className="absolute top-0 left-0 w-96 h-96 bg-emerald-500/5 rounded-full blur-[100px] -ml-48 -mt-48"></div>

                                <div className="relative z-10">
                                    <div className="flex items-center gap-5 mb-4">
                                        <div className="hidden sm:block p-3 bg-emerald-100 text-emerald-600 rounded-[2rem] shadow-lg shadow-emerald-50 animate-bounce">
                                            <CheckCircle size={48} />
                                        </div>
                                        <div>
                                            <h2 className="text-2xl font-black text-slate-900 tracking-tight">{printType === 'SALE' ? 'Venda Concluída!' : 'Caixa Encerrado!'}</h2>
                                            <p className="text-slate-400 font-bold uppercase tracking-widest text-xs mt-1">Operação realizada com sucesso</p>
                                        </div>
                                    </div>

                                    {printType === 'SALE' && (
                                        <div className="space-y-3">
                                            <p className="text-slate-500 font-medium text-lg">Escolha o formato do comprovante:</p>
                                            <div className="grid grid-cols-1 gap-4">
                                                {[
                                                    { id: 'NFCE', title: 'Nota Fiscal (NFC-e)', desc: 'Documento fiscal oficial com QR Code', icon: <FileText size={28} />, color: 'blue' },
                                                    { id: 'RECIBO', title: 'Recibo Simples', desc: 'Comprovante não fiscal para o cliente', icon: <Printer size={28} />, color: 'slate' }
                                                ].map(t => (
                                                    <label key={t.id} className={`flex items-center gap-3 p-3 border-2 rounded-[2rem] cursor-pointer transition-all duration-300 group ${receiptType === t.id ? `border-${t.color}-500 bg-${t.color}-50 shadow-xl shadow-${t.color}-100` : 'border-slate-100 hover:border-slate-200 bg-slate-50/50'}`}>
                                                        <input type="radio" name="receiptType" checked={receiptType === t.id} onChange={() => setReceiptType(t.id as any)} className="hidden" />
                                                        <div className={`p-4 rounded-2xl transition-colors ${receiptType === t.id ? `bg-${t.color}-500 text-white` : 'bg-white text-slate-400 group-hover:text-slate-600'}`}>
                                                            {t.icon}
                                                        </div>
                                                        <div className="flex-1">
                                                            <p className={`font-black text-lg uppercase tracking-tight ${receiptType === t.id ? `text-${t.color}-900` : 'text-slate-700'}`}>{t.title}</p>
                                                            <p className="text-sm text-slate-400 font-medium">{t.desc}</p>
                                                        </div>
                                                        <div className={`w-6 h-6 rounded-full border-2 flex items-center justify-center transition-all ${receiptType === t.id ? `border-${t.color}-500 bg-${t.color}-500` : 'border-slate-300'}`}>
                                                            {receiptType === t.id && <div className="w-2 h-2 bg-white rounded-full"></div>}
                                                        </div>
                                                    </label>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                </div>

                                <div className="space-y-4 relative z-10">
                                    <button
                                        onClick={handlePrint}
                                        className="w-full py-3 bg-slate-900 hover:bg-blue-600 text-white text-base font-black rounded-[2rem] shadow-2xl transition-all transform hover:-translate-y-1 active:scale-95 flex items-center justify-center gap-4 uppercase tracking-widest"
                                    >
                                        <Printer size={28} />
                                        Imprimir {printType === 'SALE' ? (receiptType === 'NFCE' ? 'NFC-e' : 'Recibo') : 'Relatório'}
                                    </button>
                                    {settings?.acbr?.enabled && printType === 'SALE' && (
                                        <button
                                            onClick={handleEmitirNFCe}
                                            disabled={fiscalLoading}
                                            className="w-full py-3 bg-blue-600 hover:bg-blue-700 text-white text-base font-black rounded-[2rem] shadow-2xl transition-all transform hover:-translate-y-1 active:scale-95 flex items-center justify-center gap-4 uppercase tracking-widest"
                                        >
                                            <Zap size={28} />
                                            {fiscalLoading ? 'Emitindo...' : 'Emitir NFC-e (ACBr)'}
                                        </button>
                                    )}
                                    <button
                                        onClick={closePrintModal}
                                        className="w-full py-5 bg-slate-100 hover:bg-slate-200 text-slate-500 font-black rounded-[1.5rem] transition-all uppercase tracking-widest text-xs"
                                    >
                                        {printType === 'SALE' ? 'Pular e Nova Venda (ESC)' : 'Fechar e Sair'}
                                    </button>
                                </div>
                            </div>
                        </div>
                    </ModalOverlay>
                )
            }

            {/* PAYMENT MODAL */}
            {
                activeModal === 'PAYMENT' && (
                    <PaymentDialog total={cartControl.total} count={cartControl.cart.length}
                        customer={selectedCustomer?.name || 'CONSUMIDOR FINAL'} initialView={paymentSubView}
                        processing={processing} onPay={finalizeSale} onPix={handlePixPayment}
                        onClose={() => setActiveModal('NONE')} />
                )
            }

            {/* PIX MODAL (WAITING) */}
            {
                activeModal === 'PIX_WAITING' && pixData && (
                    <ModalOverlay label="PIX" onClose={() => { if (!processing) setActiveModal('PAYMENT'); }}>
                        <div className="bg-white rounded-[3rem] w-full max-w-lg p-5 shadow-[0_50px_150px_rgba(0,0,0,0.5)] animate-scaleIn text-center border border-white/20">
                            <div className="hidden">
                                <div className="p-6 bg-blue-100 text-blue-600 rounded-[2rem] inline-block shadow-lg shadow-blue-50 animate-pulse-subtle">
                                    <Smartphone size={56} />
                                </div>
                            </div>
                            <h2 className="text-3xl font-black text-slate-900 mb-2 tracking-tight">Escaneie o QR Code</h2>
                            <p className="text-slate-400 font-bold uppercase tracking-widest text-[10px] mb-3">Abra o app do seu banco para pagar</p>

                            <div className="bg-white p-2 rounded-[2.5rem] border-2 border-slate-100 inline-block mb-3 shadow-inner">
                                <img src={pixData.img} alt="QR Code Pix" className="w-44 h-44 sm:w-52 sm:h-52" />
                            </div>

                            <div className="mb-3 bg-slate-50 p-2 rounded-3xl border border-slate-100">
                                <p className="text-[10px] font-black text-slate-400 uppercase tracking-[0.2em] mb-2">Valor Total</p>
                                <p className="text-3xl font-black text-blue-600 tracking-tighter">{formatCurrency(cartControl.total)}</p>
                            </div>

                            <div className="space-y-4">
                                <div className="relative group">
                                    <input readOnly value={pixData.payload} className="w-full pl-6 pr-16 py-4 bg-slate-100 rounded-2xl text-[10px] font-mono truncate border-2 border-transparent focus:border-blue-500 transition-all" />
                                    <button aria-label="Copiar código PIX" onClick={copyPixPayload} className="absolute right-3 top-1/2 -translate-y-1/2 p-2.5 bg-white hover:bg-blue-600 hover:text-white rounded-xl shadow-md transition-all active:scale-90">
                                        <Copy size={18} />
                                    </button>
                                </div>
                                <button
                                    disabled={processing} onClick={() => finalizeSale('PIX')}
                                    className="w-full py-3 bg-slate-900 hover:bg-emerald-600 text-white text-sm font-black rounded-[2rem] shadow-2xl transition-all transform hover:-translate-y-1 active:scale-95 uppercase tracking-widest"
                                >
                                    Confirmar recebimento manualmente
                                </button>
                                <button disabled={processing} onClick={() => setActiveModal('PAYMENT')} className="text-slate-400 hover:text-red-500 font-black uppercase tracking-widest text-[10px] transition-colors">
                                    Cancelar Operação
                                </button>
                            </div>
                        </div>
                    </ModalOverlay>
                )
            }

            {/* CUSTOMER MODAL */}
            {
                activeModal === 'CUSTOMER' && (
                    <ModalOverlay label="Identificar Cliente" onClose={() => setActiveModal('NONE')}>
                        <div className="bg-white rounded-[3rem] w-full max-w-2xl p-5 sm:p-10 shadow-[0_50px_150px_rgba(0,0,0,0.5)] animate-scaleIn border border-white/20">
                            <div className="flex items-center gap-5 mb-10">
                                <div className="hidden sm:block p-5 bg-blue-600 text-white rounded-[2rem] shadow-lg shadow-blue-100">
                                    <User size={32} />
                                </div>
                                <div>
                                    <h3 className="text-xl sm:text-3xl font-black text-slate-900 tracking-tight">Identificar Cliente</h3>
                                    <p className="text-slate-400 font-bold uppercase tracking-widest text-[10px] mt-1">Vincule um cliente à venda atual</p>
                                </div>
                            </div>

                            <Input data-initial-focus aria-label="Buscar cliente" placeholder="Buscar cliente por nome ou documento"
                                value={customerSearch} onChange={event => { setDocumentMatches([]); setCustomerSearch(event.target.value); }} />
                            {customerTerm.length >= 2 && matchingCustomers.length === 0 && (
                                <p className="mt-3 text-sm text-slate-500">Nenhum cliente encontrado.</p>
                            )}
                            <div className="max-h-[320px] overflow-y-auto space-y-4 my-5 pr-4 custom-scrollbar">
                                <button
                                    onClick={() => { setSelectedCustomer(null); setActiveModal('NONE'); searchInputRef.current?.focus(); }}
                                    className="w-full text-left p-6 hover:bg-slate-900 hover:text-white rounded-[2rem] border-2 border-slate-100 transition-all duration-300 group flex justify-between items-center"
                                >
                                    <div>
                                        <span className="font-black text-xl uppercase tracking-tight">Consumidor Final</span>
                                        <p className="text-xs opacity-50 font-bold uppercase tracking-widest mt-1">Venda sem identificação</p>
                                    </div>
                                    <div className="w-12 h-12 rounded-2xl bg-slate-100 group-hover:bg-white/20 flex items-center justify-center transition-colors">
                                        <ChevronRight size={24} />
                                    </div>
                                </button>

                                {matchingCustomers.map(c => (
                                    <button
                                        key={c.id}
                                        onClick={() => { setSelectedCustomer(c); setActiveModal('NONE'); searchInputRef.current?.focus(); }}
                                        className="w-full text-left p-6 hover:bg-blue-600 hover:text-white rounded-[2rem] border-2 border-slate-100 transition-all duration-300 group flex justify-between items-center"
                                    >
                                        <div className="flex-1 pr-4">
                                            <span className="font-black text-xl uppercase tracking-tight block group-hover:translate-x-1 transition-transform">{c.name}</span>
                                        </div>
                                        <div className="w-12 h-12 rounded-2xl bg-slate-100 group-hover:bg-white/20 flex items-center justify-center transition-colors">
                                            <ChevronRight size={24} />
                                        </div>
                                    </button>
                                ))}
                            </div>

                            <button
                                onClick={() => setActiveModal('NONE')}
                                className="w-full py-5 bg-slate-100 hover:bg-slate-200 text-slate-500 font-black rounded-[1.5rem] transition-all uppercase tracking-widest text-xs"
                            >
                                Cancelar Operação
                            </button>
                        </div>
                    </ModalOverlay>
                )
            }

            {/* MENU MODAL */}
            {
                activeModal === 'MENU' && (
                    <ModalOverlay label="Menu de Funções" onClose={() => setActiveModal('NONE')}>
                        <div className="bg-white rounded-[3rem] w-full max-w-4xl p-4 sm:p-8 shadow-[0_50px_150px_rgba(0,0,0,0.5)] animate-scaleIn border border-white/20">
                            <div className="flex items-center justify-between mb-5">
                                <div className="flex items-center gap-5">
                                    <div className="hidden sm:block p-5 bg-slate-900 text-white rounded-[2rem] shadow-xl">
                                        <Menu size={32} />
                                    </div>
                                    <div>
                                        <h3 className="text-xl sm:text-3xl font-black text-slate-900 tracking-tight">Menu de Funções</h3>
                                        <p className="text-slate-400 font-bold uppercase tracking-widest text-[10px] mt-1">Acesso rápido às operações do sistema</p>
                                    </div>
                                </div>
                                <button onClick={() => setActiveModal('NONE')} aria-label="Fechar menu" className="p-2 hover:bg-slate-100 rounded-2xl transition-colors text-slate-400 hover:text-slate-900">
                                    <X size={32} />
                                </button>
                            </div>
                            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-4">
                                {[
                                    { label: 'Suprimento', icon: <PlusCircle size={32} />, color: 'emerald', action: () => { setActiveModal('NONE'); cashRegister.openGenericModal('SUPRIMENTO'); } },
                                    { label: 'Sangria', icon: <MinusCircle size={32} />, color: 'red', action: () => { setActiveModal('NONE'); cashRegister.openGenericModal('SANGRIA'); } },
                                    { label: 'Fechar Caixa', icon: <Lock size={32} />, color: 'slate', action: () => { setActiveModal('NONE'); setShowClosingDetails(false); void cashRegister.closeRegister().catch(() => showAlert('Não foi possível consultar os valores do caixa.')); } },
                                    { label: 'Limpar Carrinho', icon: <Trash2 size={32} />, color: 'orange', action: () => { cartControl.clearCart(); setActiveModal('NONE'); } },
                                    { label: 'Último Cupom', icon: <History size={32} />, color: 'blue', action: () => { if (lastSale) { setPrintType('SALE'); setActiveModal('PRINT_RECEIPT'); } else { showAlert('Nenhuma venda realizada nesta sessão.', 'Aviso', 'info'); } } },
                                    ...(cashRegister.closedRegisterData ? [{ label: 'Comprovante de Fechamento', icon: <Printer size={32} />, color: 'blue', action: () => { setPrintType('CLOSING'); setActiveModal('PRINT_RECEIPT'); } }] : []),
                                    { label: 'Configurações', icon: <SettingsIcon size={32} />, color: 'purple', action: () => { window.location.href = '/settings'; } }
                                ].map(item => (
                                    <button
                                        key={item.label}
                                        onClick={item.action}
                                        className="min-w-0 p-2 sm:p-4 bg-slate-50 hover:bg-white border-2 border-transparent hover:border-slate-200 rounded-[2.5rem] flex flex-col items-center justify-center gap-4 transition-all duration-300 group hover:shadow-2xl transform hover:-translate-y-2"
                                    >
                                        <div className={`p-2 sm:p-4 rounded-3xl group-hover:scale-110 transition-transform duration-300 ${item.color === 'emerald' ? 'bg-emerald-50 text-emerald-600' :
                                            item.color === 'red' ? 'bg-red-50 text-red-600' :
                                                item.color === 'slate' ? 'bg-slate-100 text-slate-600' :
                                                    item.color === 'orange' ? 'bg-orange-50 text-orange-600' :
                                                        item.color === 'blue' ? 'bg-blue-50 text-blue-600' :
                                                            'bg-purple-50 text-purple-600'
                                            }`}>
                                            {item.icon}
                                        </div>
                                        <span className="font-black text-xs sm:text-sm break-words max-w-full text-slate-800 uppercase">{item.label}</span>
                                    </button>
                                ))}
                            </div>

                            <div className="bg-slate-900 rounded-[2rem] p-2 flex justify-center text-white">
                                <button onClick={() => { window.location.href = '/'; }} className="px-8 py-4 bg-white/10 hover:bg-red-500 text-white rounded-2xl font-black uppercase tracking-widest text-xs transition-all active:scale-95">
                                    Sair do PDV
                                </button>
                            </div>
                        </div>
                    </ModalOverlay>
                )
            }

            {/* GENERIC CASH MODAL (SANGRIA / SUPRIMENTO) */}
            {
                cashRegister.modal === 'GENERIC' && (
                    <ModalOverlay label={cashRegister.genericType} onClose={cashRegister.closeGenericModal}>
                        <div className="bg-white rounded-[3rem] w-full max-w-xl shadow-[0_50px_150px_rgba(0,0,0,0.5)] animate-scaleIn overflow-hidden border border-white/20">
                            <div className={`p-4 sm:p-8 flex justify-between items-center border-b border-slate-100 ${cashRegister.genericType === 'SUPRIMENTO' ? 'bg-emerald-50/50' : 'bg-red-50/50'}`}>
                                <div className="flex items-center gap-5">
                                    <div className={`hidden sm:block p-4 rounded-3xl text-white shadow-lg rotate-3 ${cashRegister.genericType === 'SUPRIMENTO' ? 'bg-emerald-500 shadow-emerald-100' : 'bg-red-500 shadow-red-100'}`}>
                                        {cashRegister.genericType === 'SUPRIMENTO' ? <PlusCircle size={28} /> : <MinusCircle size={28} />}
                                    </div>
                                    <div>
                                        <h2 className="text-2xl font-black text-slate-900 tracking-tight">{cashRegister.genericType}</h2>
                                        <p className="text-xs text-slate-400 font-bold uppercase tracking-widest mt-1">Movimentação manual de caixa</p>
                                    </div>
                                </div>
                                <button aria-label="Fechar movimentação" onClick={cashRegister.closeGenericModal} className="p-3 hover:bg-white rounded-2xl transition-colors text-slate-400 hover:text-slate-900 shadow-sm">
                                    <X size={24} />
                                </button>
                            </div>

                            <div className="p-5 sm:p-10 space-y-5 sm:space-y-8">
                                <div>
                                    <label className="block text-slate-400 font-black mb-4 text-[10px] uppercase tracking-[0.3em] text-center">Valor da Operação (R$)</label>
                                    <div className="relative max-w-xs mx-auto">
                                        <input
                                            data-initial-focus
                                            type="number"
                                            value={cashRegister.genericValue}
                                            onChange={e => cashRegister.setGenericValue(e.target.value)}
                                            className="w-full text-center text-4xl sm:text-5xl py-4 font-black border-none bg-slate-50 focus:ring-0 text-slate-900 rounded-[2rem] shadow-inner placeholder-slate-200"
                                            placeholder="0,00"
                                        />
                                        <div className={`absolute -bottom-2 left-1/2 -translate-x-1/2 w-24 h-1 rounded-full shadow-lg ${cashRegister.genericType === 'SUPRIMENTO' ? 'bg-emerald-500 shadow-emerald-200' : 'bg-red-500 shadow-red-200'}`}></div>
                                    </div>
                                </div>

                                <div className="space-y-3">
                                    <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest ml-1">Observação / Motivo</label>
                                    <textarea
                                        value={cashRegister.genericNote}
                                        onChange={e => cashRegister.setGenericNote(e.target.value)}
                                        className="w-full bg-slate-50 border-2 border-slate-100 rounded-[1.5rem] p-6 focus:ring-8 focus:ring-blue-500/10 focus:border-blue-500 focus:bg-white outline-none transition-all font-bold text-slate-800 placeholder-slate-300 min-h-[120px] resize-none"
                                        placeholder="Descreva o motivo desta movimentação..."
                                    />
                                </div>

                                <button
                                    onClick={cashRegister.handleGenericAction}
                                    disabled={!cashRegister.genericValue || parseFloat(cashRegister.genericValue) <= 0}
                                    className={`w-full py-4 text-sm sm:text-xl font-black shadow-2xl text-white rounded-3xl transition-all transform hover:-translate-y-1 active:scale-95 uppercase tracking-widest disabled:opacity-20 ${cashRegister.genericType === 'SUPRIMENTO' ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-red-600 hover:bg-red-700'}`}
                                >
                                    Confirmar {cashRegister.genericType}
                                </button>
                            </div>
                        </div>
                    </ModalOverlay>
                )
            }

            {
                rejectedModalOpen && (
                    <ModalOverlay label="Vendas offline rejeitadas" onClose={() => setRejectedModalOpen(false)}>
                        <div className="bg-white rounded-3xl w-full max-w-xl shadow-2xl overflow-hidden">
                            <div className="p-6 border-b border-slate-100 flex items-center justify-between">
                                <div>
                                    <h2 className="text-lg font-black text-slate-900">Vendas offline rejeitadas</h2>
                                    <p className="text-xs text-slate-500 mt-0.5">
                                        Estas vendas foram recusadas pela API (ex.: estoque ou preço alterado) e não bloqueiam o restante da fila.
                                    </p>
                                </div>
                                <button
                                    aria-label="Fechar vendas rejeitadas"
                                    onClick={() => setRejectedModalOpen(false)}
                                    className="p-2 hover:bg-slate-100 rounded-xl text-slate-500"
                                >
                                    <X size={20} />
                                </button>
                            </div>
                            <div className="p-6 space-y-3 max-h-[60vh] overflow-y-auto">
                                {rejectedSales.length === 0 ? (
                                    <p className="text-sm text-slate-500 text-center py-4">Nenhuma venda rejeitada.</p>
                                ) : (
                                    rejectedSales.map((item) => (
                                        <div key={item.requestId} className="border border-amber-200 bg-amber-50/50 rounded-2xl p-4 flex items-start justify-between gap-4">
                                            <div className="min-w-0">
                                                <p className="text-xs font-mono text-slate-500">
                                                    ID {item.requestId.slice(0, 8)} • {new Date(item.queuedAt).toLocaleString('pt-BR')}
                                                </p>
                                                <p className="text-sm font-semibold text-red-700 mt-1 break-words">
                                                    {item.lastError || 'Rejeitada pela API'}
                                                </p>
                                            </div>
                                            <button
                                                type="button"
                                                onClick={async () => {
                                                    await discardRejectedSale(item.requestId);
                                                    const updated = user?.id ? await listRejectedSales(String(user.id)) : [];
                                                    setRejectedSales(updated);
                                                    if (updated.length === 0) setRejectedModalOpen(false);
                                                }}
                                                className="px-3 py-1.5 text-xs font-bold bg-red-600 text-white rounded-xl hover:bg-red-700 shrink-0"
                                            >
                                                Descartar
                                            </button>
                                        </div>
                                    ))
                                )}
                            </div>
                        </div>
                    </ModalOverlay>
                )
            }
        </div>
    );
};
