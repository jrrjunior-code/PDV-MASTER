import React, { useState, useEffect, useMemo } from 'react';
import { StorageService } from '../services/storageService';
import { CsvService } from '../services/csvService';
import { IProduct, ISale, IFinancialRecord, ICashRegister, ICashTransaction } from '../types';
import { Button, Card, Badge, formatCurrency } from '../components/UI';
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
                    const registers = await StorageService.getClosedRegisters();
                    const allTxs = await StorageService.getAllCashTransactions();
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
                        reportData.length ? renderCashTable() : renderEmpty('CASH_CLOSING')
                    ) : (
                        reportData.length ? renderFinanceTable() : renderEmpty('FINANCIAL_STATEMENT')
                    )}
                </div>
            </Card>
        </div>
    );
};
