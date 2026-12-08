import { describe, it, expect, vi, beforeEach } from 'vitest';
import { saveNewProduct } from './productService';
import { StorageService } from './storageService';

vi.mock('./storageService', () => ({
  StorageService: {
    saveProduct: vi.fn(),
    updateStock: vi.fn()
  }
}));

describe('saveNewProduct (relatório item 6)', () => {
  beforeEach(() => {
    vi.mocked(StorageService.saveProduct).mockReset();
    vi.mocked(StorageService.updateStock).mockReset();
    vi.mocked(StorageService.saveProduct).mockResolvedValue(undefined as any);
  });

  it('creates the product without a client id and without a second stock movement', async () => {
    await saveNewProduct({
      code: 'NOVO',
      name: 'Produto Novo',
      price: '10',
      stock: '5'
    });

    // Um id gerado no cliente transformaria o cadastro em PUT /products/:id
    // inexistente (404); o estoque inicial entra na própria criação.
    expect(StorageService.saveProduct).toHaveBeenCalledTimes(1);
    const sent = vi.mocked(StorageService.saveProduct).mock.calls[0][0];
    expect(sent.id).toBeUndefined();
    expect(sent.code).toBe('NOVO');
    expect(sent.price).toBe(10);
    expect(sent.stock).toBe(5);
    expect(StorageService.updateStock).not.toHaveBeenCalled();
  });

  it('normalizes empty optional fields the same way the form expects', async () => {
    await saveNewProduct({ code: 'X', name: 'Y' });

    const sent = vi.mocked(StorageService.saveProduct).mock.calls[0][0];
    expect(sent.cost).toBe(0);
    expect(sent.minStock).toBe(0);
    expect(sent.ncm).toBe('');
    expect(sent.unit).toBe('UN');
    expect(sent.taxGroup).toBe('A');
    expect(sent.origin).toBe('0');
  });
});
