import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { POS } from './POS';
import { StorageService } from '../services/storageService';

const product = { id: 'cafe', code: '1234', name: 'Café Especial', price: 15, stock: 873, unit: 'UN' };
const customer = { id: 'cliente', name: 'Maria Duarte', document: '12345678900', email: 'maria@example.test' };

vi.mock('../services/storageService', () => ({
    StorageService: {
        getCurrentUser: () => ({ id: 'operador', name: 'Operador' }),
        getCurrentRegister: vi.fn(),
        getRegisterSummary: async () => ({ opening: 20, salesCash: 15, supply: 10, bleed: 5, calculated: 40 }),
        getSettings: async () => ({}),
        getProducts: async () => [product],
        getCustomers: async () => [customer],
        createSale: vi.fn(async sale => sale),
    },
}));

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
        fireEvent.click(screen.getByRole('button', { name: 'Ocultar resumo do caixa' }));
        expect(screen.queryByText('Fundo de Abertura')).not.toBeInTheDocument();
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
