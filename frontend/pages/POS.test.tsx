import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { POS } from './POS';
import { PaymentDialog } from '../components/pos/PaymentDialog';
import { StorageService } from '../services/storageService';

const product = { id: 'cafe', code: '1234', name: 'Café Especial', price: 15, stock: 873, unit: 'UN' };
const customer = { id: 'cliente', name: 'Maria Duarte', document: '12345678900', email: 'maria@example.test' };

vi.mock('../services/storageService', () => ({
    StorageService: {
        getCurrentUser: () => ({ id: 'operador', name: 'Operador' }),
        getCurrentRegister: vi.fn(),
        getRegisterSummary: async () => ({ opening: 20, salesCash: 15, totalSales: 45, supply: 10, bleed: 5, calculated: 40 }),
        getSettings: async () => ({}),
        getProducts: async () => [product],
        getCustomers: async () => [customer],
        createSale: vi.fn(async sale => sale),
        closeRegister: vi.fn(async () => ({
            id: 'caixa', status: 'CLOSED', operatorId: 'operador',
            openingBalance: 20, currentBalance: 40, finalCount: 40, difference: 0,
            openedAt: '2026-01-01T00:00:00Z', closedAt: '2026-01-01T01:00:00Z',
        })),
    },
}));

describe('Pagamento múltiplo', () => {
    it('bloqueia excesso, recompõe o saldo na remoção e envia parcelas exatas', () => {
        const onPay = vi.fn();
        render(<PaymentDialog total={8.5} count={1} customer="Teste" initialView="METHODS"
            processing={false} onClose={vi.fn()} onPix={vi.fn()} onPay={onPay} />);
        const button = (name: string) => screen.getByRole('button', { name });
        fireEvent.click(button('Múltiplos'));
        const input = screen.getByLabelText(/Valor da parcela/);
        fireEvent.change(input, { target: { value: '8,51' } });
        expect(button('+ Dinheiro')).toBeDisabled();
        fireEvent.change(input, { target: { value: '3,01' } });
        fireEvent.click(button('+ Dinheiro'));
        expect(input).toHaveValue('5,49');
        fireEvent.click(button('+ Cartão Crédito'));
        fireEvent.click(button('Remover parcela 2'));
        expect(button('Confirmar Pagamentos')).toBeDisabled();
        fireEvent.click(button('+ Cartão Débito'));
        fireEvent.click(button('Confirmar Pagamentos'));
        expect(onPay).toHaveBeenCalledWith('CASH', undefined, [
            { method: 'CASH', amount: 3.01 }, { method: 'DEBIT', amount: 5.49 },
        ]);
    });
});

