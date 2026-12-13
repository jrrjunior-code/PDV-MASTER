import React, { useState, useEffect, useMemo } from 'react';
import { StorageService } from '../services/storageService';
import { CsvService } from '../services/csvService';
import { IProduct, ISale, IFinancialRecord, ICashRegister, ICashTransaction } from '../types';
import { Button, Card, Badge, formatCurrency, ModalOverlay } from '../components/UI';
import {
    Printer, FileSpreadsheet, Filter, Calendar, DollarSign, Package, BarChart2, Coins, Receipt,
    TrendingUp, TrendingDown, ShoppingCart, Users, AlertCircle, CheckCircle2, Info
} from 'lucide-react';
import { printReceiptForSale } from '../utils/receiptHtml';
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend } from 'recharts';

type ReportType = 'CASH_CLOSING' | 'SALES' | 'STOCK_POSITION' | 'FINANCIAL_STATEMENT';

const REPORTS_LIST = [
    { id: 'SALES', label: 'Vendas por Período', icon: <DollarSign size={20} />, hint: 'Vendas' },
    { id: 'STOCK_POSITION', label: 'Posição de Estoque', icon: <Package size={20} />, hint: 'Estoque' },
    { id: 'CASH_CLOSING', label: 'Fechamentos de Caixa', icon: <Coins size={20} />, hint: 'Caixa' },
    { id: 'FINANCIAL_STATEMENT', label: 'Extrato Financeiro', icon: <BarChart2 size={20} />, hint: 'Financeiro' },
] as const;

const fmt = (val: any) => {
    const n = Number(val);
    if (isNaN(n)) return '0,00';
    return new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
};

const fmtDate = (iso: string) => {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '—';
    return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
};

const paymentLabel = (p: any) => {
    const map: Record<string, string> = {
        CASH: 'Dinheiro', PIX: 'PIX', CARD: 'Cartão', CREDIT: 'Crédito', DEBIT: 'Débito', CREDIT_CARD: 'Cartão'
    };
    return map[p] || p || '—';
};

interface Props {
    showAlert?: (message: string, title?: string, type?: 'info' | 'error' | 'success') => void;
}

