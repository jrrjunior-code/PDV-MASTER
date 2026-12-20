/**
 * Cliente HTTP do microservico fiscal Zeus (fiscal-service/, .NET + Zeus.Net).
 *
 * Provedor alternativo ao ACBr Monitor: emite NFC-e direto na SEFAZ sem
 * estacao Windows. Ativado por FISCAL_PROVIDER=zeus + ZEUS_SERVICE_URL.
 * O payload espelha os DTOs do servico (que por sua vez espelham
 * SaleData/CompanyData/FiscalConfig do FiscalService).
 */
import type { CompanyData, FiscalConfig, SaleData } from './fiscalService';

export interface ZeusEnv {
  ZEUS_SERVICE_URL?: string;
  ZEUS_SERVICE_TOKEN?: string;
  ZEUS_PFX_BASE64?: string;
  ZEUS_PFX_PASSWORD?: string;
}

export interface ZeusEmitInput {
  sale: Record<string, unknown>;
  company: Record<string, unknown>;
  config: Record<string, unknown>;
  credential?: { pfxBase64: string; password: string; cnpj: string; uf: string };
}

export interface ZeusEmitResult {
  authorized: boolean;
  accessKey?: string;
  protocol?: string;
  cStat?: number;
  xMotivo?: string;
  numero?: number;
  serie?: number;
  qrCode?: string;
  xmlProcBase64?: string;
}

export function isZeusConfigured(env: ZeusEnv & { FISCAL_PROVIDER?: string }): boolean {
  return env.FISCAL_PROVIDER === 'zeus' && !!env.ZEUS_SERVICE_URL;
}

export function buildZeusEmitRequest(
  sale: SaleData,
  company: CompanyData,
  config: FiscalConfig,
  env: ZeusEnv,
): ZeusEmitInput {
  const input: ZeusEmitInput = {
    sale: {
      id: sale.id,
      date: sale.date,
      subtotal: sale.subtotal,
      discount: sale.discount,
      total: sale.total,
      paymentMethod: sale.payment_method,
      customer: sale.customer
        ? { document: sale.customer.document, name: sale.customer.name, stateRegistration: sale.customer.state_registration }
        : undefined,
      items: sale.items.map((item) => ({
        product: {
          code: item.product.code,
          barcode: item.product.barcode ?? null,
          name: item.product.name,
          ncm: item.product.ncm,
          cest: item.product.cest || null,
          origin: item.product.origin || '0',
          taxGroup: item.product.tax_group || 'C',
          unit: item.product.unit || 'UN',
        },
        quantity: item.quantity,
        unitPrice: item.unit_price,
        discount: item.discount,
        total: item.total,
      })),
    },
    company: {
      corporateName: company.corporateName,
      fantasyName: company.fantasyName,
      cnpj: company.cnpj,
      ie: company.ie,
      im: company.im ?? null,
      taxRegime: company.taxRegime,
      address: company.address,
      phone: company.phone || null,
      postalCode: company.postalCode ?? null,
      city: company.city ?? null,
      state: company.state ?? null,
      municipalityCode: company.municipalityCode ?? null,
    },
    config: {
      environment: config.environment,
      nfceSeries: config.nfceSeries,
      cscId: config.cscId,
      cscToken: config.cscToken,
    },
  };

  if (env.ZEUS_PFX_BASE64 && env.ZEUS_PFX_PASSWORD) {
    input.credential = {
      pfxBase64: env.ZEUS_PFX_BASE64,
      password: env.ZEUS_PFX_PASSWORD,
      cnpj: company.cnpj.replace(/\D/g, ''),
      uf: company.state ?? '',
    };
  }
  return input;
}

const IBGE_UF_BY_CODE: Record<string, string> = {
  '11': 'RO', '12': 'AC', '13': 'AM', '14': 'RR', '15': 'PA', '16': 'AP', '17': 'TO',
  '21': 'MA', '22': 'PI', '23': 'CE', '24': 'RN', '25': 'PB', '26': 'PE', '27': 'AL', '28': 'SE', '29': 'BA',
  '31': 'MG', '32': 'ES', '33': 'RJ', '35': 'SP',
  '41': 'PR', '42': 'SC', '43': 'RS',
  '50': 'MS', '51': 'MT', '52': 'GO', '53': 'DF',
};

function ufFromAccessKey(accessKey: string): string {
  const code = accessKey.slice(0, 2);
  return IBGE_UF_BY_CODE[code] ?? code;
}

async function zeusFetch(env: ZeusEnv, path: string, body: unknown): Promise<any> {
  const base = (env.ZEUS_SERVICE_URL ?? '').replace(/\/+$/, '');
  const response = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(env.ZEUS_SERVICE_TOKEN ? { 'X-Fiscal-Token': env.ZEUS_SERVICE_TOKEN } : {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const data: any = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data?.message || data?.error || `Servico fiscal Zeus HTTP ${response.status}`);
  }
  return data;
}

export async function emitViaZeus(
  env: ZeusEnv,
  sale: SaleData,
  company: CompanyData,
  config: FiscalConfig,
): Promise<ZeusEmitResult> {
  return zeusFetch(env, '/v1/fiscal/emit', buildZeusEmitRequest(sale, company, config, env));
}

export async function cancelViaZeus(
  env: ZeusEnv,
  accessKey: string,
  justificativa: string,
  cnpj: string,
  environment: string,
): Promise<{ cancelled: boolean; cStat?: number; xMotivo?: string; nProt?: string }> {
  return zeusFetch(env, '/v1/fiscal/cancel', {
    accessKey,
    justificativa,
    cnpj: cnpj.replace(/\D/g, ''),
    environment,
    ...(env.ZEUS_PFX_BASE64 && env.ZEUS_PFX_PASSWORD
      ? { credential: { pfxBase64: env.ZEUS_PFX_BASE64, password: env.ZEUS_PFX_PASSWORD, cnpj: cnpj.replace(/\D/g, ''), uf: ufFromAccessKey(accessKey) } }
      : {}),
  });
}

export async function statusViaZeus(
  env: ZeusEnv,
  uf: string,
  environment: string,
): Promise<{ online: boolean; code?: number; xMotivo?: string }> {
  return zeusFetch(env, '/v1/fiscal/status', {
    uf,
    environment,
    ...(env.ZEUS_PFX_BASE64 && env.ZEUS_PFX_PASSWORD && uf
      ? { credential: { pfxBase64: env.ZEUS_PFX_BASE64, password: env.ZEUS_PFX_PASSWORD, uf } }
      : {}),
  });
}
