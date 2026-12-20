/**
 * ZeusFiscalService client — mapeamento de payload e gating por provider.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildZeusEmitRequest, cancelViaZeus, emitViaZeus, isZeusConfigured } from './zeusFiscalService';
import type { CompanyData, FiscalConfig, SaleData } from './fiscalService';

const sale: SaleData = {
  id: 'sale-1',
  total: 25,
  subtotal: 25,
  discount: 0,
  payment_method: 'PIX',
  operator_id: 'user-1',
  date: '2026-12-20T10:00:00-03:00',
  items: [
    {
      id: 'item-1',
      sale_id: 'sale-1',
      product_id: 'prod-1',
      quantity: 2,
      unit_price: 12.5,
      discount: 0,
      total: 25,
      product: {
        id: 'prod-1',
        code: 'P1',
        name: 'Produto',
        price: 12.5,
        cost: 8,
        ncm: '09012100',
        cest: '',
        origin: '0',
        tax_group: 'A',
        unit: 'UN',
      },
    },
  ],
};

const company: CompanyData = {
  corporateName: 'Loja Teste LTDA',
  fantasyName: 'Loja Teste',
  cnpj: '12345678000123',
  ie: '123456789',
  taxRegime: '1',
  address: 'Rua A, 100',
  phone: '',
  cscId: '000001',
  cscToken: 'TOKEN-HOMOLOGACAO',
  nfeSeries: 1,
  nfceSeries: 1,
  environment: '2',
  postalCode: '90000000',
  city: 'Porto Alegre',
  state: 'RS',
  municipalityCode: '4314902',
};

const config: FiscalConfig = { environment: '2', nfeSeries: 1, nfceSeries: 1, cscId: '000001', cscToken: 'TOKEN-HOMOLOGACAO' };

describe('isZeusConfigured', () => {
  it('exige provider zeus e URL', () => {
    expect(isZeusConfigured({ FISCAL_PROVIDER: 'zeus', ZEUS_SERVICE_URL: 'http://x' })).toBe(true);
    expect(isZeusConfigured({ FISCAL_PROVIDER: 'acbr', ZEUS_SERVICE_URL: 'http://x' })).toBe(false);
    expect(isZeusConfigured({ FISCAL_PROVIDER: 'zeus' })).toBe(false);
    expect(isZeusConfigured({})).toBe(false);
  });
});

describe('buildZeusEmitRequest', () => {
  it('mapeia venda/empresa/config para o contrato do servico', () => {
    const input = buildZeusEmitRequest(sale, company, config, {});
    expect(input.sale).toMatchObject({ id: 'sale-1', paymentMethod: 'PIX', total: 25 });
    const items = (input.sale as any).items;
    expect(items[0].product).toMatchObject({ code: 'P1', taxGroup: 'A', origin: '0', unit: 'UN' });
    expect(items[0].quantity).toBe(2);
    expect((input.company as any).taxRegime).toBe('1');
    expect((input.config as any).environment).toBe('2');
    expect(input.credential).toBeUndefined();
  });

  it('inclui credencial apenas quando PFX/senha estao no ambiente', () => {
    const input = buildZeusEmitRequest(sale, company, config, { ZEUS_PFX_BASE64: 'AA==', ZEUS_PFX_PASSWORD: 'segredo' });
    expect(input.credential).toMatchObject({ cnpj: '12345678000123', uf: 'RS' });
  });
});

describe('emitViaZeus', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('posta para /v1/fiscal/emit com token e devolve o resultado', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      authorized: true,
      accessKey: '43261234567800123100650010000001231234567890',
      protocol: '135260000000000',
      cStat: 100,
      numero: 123,
      serie: 1,
      qrCode: 'chave|2|2|000001-ABC',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await emitViaZeus(
      { ZEUS_SERVICE_URL: 'http://fiscal:8080/', ZEUS_SERVICE_TOKEN: 'tok' },
      sale,
      company,
      config,
    );

    expect(res.authorized).toBe(true);
    expect(res.protocol).toBe('135260000000000');
    const [url, init] = fetchMock.mock.calls[0] as any;
    expect(url).toBe('http://fiscal:8080/v1/fiscal/emit');
    expect(init.headers['X-Fiscal-Token']).toBe('tok');
  });

  it('cancelViaZeus converte codigo IBGE da chave de acesso para sigla UF', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      cancelled: true,
      cStat: 135,
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);

    await cancelViaZeus(
      { ZEUS_SERVICE_URL: 'http://fiscal:8080', ZEUS_PFX_BASE64: 'AA==', ZEUS_PFX_PASSWORD: '123' },
      '35261234567800123100650010000001231234567890',
      'Cancelamento de teste',
      '12.345.678/0001-23',
      '2',
    );

    const [url, init] = fetchMock.mock.calls[0] as any;
    expect(url).toBe('http://fiscal:8080/v1/fiscal/cancel');
    const body = JSON.parse(init.body);
    expect(body.credential.uf).toBe('SP');
    expect(body.credential.cnpj).toBe('12345678000123');
  });
});
