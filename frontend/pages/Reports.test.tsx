import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { Reports } from './Reports';

vi.mock('../services/storageService', () => ({
    StorageService: {
        getSalesByPeriod: vi.fn(),
        getProducts: vi.fn(),
        getClosedRegisters: vi.fn(),
        getOpenRegisters: vi.fn(),
        forceCloseRegister: vi.fn(),
        getAllCashTransactions: vi.fn(),
        getFinancialRecords: vi.fn(),
        getFinancialRecordsByPeriod: vi.fn(),
        getSaleById: vi.fn(),
    },
}));

import { StorageService } from '../services/storageService';

const sales: any[] = [
    { id: 's1', date: '2026-11-08T10:00:00Z', items: [], total: 42.5, subtotal: 45, discount: 2.5, paymentMethod: 'CASH' as const, item_count: 2, operatorName: 'Maria', customerName: 'João' },
    { id: 's2', date: '2026-11-08T11:00:00Z', items: [], total: 15.0, subtotal: 15, discount: 0, paymentMethod: 'PIX' as const, item_count: 1, operatorName: 'Maria', customerName: null },
];

const products: any[] = [
    { id: 'p1', code: '001', name: 'Coca Cola 2L', price: 10, cost: 6, stock: 100, unit: 'UN' as const },
    { id: 'p2', code: '002', name: 'Arroz 5kg', price: 25, cost: 15, stock: 50, unit: 'UN' as const },
];

const registers: any[] = [
    { id: 'r1', closedAt: '2026-11-07T18:00:00Z', currentBalance: 1200, finalCount: 1200, difference: 0 },
];

const finance: any[] = [
    { id: 'f1', type: 'INCOME', description: 'Vendas', amount: 1000, category: 'Vendas', date: '2026-11-08T10:00:00Z', status: 'PAID' as const },
];

describe('Relatórios Gerenciais — tela profissional', () => {
    let printSpy: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        printSpy = vi.fn();
        vi.stubGlobal('print', printSpy);
        vi.mocked(StorageService.getSalesByPeriod).mockResolvedValue(sales);
        vi.mocked(StorageService.getProducts).mockResolvedValue(products);
        vi.mocked(StorageService.getClosedRegisters).mockResolvedValue(registers);
        vi.mocked(StorageService.getOpenRegisters).mockResolvedValue([]);
        vi.mocked(StorageService.getAllCashTransactions).mockResolvedValue([]);
        vi.mocked(StorageService.getFinancialRecords).mockResolvedValue(finance);
        vi.mocked(StorageService.getFinancialRecordsByPeriod).mockResolvedValue(finance);
        vi.mocked(StorageService.getSaleById).mockResolvedValue(sales[0]);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.resetAllMocks();
    });

    it('renderiza o cabeçalho com título e filtros de data', async () => {
        render(<Reports />);

        expect(await screen.findByText('Relatórios Gerenciais')).toBeInTheDocument();
        expect(screen.getByLabelText(/data inicial/i)).toBeInTheDocument();
        expect(screen.getByLabelText(/data final/i)).toBeInTheDocument();
    });

    it('renderiza cards de KPI com o total vendido formatado', async () => {
        render(<Reports />);

        await screen.findByText('Relatórios Gerenciais');
        await waitFor(() => expect(screen.getByText(/57,50/)).toBeInTheDocument());
    });

    it('lista vendas com operador e botão Cupom; clique dispara reimpressão', async () => {
        render(<Reports />);

        await screen.findByText('Relatórios Gerenciais');

        const operators = screen.getAllByText('Maria');
        expect(operators.length).toBeGreaterThan(0);

        const cupomButtons = screen.getAllByRole('button', { name: /cupom/i });
        expect(cupomButtons.length).toBeGreaterThan(0);
        fireEvent.click(cupomButtons[0]);

        await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1));
        expect(StorageService.getSaleById).toHaveBeenCalled();
    });

    it('renderiza o relatório de estoque com nomes de produtos', async () => {
        render(<Reports />);

        fireEvent.click(screen.getByText(/posição de estoque/i));

        expect(await screen.findByText('Coca Cola 2L')).toBeInTheDocument();
        expect(screen.getByText('Arroz 5kg')).toBeInTheDocument();
    });

    it('renderiza o relatório financeiro com receitas', async () => {
        render(<Reports />);

        fireEvent.click(screen.getByText(/extrato financeiro/i));

        expect(await screen.findByText('Vendas')).toBeInTheDocument();
        expect(screen.getByText(/receitas/i)).toBeInTheDocument();
    });

    it('renderiza o relatório de caixa', async () => {
        render(<Reports />);

        fireEvent.click(screen.getByText(/fechamentos de caixa/i));

        expect(await screen.findByText(/fechamento/i)).toBeInTheDocument();
    });

    it('chama window.print ao clicar em Imprimir', async () => {
        render(<Reports />);

        await screen.findByText('Relatórios Gerenciais');

        const printButton = screen.getByText(/imprimir/i);
        fireEvent.click(printButton);

        await waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1));
    });

    it('lista caixas abertos e força o fechamento pelo administrador', async () => {
        vi.mocked(StorageService.getOpenRegisters).mockResolvedValueOnce([
            {
                id: 'r2', status: 'OPEN', operatorId: 'op', operatorName: 'Joao',
                openedAt: '2026-11-20T06:26:07Z', openingBalance: 100, currentBalance: 102.9,
            },
        ] as any);
        vi.mocked(StorageService.forceCloseRegister).mockResolvedValueOnce({ id: 'r2', status: 'CLOSED' } as any);

        render(<Reports />);
        fireEvent.click(screen.getByText(/fechamentos de caixa/i));

        expect(await screen.findByText('Joao')).toBeInTheDocument();
        expect(screen.getByRole('columnheader', { name: /saldo do sistema/i })).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Fechar caixa' }));
        expect(screen.getByText('Fechamento forçado')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Forçar fechamento' }));

        await waitFor(() => expect(StorageService.forceCloseRegister).toHaveBeenCalledWith('r2'));
        expect(await screen.findByText(/Caixa de Joao encerrado com o saldo do sistema/i)).toBeInTheDocument();
    });

    it('mostra empty state quando não há dados', async () => {
        vi.mocked(StorageService.getSalesByPeriod).mockResolvedValue([]);

        render(<Reports />);

        await screen.findByText('Relatórios Gerenciais');
        await waitFor(() => expect(screen.getByText(/não há vendas/i)).toBeInTheDocument());
    });
});
