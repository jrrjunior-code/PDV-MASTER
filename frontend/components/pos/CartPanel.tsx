import React, { useState } from 'react';
import { ICartItem, ICartGlobalDiscount } from '../../types';
import { formatCurrency } from '../UI';
import { Image as ImageIcon, Package, Percent, Tag } from 'lucide-react';

interface CartPanelProps {
  cart: ICartItem[];
  cartEndRef: React.RefObject<HTMLDivElement>;
  logoUrl?: string;
  // Relatório item 20: descontos por item e global
  subtotal?: number;
  discountTotal?: number;
  onItemDiscount?: (productId: string, discount: number) => void;
  globalDiscount?: ICartGlobalDiscount | null;
  onGlobalDiscount?: (discount: ICartGlobalDiscount | null) => void;
}

export const CartPanel: React.FC<CartPanelProps> = ({ cart, cartEndRef, logoUrl, subtotal, discountTotal = 0, onItemDiscount, globalDiscount, onGlobalDiscount }) => {
  const [globalType, setGlobalType] = useState<'AMOUNT' | 'PERCENT'>(globalDiscount?.type ?? 'AMOUNT');
  const [globalValue, setGlobalValue] = useState<string>(
    globalDiscount ? String(globalDiscount.value).replace('.', ',') : ''
  );

  const commitGlobal = (raw: string) => {
    setGlobalValue(raw);
    const parsed = parseFloat(raw.replace(',', '.'));
    if (!onGlobalDiscount) return;
    if (isNaN(parsed) || parsed <= 0) {
      onGlobalDiscount(null);
      return;
    }
    onGlobalDiscount({ type: globalType, value: parsed });
  };

  const switchGlobalType = (type: 'AMOUNT' | 'PERCENT') => {
    setGlobalType(type);
    if (globalValue && onGlobalDiscount) {
      const parsed = parseFloat(globalValue.replace(',', '.'));
      if (!isNaN(parsed) && parsed > 0) onGlobalDiscount({ type, value: parsed });
    }
  };

  return (
    <div className="w-full md:w-1/2 bg-white flex flex-col border-r border-slate-200 relative shadow-2xl z-20 overflow-hidden">
      {/* Background Layer (Logo / Watermark) */}
      <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-0 overflow-hidden p-10">
        {logoUrl ? (
          <img
            src={logoUrl}
            alt="Logo"
            className={`object-contain transition-all duration-700 ease-in-out ${cart.length === 0
              ? 'opacity-20 w-full max-h-[60%] scale-100'
              : 'opacity-[0.03] w-1/2 max-h-[40%] grayscale scale-110'
              }`}
          />
        ) : (
          <div className={`transition-all duration-700 ${cart.length === 0 ? 'opacity-10' : 'opacity-[0.02] scale-125'}`}>
            <div className="w-80 h-80 bg-slate-100 rounded-full flex items-center justify-center text-slate-400">
              <ImageIcon size={160} />
            </div>
          </div>
        )}
      </div>

      {/* Empty State Text Overlay */}
      {cart.length === 0 && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center pb-10 pointer-events-none animate-fadeIn">
          <div className="w-16 h-16 bg-blue-50 rounded-2xl flex items-center justify-center text-blue-500 mb-4 shadow-inner border border-blue-100/50">
            <Package size={32} className="animate-pulse-subtle" />
          </div>
          <h1 className="text-3xl font-black text-slate-200 uppercase tracking-[0.2em] drop-shadow-sm">Caixa Livre</h1>
          <p className="text-slate-400 font-bold mt-2 tracking-widest uppercase text-[10px] opacity-50">Aguardando primeiro item...</p>
        </div>
      )}

      {/* Content Layer (Cart Items) */}
      <div className="absolute inset-0 z-10 flex flex-col overflow-hidden min-h-0">
        {cart.length > 0 && (
          <>
            <div className="grid grid-cols-12 text-[10px] font-black text-slate-400 border-b border-slate-100 py-4 px-6 bg-white/80 backdrop-blur-md uppercase tracking-[0.2em] shadow-sm shrink-0 z-30">
              <div className="col-span-1">#</div>
              <div className="col-span-7">Descrição do Produto</div>
              <div className="col-span-4 text-right">Subtotal</div>
            </div>

            <div className="flex-1 overflow-y-auto custom-scrollbar p-6 space-y-2 min-h-0 bg-slate-50/30">
              {cart.map((item, idx) => (
                <div key={item.id} className="grid grid-cols-12 items-center py-4 px-4 bg-white rounded-2xl border border-slate-100 shadow-sm hover:shadow-md hover:border-blue-100 transition-all duration-300 group animate-slideInRight" style={{ animationDelay: `${idx * 0.05}s` }}>
                  <div className="col-span-1 text-slate-300 text-[10px] font-black font-mono">{String(idx + 1).padStart(2, '0')}</div>
                  <div className="col-span-7 pr-4">
                    <div className="text-base font-black leading-tight text-slate-800 uppercase tracking-tight group-hover:text-blue-700 transition-colors">{item.name}</div>
                    <div className="flex items-center gap-2 mt-1.5">
                      <span className="text-[10px] font-black bg-slate-100 text-slate-500 px-2 py-0.5 rounded uppercase tracking-tighter">{item.qty} {item.unit}</span>
                      <span className="text-slate-300">×</span>
                      <span className="text-xs font-bold text-slate-400">{formatCurrency(item.price)}</span>
                      <span className="text-slate-200 ml-auto font-mono text-[10px]">{item.code}</span>
                    </div>
                  </div>
                  <div className="col-span-4 text-right">
                    <div className="text-lg font-black text-slate-900 tracking-tighter">
                      {formatCurrency(item.total)}
                    </div>
                    {onItemDiscount && (
                      <div className="mt-1 flex items-center justify-end gap-1">
                        <span className="text-[9px] font-black text-slate-400 uppercase tracking-widest">Desc. R$</span>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          inputMode="decimal"
                          placeholder="0,00"
                          value={item.discount ? String(item.discount).replace('.', ',') : ''}
                          onFocus={(e) => e.currentTarget.select()}
                          onChange={(e) => onItemDiscount(item.id, parseFloat(e.target.value.replace(',', '.')) || 0)}
                          className="w-16 text-right text-[11px] font-bold text-slate-700 bg-slate-50 border border-slate-200 rounded-md px-1.5 py-0.5 focus:outline-none focus:ring-1 focus:ring-blue-400"
                        />
                      </div>
                    )}
                  </div>
                </div>
              ))}
              <div ref={cartEndRef} className="h-10" />
            </div>

            <div className="p-6 bg-white border-t border-slate-100 shrink-0 z-30 shadow-[0_-10px_30px_rgba(0,0,0,0.02)]">
              {/* Desconto global (relatório item 20): R$ ou % sobre o restante */}
              {onGlobalDiscount && cart.length > 0 && (
                <div className="mb-4 flex items-center gap-2">
                  <Tag size={14} className="text-slate-400 shrink-0" />
                  <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest shrink-0">Desconto</span>
                  <div className="flex rounded-lg overflow-hidden border border-slate-200">
                    <button
                      type="button"
                      onClick={() => switchGlobalType('AMOUNT')}
                      className={`px-2 py-1 text-[10px] font-black uppercase ${globalType === 'AMOUNT' ? 'bg-blue-600 text-white' : 'bg-white text-slate-400'}`}
                    >
                      R$
                    </button>
                    <button
                      type="button"
                      onClick={() => switchGlobalType('PERCENT')}
                      className={`px-2 py-1 text-[10px] font-black uppercase ${globalType === 'PERCENT' ? 'bg-blue-600 text-white' : 'bg-white text-slate-400'}`}
                    >
                      <Percent size={10} />
                    </button>
                  </div>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    inputMode="decimal"
                    placeholder={globalType === 'PERCENT' ? '0%' : '0,00'}
                    value={globalValue}
                    onFocus={(e) => e.currentTarget.select()}
                    onChange={(e) => commitGlobal(e.target.value)}
                    className="w-24 text-right text-sm font-bold text-slate-800 bg-slate-50 border border-slate-200 rounded-lg px-2 py-1 focus:outline-none focus:ring-2 focus:ring-blue-400"
                  />
                </div>
              )}

              <div className="flex justify-between items-center">
                <div className="flex flex-col">
                  <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Resumo da Compra</span>
                  <span className="text-slate-800 font-black text-xl">{cart.length} {cart.length === 1 ? 'PRODUTO' : 'PRODUTOS'}</span>
                </div>
                <div className="flex flex-col items-end gap-0.5">
                  {typeof subtotal === 'number' && discountTotal > 0 && (
                    <>
                      <span className="text-[10px] font-bold text-slate-400 line-through">{formatCurrency(subtotal)}</span>
                      <span className="text-[10px] font-black text-emerald-600 uppercase tracking-widest">
                        -{formatCurrency(discountTotal)}
                      </span>
                    </>
                  )}
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 bg-blue-50 rounded-xl flex items-center justify-center text-blue-600">
                      <Package size={20} />
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
};
