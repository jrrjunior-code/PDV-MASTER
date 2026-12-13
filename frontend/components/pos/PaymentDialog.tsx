import React, { useState } from 'react';
import { Banknote, CreditCard, Layers, QrCode, Trash2 } from 'lucide-react';
import { formatCurrency, ModalOverlay } from '../UI';
import type { ISale } from '../../types';

type Payment = { method: ISale['paymentMethod']; amount: number };
type View = 'METHODS' | 'CASH' | 'MULTI';

interface Props {
  total: number;
  count: number;
  customer: string;
  initialView: View;
  processing: boolean;
  onClose: () => void;
  onPix: () => void;
  onPay: (method: Payment['method'], cash?: { paid: number; change: number }, payments?: Payment[]) => void;
}

const methods = [
  ['CASH', 'Dinheiro', Banknote],
  ['PIX', 'PIX QR Code', QrCode],
  ['MULTI', 'Múltiplos', Layers],
  ['DEBIT', 'Cartão Débito', CreditCard],
  ['CREDIT', 'Cartão Crédito', CreditCard],
] as const;

const primary = 'w-full rounded-2xl bg-emerald-700 p-4 font-bold text-white disabled:opacity-40';
const cents = (value: number) => Math.round(value * 100);

export function PaymentDialog({ total, count, customer, initialView, processing, onClose, onPix, onPay }: Props) {
  const [view, setView] = useState(initialView);
  const [parts, setParts] = useState<Payment[]>([]);
  const [input, setInput] = useState('');
  const remaining = cents(total) - parts.reduce((sum, p) => sum + cents(p.amount), 0);
  const entered = input ? cents(Number(input.replace(',', '.'))) : 0;
  const change = entered - cents(total);

  function add(method: Payment['method']) {
    if (entered <= 0 || entered > remaining) return;
    setParts([...parts, { method, amount: entered / 100 }]);
    setInput(entered === remaining ? '' : ((remaining - entered) / 100).toFixed(2).replace('.', ','));
  }

  return (
    <ModalOverlay label="Pagamento" onClose={() => { if (!processing) onClose(); }}>
      <div className="w-full max-w-4xl rounded-3xl bg-white overflow-hidden md:grid md:grid-cols-3">
        <section className="bg-slate-900 text-white p-4 md:p-7 flex flex-col gap-3">
          <h3 className="text-xs uppercase tracking-widest text-blue-300 font-bold">Resumo do Pagamento</h3>
          <p className="text-3xl font-black break-words">{formatCurrency(total)}</p>
          <p className="text-sm truncate">{count} {count === 1 ? 'item' : 'itens'} · {customer}</p>
          <button disabled={processing} onClick={onClose} className="mt-auto p-3 rounded-xl bg-white/10">Cancelar (ESC)</button>
        </section>
        <fieldset disabled={processing} className="min-w-0 p-4 md:p-8 md:col-span-2 space-y-4">
          <h3 className="font-black text-xl">{view === 'METHODS' ? 'Forma de Pagamento' : view === 'CASH' ? 'Dinheiro' : 'Pagamento múltiplo'}</h3>
          {view === 'METHODS' ? (
            <div className="grid grid-cols-2 gap-3">
              {methods.map(([method, label, Icon]) => (
                <button key={method} className="flex flex-col items-center justify-center gap-2 rounded-2xl bg-slate-100 hover:bg-blue-100 p-3 md:p-6 font-bold text-sm"
                  onClick={() => {
                    if (method === 'PIX') return onPix();
                    if (method === 'CASH' || method === 'MULTI') {
                      setInput(method === 'CASH' ? '' : total.toFixed(2).replace('.', ','));
                      setView(method);
                    } else onPay(method);
                  }}>
                  <Icon className="text-blue-700" />{label}
                </button>
              ))}
            </div>
          ) : (
            <>
              <label className="block font-semibold">
                {view === 'CASH' ? 'Valor recebido (R$)' : 'Valor da parcela (R$)'}
                <input data-initial-focus autoFocus inputMode="decimal" placeholder="0,00" value={input}
                  onFocus={event => event.currentTarget.select()}
                  onChange={event => {
                    if (/^\d{0,8}([,.]\d{0,2})?$/.test(event.target.value)) setInput(event.target.value);
                  }}
                  className="block w-full mt-2 p-3 rounded-xl border text-2xl" />
              </label>
              {view === 'CASH' ? (
                <>
                  <p role="status" className="font-bold">{change < 0 ? 'Falta' : 'Troco'}: {formatCurrency(Math.abs(change) / 100)}</p>
                  <button className={primary} disabled={change < 0}
                    onClick={() => onPay('CASH', { paid: entered / 100, change: change / 100 })}>Confirmar dinheiro</button>
                </>
              ) : (
                <>
                  <p role="status">Restante: {formatCurrency(remaining / 100)}</p>
                  {entered > remaining && <p className="text-red-700">A parcela excede o saldo restante.</p>}
                  <div className="grid grid-cols-2 gap-2">
                    {methods.map(([method, label]) => method !== 'MULTI' && (
                      <button key={method} className="bg-blue-50 rounded-xl p-3 text-sm font-bold disabled:opacity-40"
                        disabled={entered <= 0 || entered > remaining} onClick={() => add(method)}>
                        + {method === 'PIX' ? 'PIX' : label}
                      </button>
                    ))}
                  </div>
                  {parts.map((part, index) => (
                    <div key={index} className="flex items-center justify-between gap-1 text-sm">
                      {methods.find(([id]) => id === part.method)?.[1]} {formatCurrency(part.amount)}
                      <button aria-label={`Remover parcela ${index + 1}`} className="p-2 text-red-700" onClick={() => {
                        setParts(parts.filter((_, i) => i !== index));
                        setInput(((remaining + cents(part.amount)) / 100).toFixed(2).replace('.', ','));
                      }}><Trash2 size={18} /></button>
                    </div>
                  ))}
                  <button className={primary} disabled={remaining !== 0 || !parts.length}
                    onClick={() => onPay(parts[0].method, undefined, parts)}>Confirmar Pagamentos</button>
                </>
              )}
              <button className="w-full p-2 text-blue-700" disabled={parts.length > 0}
                onClick={() => setView('METHODS')}>Voltar às formas de pagamento</button>
            </>
          )}
          {processing && <p role="status">Processando...</p>}
        </fieldset>
      </div>
    </ModalOverlay>
  );
}