export const Reports: React.FC<Props> = ({ showAlert }) => {
    const [activeReport, setActiveReport] = useState<ReportType>('SALES');
    const [startDate, setStartDate] = useState(() => new Date(new Date().setDate(1)).toISOString().split('T')[0]);
    const [endDate, setEndDate] = useState(() => new Date().toISOString().split('T')[0]);
    const [reportData, setReportData] = useState<any[]>([]);
    const [summary, setSummary] = useState<any>({});
    const [loading, setLoading] = useState(false);
    const [openRegisters, setOpenRegisters] = useState<ICashRegister[]>([]);
    const [forceCloseTarget, setForceCloseTarget] = useState<ICashRegister | null>(null);
    const [forceClosing, setForceClosing] = useState(false);
    const [actionNotice, setActionNotice] = useState('');

    const sales = useMemo(() => reportData.filter((r) => r.items || r.paymentMethod || r.total !== undefined) as ISale[], [reportData]);
    const kpis = useMemo(() => {
        if (activeReport === 'SALES') {
            const total = sales.reduce((a, s) => a + (Number(s.total) || 0), 0);
            const count = sales.length;
            const discounts = sales.reduce((a, s) => a + (Number(s.discount) || 0), 0);
            return [
                { label: 'Total Vendido', value: fmt(total), icon: <DollarSign size={22} />, trend: '+100%' },
                { label: 'Vendas', value: String(count), icon: <ShoppingCart size={22} /> },
                { label: 'Ticket Médio', value: fmt(count ? total / Math.max(1, count) : 0), icon: <TrendingUp size={22} /> },
                { label: 'Descontos', value: fmt(discounts), icon: <TrendingDown size={22} /> },
            ];
        }
        if (activeReport === 'STOCK_POSITION') {
            const products = reportData as IProduct[];
            const costValue = products.reduce((a, p) => a + (Number(p.cost) * Number(p.stock || 0)), 0);
            const saleValue = products.reduce((a, p) => a + (Number(p.price) * Number(p.stock || 0)), 0);
            return [
                { label: 'Valor de Custo', value: fmt(costValue), icon: <Package size={22} /> },
                { label: 'Valor de Venda', value: fmt(saleValue), icon: <TrendingUp size={22} /> },
                { label: 'Produtos', value: String(products.length), icon: <Package size={22} /> },
            ];
        }
        if (activeReport === 'FINANCIAL_STATEMENT') {
            const records = reportData as IFinancialRecord[];
            const income = records.filter((r) => r.type === 'INCOME').reduce((a, r) => a + Number(r.amount), 0);
            const expense = records.filter((r) => r.type === 'EXPENSE').reduce((a, r) => a + Number(r.amount), 0);
            return [
                { label: 'Receitas', value: fmt(income), icon: <TrendingUp size={22} />, trend: 'in' },
                { label: 'Despesas', value: fmt(expense), icon: <TrendingDown size={22} />, trend: 'out' },
                { label: 'Saldo', value: fmt(income - expense), icon: <DollarSign size={22} /> },
            ];
        }
        return [];
    }, [reportData, activeReport]);

    const generateReport = async () => {
        setLoading(true);
        try {
            switch (activeReport) {
                case 'SALES': {
                    const start = new Date(startDate);
                    start.setHours(0, 0, 0, 0);
                    const end = new Date(endDate);
                    end.setHours(23, 59, 59, 999);
                    const data = await StorageService.getSalesByPeriod(start.toISOString(), end.toISOString());
                    setReportData(data);
                    setSummary({ total: data.reduce((a, s) => a + Number(s.total || 0), 0), count: data.length });
                    break;
                }
                case 'STOCK_POSITION': {
                    const data = await StorageService.getProducts();
                    setReportData(data);
                    setSummary({
                        costValue: data.reduce((a: number, p) => a + (Number(p.cost) * Number(p.stock || 0)), 0),
                        saleValue: data.reduce((a: number, p) => a + (Number(p.price) * Number(p.stock || 0)), 0),
                        itemCount: data.length,
                    });
                    break;
                }
                case 'CASH_CLOSING': {
                    const [registers, allTxs, open] = await Promise.all([
                        StorageService.getClosedRegisters(),
                        StorageService.getAllCashTransactions(),
                        StorageService.getOpenRegisters(),
                    ]);
                    setOpenRegisters(open || []);
                    const data = registers.map((r: any) => {
                        const txs = (allTxs as ICashTransaction[]).filter((tx) => tx.registerId === r.id);
                        const salesTotal = txs.filter((t) => t.type === 'SALE').reduce((a: number, t) => a + Number(t.amount), 0);
                        return { ...r, sales: salesTotal };
                    });
                    setReportData(data);
                    setSummary({ total: data.reduce((a: any, r: any) => a + Number(r.sales || 0), 0) });
                    break;
                }
                case 'FINANCIAL_STATEMENT': {
                    const records = await StorageService.getFinancialRecordsByPeriod(startDate, endDate);
                    setReportData(records);
                    setSummary({
                        income: records.filter((r) => r.type === 'INCOME').reduce((a, r) => a + Number(r.amount), 0),
                        expense: records.filter((r) => r.type === 'EXPENSE').reduce((a, r) => a + Number(r.amount), 0),
                    });
                    break;
                }
            }
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        generateReport();
    }, [activeReport, startDate, endDate]);

    const handleForceClose = async () => {
        if (!forceCloseTarget) return;
        const operator = forceCloseTarget.operatorName || 'operador';
        setForceClosing(true);
        setActionNotice('');
        try {
            const closed = await StorageService.forceCloseRegister(forceCloseTarget.id);
            if (!closed) {
                setActionNotice('Não foi possível fechar o caixa selecionado.');
                return;
            }
            setForceCloseTarget(null);
            setActionNotice(`Caixa de ${operator} encerrado com o saldo do sistema.`);
            await generateReport();
        } catch (error) {
            setActionNotice(error instanceof Error ? error.message : 'Falha no fechamento forçado do caixa.');
        } finally {
            setForceClosing(false);
        }
    };

    const handlePrint = () => { window.print(); };

    const handlePrintReceipt = async (saleId: string) => {
        const sale = await StorageService.getSaleById(saleId);
        if (!sale) {
            showAlert?.('Não foi possível carregar a venda para reimpressão.', 'Cupom', 'error');
            return;
        }
        printReceiptForSale(sale);
    };

    const handleExport = () => {
        const filename = `relatorio_${activeReport.toLowerCase()}_${new Date().toISOString().split('T')[0]}`;
        let headers: { label: string; key: string }[] = [];
        switch (activeReport) {
            case 'SALES':
                headers = [
                    { label: 'ID', key: 'id' }, { label: 'Data', key: 'date' }, { label: 'Total', key: 'total' },
                    { label: 'Pagamento', key: 'paymentMethod' }
                ];
                break;
            case 'STOCK_POSITION':
                headers = [
                    { label: 'Código', key: 'code' }, { label: 'Nome', key: 'name' }, { label: 'Estoque', key: 'stock' },
                    { label: 'Custo', key: 'cost' }, { label: 'Venda', key: 'price' }
                ];
                break;
            case 'FINANCIAL_STATEMENT':
                headers = [
                    { label: 'Data', key: 'date' }, { label: 'Descrição', key: 'description' }, { label: 'Tipo', key: 'type' }, { label: 'Valor', key: 'amount' }
                ];
                break;
            default:
                return;
        }
        CsvService.exportToCsv(reportData, headers, filename);
    };

    const emptyMessages: Record<string, string> = {
        SALES: 'Não há vendas no período selecionado.',
        STOCK_POSITION: 'Não há produtos cadastrados.',
        CASH_CLOSING: 'Não há fechamentos de caixa registrados.',
        FINANCIAL_STATEMENT: 'Não há lançamentos financeiros no período selecionado.',
    };

    const renderLoading = () => (
        <div className="flex items-center justify-center py-20">
            <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-blue-600"></div>
        </div>
    );

    const renderEmpty = (report: ReportType) => (
        <div className="flex flex-col items-center justify-center py-16 text-center">
            <AlertCircle size={40} className="text-slate-300 mb-4" />
            <p className="text-slate-500 font-medium">{emptyMessages[report]}</p>
        </div>
    );

    const renderSalesTable = () => (
        <div className="overflow-x-auto">
            <table className="w-full text-sm text-left text-slate-600">
                <thead className="text-xs text-slate-500 uppercase bg-slate-100">
                    <tr>
                        <th className="px-4 py-2 text-left">Data</th>
                        <th className="px-4 py-2 text-left">Itens</th>
                        <th className="px-4 py-2 text-right">Total</th>
                        <th className="px-4 py-2 text-right">Pagamento</th>
                        <th className="px-4 py-2 text-right">Operador</th>
                        <th className="px-4 py-2 text-right">Cupom</th>
                    </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                    {sales.map((sale) => (
                        <tr key={sale.id} className="hover:bg-slate-50">
                            <td className="px-4 py-2">{fmtDate(sale.date)}</td>
                            <td className="px-4 py-2">{sale.items?.length || 0}</td>
                            <td className="px-4 py-2 text-right font-bold text-slate-800">{formatCurrency(sale.total)}</td>
                            <td className="px-4 py-2 text-right"><Badge color={sale.paymentMethod === 'CASH' ? 'bg-emerald-100 text-emerald-700' : 'bg-blue-100 text-blue-700'}>{paymentLabel(sale.paymentMethod)}</Badge></td>
                            <td className="px-4 py-2 text-right">{sale.operatorName || '—'}</td>
                            <td className="px-4 py-2 text-right">
                                <button onClick={() => handlePrintReceipt(sale.id)} title="Reimprimir cupom da venda" className="inline-flex items-center gap-1 px-2 py-1 text-xs rounded-md text-blue-700 hover:bg-blue-50">
                                    <Receipt size={14} /> Cupom
                                </button>
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );

    const renderStockTable = () => (
        <div className="overflow-x-auto">
            <table className="w-full text-sm text-left text-slate-600">
                <thead className="text-xs text-slate-500 uppercase bg-slate-100">
                    <tr>
                        <th className="px-4 py-2 text-left">Produto</th>
                        <th className="px-4 py-2 text-right">Estoque</th>
                        <th className="px-4 py-2 text-right">Vl. Custo</th>
                        <th className="px-4 py-2 text-right">Vl. Venda</th>
                    </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                    {(reportData as IProduct[]).map((p) => (
                        <tr key={p.id} className="hover:bg-slate-50">
                            <td className="px-4 py-2 font-medium">{p.name}</td>
                            <td className="px-4 py-2 text-right font-bold">{p.stock} {p.unit}</td>
                            <td className="px-4 py-2 text-right">{formatCurrency(Number(p.stock) * Number(p.cost))}</td>
                            <td className="px-4 py-2 text-right">{formatCurrency(Number(p.stock) * Number(p.price))}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );

    const renderCashTable = () => (
        <div className="overflow-x-auto">
            <table className="w-full text-sm text-left text-slate-600">
                <thead className="text-xs text-slate-500 uppercase bg-slate-100">
                    <tr>
                        <th className="px-4 py-2 text-left">Fechamento</th>
                        <th className="px-4 py-2 text-right">Sistema</th>
                        <th className="px-4 py-2 text-right">Contado</th>
                        <th className="px-4 py-2 text-right">Diferença</th>
                    </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                    {(reportData as any[]).map((r) => (
                        <tr key={r.id} className="hover:bg-slate-50">
                            <td className="px-4 py-2">{fmtDate(r.closedAt)}</td>
                            <td className="px-4 py-2 text-right">{formatCurrency(r.currentBalance)}</td>
                            <td className="px-4 py-2 text-right">{formatCurrency(r.finalCount)}</td>
                            <td className={`px-4 py-2 text-right font-bold ${Number(r.difference) === 0 ? 'text-slate-600' : 'text-red-600'}`}>{formatCurrency(r.difference)}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );

    const renderOpenRegisters = () => (
        <div className="mt-8 border-t border-slate-100 pt-6">
            <div className="flex items-center justify-between gap-3 mb-3">
                <h3 className="text-xs font-black uppercase tracking-[0.2em] text-slate-500">Caixas abertos</h3>
                <Badge color={openRegisters.length ? 'bg-amber-100 text-amber-700' : 'bg-slate-100 text-slate-500'}>
                    {openRegisters.length ? `${openRegisters.length} em aberto` : 'Nenhum'}
                </Badge>
            </div>
            {actionNotice && (
                <p role="status" className="mb-3 rounded-2xl bg-blue-50 px-4 py-2 text-sm font-medium text-blue-900">{actionNotice}</p>
            )}
            {openRegisters.length === 0 ? (
                <p className="text-sm text-slate-500 font-medium">Nenhum caixa aberto no momento.</p>
            ) : (
                <>
                    <p className="text-xs text-slate-400 font-medium mb-3">
                        O fechamento forçado encerra o turno usando o saldo do sistema como valor contado (diferença zerada).
                    </p>
                    <div className="overflow-x-auto rounded-2xl border border-amber-200 bg-amber-50/40">
                        <table className="w-full text-sm text-left text-slate-600">
                            <thead className="text-xs text-slate-500 uppercase bg-amber-100/60">
                                <tr>
                                    <th className="px-4 py-2 text-left">Operador</th>
                                    <th className="px-4 py-2 text-left">Abertura</th>
                                    <th className="px-4 py-2 text-right">Fundo</th>
                                    <th className="px-4 py-2 text-right">Saldo do sistema</th>
                                    <th className="px-4 py-2 text-right">Ação</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-amber-100">
                                {openRegisters.map((register) => (
                                    <tr key={register.id} className="hover:bg-amber-50">
                                        <td className="px-4 py-2 font-bold text-slate-800">{register.operatorName || '—'}</td>
                                        <td className="px-4 py-2">{fmtDate(register.openedAt)}</td>
                                        <td className="px-4 py-2 text-right">{formatCurrency(register.openingBalance)}</td>
                                        <td className="px-4 py-2 text-right font-bold">{formatCurrency(register.currentBalance)}</td>
                                        <td className="px-4 py-2 text-right">
                                            <button
                                                onClick={() => { setActionNotice(''); setForceCloseTarget(register); }}
                                                className="px-3 py-1.5 rounded-xl bg-red-600 text-white text-[10px] font-black uppercase tracking-widest hover:bg-red-700 transition-colors"
                                            >
                                                Fechar caixa
                                            </button>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </>
            )}

            {forceCloseTarget && (
                <ModalOverlay label="Fechamento forçado de caixa" onClose={() => setForceCloseTarget(null)}>
                    <div className="bg-white rounded-[2.5rem] w-full max-w-md p-8 shadow-[0_30px_100px_rgba(0,0,0,0.4)] text-center border border-white/20">
                        <h3 className="text-xl font-black text-slate-900 tracking-tight">Fechamento forçado</h3>
                        <p className="text-sm text-slate-500 mt-3 leading-relaxed">
                            Encerrar o caixa de <strong className="text-slate-800">{forceCloseTarget.operatorName || 'operador'}</strong> usando
                            o saldo do sistema (<strong className="text-slate-800">{formatCurrency(forceCloseTarget.currentBalance)}</strong>)
                            como valor contado? A diferença ficará zerada.
                        </p>
                        <div className="mt-6 flex flex-col gap-3">
                            <Button variant="danger" disabled={forceClosing} onClick={handleForceClose} className="w-full py-4">
                                {forceClosing ? 'Encerrando…' : 'Forçar fechamento'}
                            </Button>
                            <Button variant="ghost" disabled={forceClosing} onClick={() => setForceCloseTarget(null)} className="w-full py-3">
                                Cancelar
                            </Button>
                        </div>
                    </div>
                </ModalOverlay>
            )}
        </div>
    );

    const renderFinanceTable = () => (
        <div className="overflow-x-auto">
            <table className="w-full text-sm text-left text-slate-600">
                <thead className="text-xs text-slate-500 uppercase bg-slate-100">
                    <tr>
                        <th className="px-4 py-2 text-left">Data</th>
                        <th className="px-4 py-2 text-left">Descrição</th>
                        <th className="px-4 py-2 text-left">Tipo</th>
                        <th className="px-4 py-2 text-right">Valor</th>
                    </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                    {(reportData as IFinancialRecord[]).map((r) => (
                        <tr key={r.id} className="hover:bg-slate-50">
                            <td className="px-4 py-2">{fmtDate(r.date)}</td>
                            <td className="px-4 py-2">{r.description}</td>
                            <td className="px-4 py-2"><Badge color={r.type === 'INCOME' ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-700'}>{r.type}</Badge></td>
                            <td className={`px-4 py-2 text-right font-bold ${r.type === 'INCOME' ? 'text-emerald-600' : 'text-red-600'}`}>{formatCurrency(r.amount)}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );

    return (
        <div className="space-y-6 max-w-7xl mx-auto">
            <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
                <div>
                    <h1 className="text-2xl font-black text-slate-800">Relatórios Gerenciais</h1>
                    <p className="text-slate-500 text-sm font-medium">Visão consolidada de vendas, estoque, caixa e finanças</p>
                </div>
                <div className="flex gap-2">
                    <Button variant="secondary" onClick={handlePrint}><Printer size={16} /> Imprimir</Button>
                    <Button variant="secondary" onClick={handleExport}><FileSpreadsheet size={16} /> Exportar CSV</Button>
                </div>
            </div>

            <Card className="p-0 overflow-hidden">
                <div className="p-4 bg-slate-50 border-b border-slate-200 flex flex-wrap justify-between items-center gap-4">
                    <div className="flex items-center gap-2">
                        <Calendar size={18} className="text-slate-500" />
                        <div className="flex items-center gap-2">
                            <label htmlFor="startDate" className="text-xs font-black text-slate-400 uppercase tracking-widest">Data Inicial</label>
                            <input id="startDate" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className="bg-white border-2 border-slate-100 rounded-2xl px-3 py-2 text-sm font-bold text-slate-800 outline-none focus:border-blue-500" />
                            <span className="text-slate-500">até</span>
                            <label htmlFor="endDate" className="text-xs font-black text-slate-400 uppercase tracking-widest">Data Final</label>
                            <input id="endDate" type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} className="bg-white border-2 border-slate-100 rounded-2xl px-3 py-2 text-sm font-bold text-slate-800 outline-none focus:border-blue-500" />
                        </div>
                    </div>
                </div>

                <div className="p-6" id="printable-area">
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
                        {kpis.map((kpi) => (
                            <div key={kpi.label} className="p-4 bg-slate-50 rounded-2xl border border-slate-100 text-center">
                                <div className="flex items-center justify-center gap-2 text-slate-400 mb-2">{kpi.icon}</div>
                                <p className="text-xs font-black text-slate-400 uppercase tracking-widest">{kpi.label}</p>
                                <p className="text-2xl font-black text-slate-800">{kpi.value}</p>
                                {kpi.trend && <p className="text-xs font-bold text-emerald-600">{kpi.trend}</p>}
                            </div>
                        ))}
                    </div>

                    <div className="flex gap-2 mb-6 overflow-x-auto">
                        {REPORTS_LIST.map((r) => (
                            <button
                                key={r.id}
                                onClick={() => setActiveReport(r.id)}
                                className={`flex items-center gap-3 px-4 py-3 rounded-xl font-bold text-sm whitespace-nowrap transition-all ${activeReport === r.id ? 'bg-slate-900 text-white shadow-lg' : 'bg-white text-slate-600 border border-slate-100 hover:bg-slate-50'}`}
                            >
                                {r.icon}
                                {r.label}
                            </button>
                        ))}
                    </div>

                    {loading ? (
                        renderLoading()
                    ) : activeReport === 'SALES' ? (
                        reportData.length ? renderSalesTable() : renderEmpty('SALES')
                    ) : activeReport === 'STOCK_POSITION' ? (
                        reportData.length ? renderStockTable() : renderEmpty('STOCK_POSITION')
                    ) : activeReport === 'CASH_CLOSING' ? (
                        <>
                            {reportData.length ? renderCashTable() : renderEmpty('CASH_CLOSING')}
                            {renderOpenRegisters()}
                        </>
                    ) : (
                        reportData.length ? renderFinanceTable() : renderEmpty('FINANCIAL_STATEMENT')
                    )}
                </div>
            </Card>
        </div>
    );
};
