/**
 * Relatório item 21: reimpressão de cupom. Gera o HTML do recibo 80mm
 * (CUPOM NÃO FISCAL) de qualquer venda — os itens, subtotal, desconto,
 * forma de pagamento, troco e operador devem continuar auditáveis depois
 * da venda concluída.
 */

const fmt = (value: number): string =>
    new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
        .format(Number.isFinite(value) ? value : 0);

const fmtDateTime = (iso: string): string => {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleString('pt-BR', {
        day: '2-digit', month: '2-digit', year: 'numeric',
        hour: '2-digit', minute: '2-digit'
    });
};

const escapeHtml = (text: string): string =>
    String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');

type ReceiptItem = {
    name: string;
    qty: number;
    price: number;
    total: number;
};

// O cupom só precisa destes campos — aceita ISale e o payload normalizado
// de GET /api/sales/:id sem obrigar o objeto inteiro.
type ReceiptSale = {
    id: string;
    date: string;
    items: ReceiptItem[];
    total: number;
    subtotal: number;
    discount?: number;
    paymentMethod?: string;
    amountPaid?: number;
    change?: number;
    operatorName?: string;
    customerName?: string;
};

export const buildReceiptHtml = (sale: ReceiptSale): string => {
    const items = sale.items ?? [];

    const lines = items.map(item => `
        <div class="item">
            <div class="item-name">${escapeHtml(item.name)}</div>
            <div class="item-line">
                <span>${item.qty} x ${fmt(item.price)}</span>
                <span class="item-total">${fmt(item.total)}</span>
            </div>
        </div>`).join('');

    const isCash = String(sale.paymentMethod ?? '').toUpperCase() === 'CASH';

    const paymentBlock = isCash && typeof sale.amountPaid === 'number' && typeof sale.change === 'number'
        ? `
        <div class="row mono">
            <span>Pago (DINHEIRO)</span>
            <span>${fmt(sale.amountPaid)}</span>
        </div>
        <div class="row mono">
            <span>Troco</span>
            <span>${fmt(sale.change)}</span>
        </div>`
        : `
        <div class="row mono">
            <span>${escapeHtml(String(sale.paymentMethod ?? ''))}</span>
            <span>${fmt(sale.total)}</span>
        </div>`;

    return `
<div class="receipt" style="margin:0;font-family:'Courier New',monospace;font-size:12px;color:#000;width:76mm;padding:2px;">
    <div class="header" style="text-align:center;font-weight:700;font-size:13px;letter-spacing:1px;">CUPOM NÃO FISCAL</div>
    <div style="text-align:center;white-space:nowrap;font-size:10px;">ID da venda: ${escapeHtml(sale.id)}</div>
    <div style="text-align:center;font-size:10px;border-bottom:1px dashed #000;padding-bottom:4px;">${fmtDateTime(sale.date)}</div>

    <div class="items" style="margin-top:6px;">${lines}</div>

    <div style="border-top:1px dashed #000;margin-top:6px;padding-top:6px;">
        <div class="row mono" style="display:flex;justify-content:space-between;">
            <span>Subtotal</span>
            <span>${fmt(sale.subtotal)}</span>
        </div>
        <div class="row mono" style="display:flex;justify-content:space-between;">
            <span>Desconto</span>
            <span>-${fmt(sale.discount || 0)}</span>
        </div>
        <div class="row mono" style="display:flex;justify-content:space-between;font-weight:700;font-size:14px;">
            <span>TOTAL</span>
            <span>R$ ${fmt(sale.total)}</span>
        </div>
    </div>

    ${paymentBlock}

    <div style="border-top:1px dashed #000;margin-top:6px;padding-top:6px;font-size:10px;">
        <div>Operador: ${escapeHtml(sale.operatorName ?? '—')}</div>
        ${sale.customerName ? `<div>Cliente: ${escapeHtml(sale.customerName)}</div>` : ''}
    </div>

    <div style="text-align:center;margin-top:8px;font-size:10px;">
        Obrigado pela preferência!<br>Não é documento fiscal.
    </div>
</div>`;
};

/**
 * Imprime o cupom na área global de impressão (mesma mount do POS).
 * Retorna true quando conseguiu imprimir.
 */
export const printReceiptForSale = (sale: ReceiptSale): boolean => {
    const area = document.getElementById('printable-area');

    if (!area) return false;

    area.innerHTML = buildReceiptHtml(sale);
    window.print();
    setTimeout(() => { area.innerHTML = ''; }, 500);

    return true;
};