describe('Privacidade na tela de caixa', () => {
    it('cancela a identificação e a movimentação pelo evento nativo do diálogo', async () => {
        vi.mocked(StorageService.getCurrentRegister).mockResolvedValueOnce(null);
        render(<MemoryRouter><POS /></MemoryRouter>);
        await screen.findByPlaceholderText(/Digitar código ou nome/);
        fireEvent.keyDown(window, { key: 'F2' });
        expect(screen.getByRole('textbox', { name: 'Buscar cliente' })).toHaveFocus();
        fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }));
        expect(screen.queryByRole('dialog')).toBeNull();
        fireEvent.keyDown(window, { key: 'F10' });
        fireEvent.click(screen.getByRole('button', { name: 'Sangria' }));
        expect(screen.getByRole('spinbutton')).toHaveFocus();
        fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }));
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('abre o caixa sob solicitação e só mostra clientes após uma busca', async () => {
        vi.mocked(StorageService.getCurrentRegister).mockResolvedValueOnce(null);
        render(<MemoryRouter><POS /></MemoryRouter>);

        const open = await screen.findByRole('button', { name: 'Abrir Caixa' });
        expect(screen.queryByText('Abertura de Caixa')).not.toBeInTheDocument();
        fireEvent.click(open);
        expect(screen.getByText('Abertura de Caixa')).toBeInTheDocument();
        expect(screen.queryByText('Saldo Anterior')).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Cancelar abertura' }));

        fireEvent.keyDown(window, { key: 'F2' });
        expect(screen.queryByText(customer.name)).not.toBeInTheDocument();
        fireEvent.change(screen.getByRole('textbox', { name: 'Buscar cliente' }), { target: { value: 'Maria' } });
        expect(screen.getByText(customer.name)).toBeInTheDocument();
        expect(screen.queryByText(customer.document)).not.toBeInTheDocument();
        expect(screen.queryByText(customer.email)).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Cancelar Operação' }));
        fireEvent.keyDown(window, { key: 'F2' });
        expect(screen.queryByText(customer.name)).not.toBeInTheDocument();
    });

    it('oculta os valores do fechamento até o operador consultar o resumo', async () => {
        vi.mocked(StorageService.getCurrentRegister).mockResolvedValueOnce({
            id: 'caixa', status: 'OPEN', operatorId: 'operador',
            openingBalance: 20, currentBalance: 40, openedAt: '2026-01-01T00:00:00Z',
        });
        render(<MemoryRouter><POS /></MemoryRouter>);

        await screen.findByPlaceholderText(/Digitar código ou nome/);
        fireEvent.keyDown(window, { key: 'F10' });
        fireEvent.click(screen.getByRole('button', { name: 'Fechar Caixa' }));

        const summary = await screen.findByRole('button', { name: 'Consultar resumo do caixa' });
        expect(screen.queryByText('Fundo de Abertura')).not.toBeInTheDocument();
        fireEvent.click(summary);
        expect(screen.getByText('Fundo de Abertura')).toBeInTheDocument();
        fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '38.50' } });
        expect(screen.getByText(/Diferença:/)).toHaveTextContent(/-R\$\s*1,50/);
        fireEvent.click(screen.getByRole('button', { name: 'Ocultar resumo do caixa' }));
        expect(screen.queryByText('Fundo de Abertura')).not.toBeInTheDocument();
    });

    it('bloqueia o PDV depois de fechar o caixa até abrir um novo', async () => {
        HTMLElement.prototype.scrollIntoView = vi.fn();
        vi.mocked(StorageService.getCurrentRegister).mockResolvedValueOnce({
            id: 'caixa', status: 'OPEN', operatorId: 'operador',
            openingBalance: 20, currentBalance: 40, openedAt: '2026-01-01T00:00:00Z',
        });
        render(<MemoryRouter><POS /></MemoryRouter>);

        const search = await screen.findByPlaceholderText(/Digitar código ou nome/);
        fireEvent.change(search, { target: { value: 'Café' } });
        fireEvent.click(screen.getByRole('button', { name: /Café Especial/ }));

        fireEvent.keyDown(window, { key: 'F10' });
        fireEvent.click(screen.getByRole('button', { name: 'Fechar Caixa' }));
        await screen.findByText('Fechamento de Caixa');
        fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '40' } });
        fireEvent.click(screen.getByRole('button', { name: 'Confirmar Fechamento' }));
        fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));

        expect(await screen.findByText('Caixa encerrado')).toBeInTheDocument();
        expect(StorageService.closeRegister).toHaveBeenCalledWith('caixa', 40);
        expect(screen.queryByPlaceholderText(/Digitar código ou nome/)).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Finalizar Venda/ })).not.toBeInTheDocument();
        expect(screen.queryByText('Café Especial')).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Abrir novo caixa' }));
        expect(screen.getByText('Abertura de Caixa')).toBeInTheDocument();
    });

    it('aplica descontos decimais, confere o troco e limpa o próximo carrinho', async () => {
        HTMLElement.prototype.scrollIntoView = vi.fn();
        vi.mocked(StorageService.getCurrentRegister).mockResolvedValueOnce({
            id: 'caixa', status: 'OPEN', operatorId: 'operador',
            openingBalance: 100, currentBalance: 100, openedAt: '2026-01-01T00:00:00Z',
        });
        render(<MemoryRouter><POS /></MemoryRouter>);
        const search = await screen.findByPlaceholderText(/Digitar código ou nome/);
        const add = () => {
            fireEvent.change(search, { target: { value: 'Café' } });
            fireEvent.click(screen.getByRole('button', { name: /Café Especial/ }));
        };
        add();
        fireEvent.change(screen.getByLabelText(/Desconto em Café/), { target: { value: '2,50' } });
        fireEvent.click(screen.getByLabelText('Desconto percentual'));
        fireEvent.change(screen.getByLabelText('Desconto global'), { target: { value: '10' } });
        fireEvent.keyDown(window, { key: 'F9' });
        const received = screen.getByLabelText(/Valor recebido/);
        const confirm = screen.getByRole('button', { name: 'Confirmar dinheiro' });
        fireEvent.change(received, { target: { value: '11,24' } });
        expect(confirm).toBeDisabled();
        fireEvent.change(received, { target: { value: '15' } });
        expect(screen.getByText(/Troco:/)).toHaveTextContent(/3,75/);
        fireEvent.click(confirm);
        await screen.findByText('Venda registrada.');
        expect(StorageService.createSale).toHaveBeenCalledWith(expect.objectContaining({
            total: 11.25, amountPaid: 15, change: 3.75, paymentMethod: 'CASH',
        }));
        add();
        expect(screen.getByLabelText('Desconto global')).toHaveValue('');
        expect(screen.getByLabelText('Desconto percentual')).toHaveAttribute('aria-pressed', 'false');
    });

    it('omite o saldo de estoque e só mostra o cupom quando solicitado', async () => {
        HTMLElement.prototype.scrollIntoView = vi.fn();
        vi.mocked(StorageService.getCurrentRegister).mockResolvedValueOnce({
            id: 'caixa', status: 'OPEN', operatorId: 'operador',
            openingBalance: 0, currentBalance: 0, openedAt: '2026-01-01T00:00:00Z',
        });
        render(<MemoryRouter><POS /></MemoryRouter>);

        const search = await screen.findByPlaceholderText(/Digitar código ou nome/);
        fireEvent.change(search, { target: { value: 'Café' } });
        const suggestion = screen.getByRole('button', { name: /Café Especial/ });
        expect(suggestion).not.toHaveTextContent('873');
        expect(suggestion).not.toHaveTextContent(/estoque/i);
        fireEvent.click(suggestion);
        fireEvent.click(screen.getByRole('button', { name: /Finalizar Venda/ }));
        fireEvent.click(screen.getByRole('button', { name: 'Cartão Débito' }));
        await waitFor(() => expect(screen.queryByText('Forma de Pagamento')).not.toBeInTheDocument());
        expect(screen.queryByText('CUPOM NÃO FISCAL')).not.toBeInTheDocument();

        fireEvent.keyDown(window, { key: 'F10' });
        fireEvent.click(screen.getByRole('button', { name: 'Último Cupom' }));
        expect(screen.getByText('CUPOM NÃO FISCAL')).toBeInTheDocument();
    });
});
