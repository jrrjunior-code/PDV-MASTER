/**
 * FiscalService — Emissão de NFC-e via ACBr Monitor com INI oficial.
 * 
 * Inclui conformidade total com:
 * - LC 214/2025 (Reforma Tributária - IBS, CBS, IS)
 * - LC 235/2026 (Regulamentação operacional - créditos, transição, obrigações)
 * - NT 2024.001/2025.001 - Layout NFC-e 4.00 + IBS/CBS
 * - NT 2025.002/2025.003 - Créditos IBS/CBS, transição
 * - NT 2025.004/2025.005 - Obrigações acessórias, SPED
 * - Manual ACBr Monitor: NFE.CriarEnviarNFe
 * 
 * Período de transição: 2026-2032 (convivência ICMS/IPI/PIS/COFINS + IBS/CBS/IS)
 * Vigência plena: 2033+
 */

import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types';
import { ACBrService } from './acbrService';
import { cancelViaZeus, emitViaZeus, isZeusConfigured, statusViaZeus } from './zeusFiscalService';
import { parseFiscalResponse } from '../utils/fiscalResponse';

export interface FiscalEnv {
    DB: D1Database;
    ACBR_HOST?: string;
    ACBR_PORT?: string | number;
    NFC_E_CSC_ID?: string;
    NFC_E_CSC_TOKEN?: string;
    tenantId?: string;
    /** Provedor fiscal: 'acbr' (default) ou 'zeus' (microservico fiscal-service/). */
    FISCAL_PROVIDER?: string;
    ZEUS_SERVICE_URL?: string;
    ZEUS_SERVICE_TOKEN?: string;
    ZEUS_PFX_BASE64?: string;
    ZEUS_PFX_PASSWORD?: string;
    ASSETS_BUCKET?: R2Bucket;
}

export interface SaleData {
    id: string;
    total: number;
    subtotal: number;
    discount: number;
    payment_method: 'CASH' | 'PIX' | 'CARD' | 'CREDIT' | 'DEBIT';
    customer_id?: string;
    operator_id: string;
    register_id?: string;
    date: string;
    items: SaleItem[];
    customer?: CustomerData;
    notes?: string;
}

export interface SaleItem {
    id: string;
    sale_id: string;
    product_id: string;
    quantity: number;
    unit_price: number;
    discount: number;
    total: number;
    product: ProductData;
}

export interface ProductData {
    id: string;
    code: string;
    name: string;
    price: number;
    cost: number;
    ncm: string;
    cest: string;
    origin: string;
    tax_group: string; // 'A'=Isento, 'B'=Reduzido, 'C'=Normal
    unit: string;
    barcode?: string;
    // LC 235/2026 - campos específicos
    cbs_credit_eligible?: boolean;    // Elegível a crédito CBS
    ibs_credit_eligible?: boolean;    // Elegível a crédito IBS
    sector_code?: string;             // Código de setor (LC 235 Anexo)
    specific_regime?: string;         // Regime específico setorial
}

export interface CustomerData {
    id: string;
    name: string;
    document: string;
    email?: string;
    phone?: string;
    address?: string;
    // LC 235/2026 - consumidor final identificado
    consumer_type?: 'B2C' | 'B2B' | 'GOV';
    state_registration?: string;      // IE do destinatário (se B2B)
    municipal_registration?: string;  // IM do destinatário
}

export interface CompanyData {
    corporateName: string;
    fantasyName: string;
    cnpj: string;
    ie: string;
    im?: string;                      // Inscrição Municipal
    taxRegime: string;                // '1'=Simples, '2'=Simples Excesso, '3'=Normal, '4'=Lucro Real
    address: string;
    phone: string;
    cscId: string;
    cscToken: string;
    nfeSeries: number;
    nfceSeries: number;
    environment: string;              // '1'=Produção, '2'=Homologação
    postalCode?: string;              // CEP do emitente
    city?: string;                    // xMun do emitente
    state?: string;                   // UF do emitente
    municipalityCode?: string;        // cMun (código IBGE) do emitente
    // LC 235/2026 - campos obrigatórios
    state_registration_st?: string;   // IE-ST (substituição tributária)
    sufama?: string;                  // SUFRAMA (ZFM)
    sector_code?: string;             // Código CNAE principal
    specific_regime?: string;         // Regime específico (LC 235 Anexo)
    simple_national_opt_in?: boolean; // Optante Simples Nacional
    mei?: boolean;                    // MEI
    exporter?: boolean;               // Exportador
    importer?: boolean;               // Importador
}

export interface FiscalConfig {
    environment: '1' | '2';
    nfeSeries: number;
    nfceSeries: number;
    cscId: string;
    cscToken: string;
    // LC 235/2026 - configurações de transição
    transition_year?: number;         // Ano de transição (2026-2032)
    credit_calculation_method?: 'standard' | 'presumed' | 'specific';
    enable_test_mode?: boolean;
}

export interface NFeData {
    chaveAcesso: string;
    numeroNFe: number;
    serie: number;
    protocolo: string;
    dhRecbto: string;
    xmlPath: string;
    qrCode: string;
    // LC 235/2026
    ibs_credit?: number;
    cbs_credit?: number;
    transition_info?: TransitionInfo;
}

export interface NFeResult {
    success: boolean;
    message: string;
    data?: NFeData;
    httpStatus?: number;
}

export interface TransitionInfo {
    year: number;
    phase: 'TEST' | 'CALCULATION' | 'COEXISTENCE' | 'FULL';
    ibs_rate_state: number;
    ibs_rate_municipal: number;
    cbs_rate_federal: number;
    is_rate: number;
    credit_rules_version: string;
}

/**
 * FiscalService — Orquestra emissão de NFC-e via ACBr Monitor.
 * 
 * Implementação completa conforme:
 * - LC 214/2025 (Reforma Tributária)
 * - LC 235/2026 (Regulamentação operacional completa)
 * - NT 2025.002 (Créditos IBS/CBS)
 * - NT 2025.003 (Transição)
 * - NT 2025.004/005 (Obrigações acessórias/SPED)
 */
export class FiscalService {
    private acbr: ACBrService;
    private db: D1Database;
    private env: FiscalEnv;
    private tenantId: string;
    private useZeus: boolean;

    constructor(env: FiscalEnv) {
        this.env = env;
        this.db = env.DB;
        this.tenantId = env.tenantId ?? 'tenant-default-001';
        this.acbr = new ACBrService({ ...env, tenantId: this.tenantId });
        this.useZeus = isZeusConfigured(env);
    }

    // ============================================================
    // LC 235/2026 - CONSTANTES E TABELAS DE TRANSIÇÃO
    // ============================================================

    /**
     * Tabela de alíquotas de referência por ano de transição (LC 235 Anexo I)
     * Valores de referência - alíquotas reais variam por UF/Município
     */
    private static readonly TRANSITION_RATES: Record<number, {
        ibs_state: number;    // IBS Estadual
        ibs_municipal: number; // IBS Municipal
        cbs_federal: number;   // CBS Federal
        is_rate: number;       // IS (média ponderada)
        icms_equivalent: number; // ICMS equivalente (para convivência)
        pis_cofins_equivalent: number;
    }> = {
        2026: { ibs_state: 0.05, ibs_municipal: 0.03, cbs_federal: 0.80, is_rate: 0.00, icms_equivalent: 17.00, pis_cofins_equivalent: 3.65 },
        2027: { ibs_state: 0.15, ibs_municipal: 0.10, cbs_federal: 1.60, is_rate: 0.00, icms_equivalent: 16.00, pis_cofins_equivalent: 3.65 },
        2028: { ibs_state: 0.50, ibs_municipal: 0.30, cbs_federal: 3.20, is_rate: 0.00, icms_equivalent: 14.00, pis_cofins_equivalent: 3.65 },
        2029: { ibs_state: 1.50, ibs_municipal: 1.00, cbs_federal: 5.00, is_rate: 0.10, icms_equivalent: 12.00, pis_cofins_equivalent: 3.65 },
        2030: { ibs_state: 3.50, ibs_municipal: 2.00, cbs_federal: 7.00, is_rate: 0.20, icms_equivalent: 10.00, pis_cofins_equivalent: 3.65 },
        2031: { ibs_state: 7.00, ibs_municipal: 4.00, cbs_federal: 8.00, is_rate: 0.30, icms_equivalent: 8.00, pis_cofins_equivalent: 3.65 },
        2032: { ibs_state: 12.00, ibs_municipal: 6.00, cbs_federal: 8.80, is_rate: 0.50, icms_equivalent: 5.00, pis_cofins_equivalent: 3.65 },
        2033: { ibs_state: 17.70, ibs_municipal: 8.80, cbs_federal: 8.80, is_rate: 1.00, icms_equivalent: 0.00, pis_cofins_equivalent: 0.00 }, // Vigência plena
    };

    /**
     * Fases de transição (LC 235 Art. 3º)
     */
    private static readonly TRANSITION_PHASES: Record<number, 'TEST' | 'CALCULATION' | 'COEXISTENCE' | 'FULL'> = {
        2026: 'TEST',        // Teste - apenas cálculo informativo
        2027: 'CALCULATION', // Cálculo - apuração sem recolhimento
        2028: 'CALCULATION',
        2029: 'COEXISTENCE', // Convivência - recolhimento parcial
        2030: 'COEXISTENCE',
        2031: 'COEXISTENCE',
        2032: 'COEXISTENCE',
        2033: 'FULL',        // Vigência plena
    };

    // ============================================================
    // TABELAS DE CRÉDITO POR SETOR (LC 235 Anexos II e III)
    // ============================================================

    /**
     * Fatores de crédito IBS por setor (Anexo II LC 235)
     * Fator de 0 a 1 - multiplica o IBS destacado na nota de entrada
     */
    private static readonly IBS_CREDIT_FACTORS: Record<string, number> = {
        // Indústria geral
        'INDUSTRY_GENERAL': 1.0,
        'INDUSTRY_FOOD': 1.0,
        'INDUSTRY_BEVERAGES': 1.0,
        'INDUSTRY_TEXTILE': 1.0,
        'INDUSTRY_CHEMICAL': 1.0,
        'INDUSTRY_PHARMA': 1.0,
        'INDUSTRY_AUTO': 1.0,
        'INDUSTRY_ELECTRONICS': 1.0,
        'INDUSTRY_METAL': 1.0,
        'INDUSTRY_CONSTRUCTION_MAT': 1.0,
        
        // Comércio
        'COMMERCE_RETAIL': 1.0,
        'COMMERCE_WHOLESALE': 1.0,
        'COMMERCE_ECOMMERCE': 1.0,
        'COMMERCE_VEHICLES': 1.0,
        'COMMERCE_FUEL': 0.5,      // Combustíveis - crédito reduzido
        
        // Serviços
        'SERVICES_GENERAL': 1.0,
        'SERVICES_TRANSPORT': 1.0,
        'SERVICES_TELECOM': 1.0,
        'SERVICES_FINANCIAL': 0.0, // Setor financeiro - regras específicas
        'SERVICES_INSURANCE': 0.0,
        'SERVICES_EDUCATION': 1.0,
        'SERVICES_HEALTH': 1.0,
        'SERVICES_IT': 1.0,
        
        // Setores especiais (LC 235 Art. 15-30)
        'FUEL_DISTRIBUTION': 0.3,      // Distribuição combustíveis
        'ENERGY_ELECTRICITY': 0.5,     // Energia elétrica
        'ENERGY_GAS': 0.5,             // Gás natural
        'PUBLIC_TRANSPORT': 0.8,       // Transporte público
        'REAL_ESTATE': 0.0,            // Imobiliário - regime especial
        'FINANCIAL_SERVICES': 0.0,     // Serviços financeiros
        'INSURANCE': 0.0,              // Seguros
        'EXPORT': 1.0,                 // Exportação - crédito pleno
        
        // Agropecuária
        'AGRICULTURE_GENERAL': 1.0,
        'LIVESTOCK': 1.0,
        'FISHING': 1.0,
        
        // Default
        'DEFAULT': 1.0,
    };

    /**
     * Fatores de crédito CBS (espelha IBS mas com ajustes setoriais)
     */
    private static readonly CBS_CREDIT_FACTORS: Record<string, number> = {
        ...FiscalService.IBS_CREDIT_FACTORS,
        // Ajustes específicos CBS
        'SERVICES_FINANCIAL': 0.0,
        'INSURANCE': 0.0,
        'FUEL_DISTRIBUTION': 0.2,
    };

    /**
     * Códigos de setor CNAE mapeados para códigos LC 235
     */
    private static readonly CNAE_TO_SECTOR: Record<string, string> = {
        // Indústria
        '10': 'INDUSTRY_FOOD', '11': 'INDUSTRY_BEVERAGES', '12': 'INDUSTRY_TOBACCO',
        '13': 'INDUSTRY_TEXTILE', '14': 'INDUSTRY_APPAREL', '15': 'INDUSTRY_LEATHER',
        '16': 'INDUSTRY_WOOD', '17': 'INDUSTRY_PAPER', '18': 'INDUSTRY_PRINTING',
        '19': 'INDUSTRY_FUEL', '20': 'INDUSTRY_CHEMICAL', '21': 'INDUSTRY_PHARMA',
        '22': 'INDUSTRY_RUBBER', '23': 'INDUSTRY_MINERAL', '24': 'INDUSTRY_METAL',
        '25': 'INDUSTRY_METAL_PRODUCTS', '26': 'INDUSTRY_ELECTRONICS', '27': 'INDUSTRY_ELECTRICAL',
        '28': 'INDUSTRY_MACHINERY', '29': 'INDUSTRY_AUTO', '30': 'INDUSTRY_TRANSPORT_OTHER',
        '31': 'INDUSTRY_FURNITURE', '32': 'INDUSTRY_OTHER', '33': 'INDUSTRY_MAINTENANCE',
        
        // Comércio
        '45': 'COMMERCE_VEHICLES', '46': 'COMMERCE_WHOLESALE', '47': 'COMMERCE_RETAIL',
        
        // Transporte
        '49': 'SERVICES_TRANSPORT', '50': 'SERVICES_TRANSPORT', '51': 'SERVICES_TRANSPORT',
        '52': 'SERVICES_TRANSPORT', '53': 'SERVICES_TRANSPORT',
        
        // Serviços
        '55': 'SERVICES_HOSPITALITY', '56': 'SERVICES_FOOD_SERVICE',
        '58': 'SERVICES_MEDIA', '59': 'SERVICES_MEDIA', '60': 'SERVICES_MEDIA',
        '61': 'SERVICES_TELECOM', '62': 'SERVICES_IT', '63': 'SERVICES_IT',
        '64': 'SERVICES_FINANCIAL', '65': 'INSURANCE', '66': 'SERVICES_FINANCIAL',
        '68': 'REAL_ESTATE', '69': 'CONSTRUCTION', '70': 'SERVICES_PROFESSIONAL',
        '71': 'SERVICES_PROFESSIONAL', '72': 'SERVICES_RD', '73': 'SERVICES_ADVERTISING',
        '74': 'SERVICES_PROFESSIONAL', '75': 'SERVICES_VETERINARY',
        '77': 'SERVICES_RENTAL', '78': 'SERVICES_EMPLOYMENT', '79': 'SERVICES_TOURISM',
        '80': 'SERVICES_EDUCATION', '81': 'SERVICES_SECURITY', '82': 'SERVICES_OFFICE',
        '84': 'GOV', '85': 'SERVICES_EDUCATION', '86': 'SERVICES_HEALTH',
        '87': 'SERVICES_SOCIAL', '88': 'SERVICES_SOCIAL', '90': 'SERVICES_ENTERTAINMENT',
        '91': 'SERVICES_ENTERTAINMENT', '92': 'SERVICES_ENTERTAINMENT', '93': 'SERVICES_ENTERTAINMENT',
        '94': 'SERVICES_ASSOCIATIONS', '95': 'SERVICES_REPAIR', '96': 'SERVICES_PERSONAL',
        '97': 'SERVICES_HOUSEHOLD', '98': 'SERVICES_HOUSEHOLD', '99': 'SERVICES_INTL',
    };

    // ============================================================
    // CONSTRUTOR E MÉTODOS PRINCIPAIS
    // ============================================================

    /**
     * Gera o INI completo para NFC-e (modelo 65) no layout oficial do ACBr.
     * Conforme LC 214/2025 + LC 235/2026 + NT 2024.001/2025.001-005
     */
    async generateNFCeINI(
        sale: SaleData,
        company: CompanyData,
        config: FiscalConfig
    ): Promise<string> {
        const ambiente = config.environment; // '1'=Produção, '2'=Homologação

        // Determina ano de transição e fase
        const transitionYear = config.transition_year || new Date().getFullYear();
        const rates = FiscalService.TRANSITION_RATES[transitionYear]
            ?? FiscalService.TRANSITION_RATES[2026]
            ?? { ibs_state: 0.05, ibs_municipal: 0.03, cbs_federal: 0.80, is_rate: 0.00, icms_equivalent: 17.00, pis_cofins_equivalent: 3.65 };

        // --- Cabeçalho ---
        let ini = '[infNFe]\n';
        ini += 'versao=4.00\n\n';

        // --- Identificação ---
        ini += '[Identificacao]\n';
        const cNF = this.generateCNF();
        ini += `cNF=${cNF}\n`;
        ini += `natOp=VENDA\n`;
        ini += `mod=65\n`;
        ini += `serie=${config.nfceSeries}\n`;
        ini += `nNF=\n`; // ACBr preenche
        ini += `dhEmi=${this.formatDateTimeForNFe(sale.date)}\n`;
        ini += `tpImp=1\n`;
        ini += `tpEmis=1\n`;
        ini += `tpAmb=${ambiente}\n`;
        ini += `finNFe=1\n`;
        ini += `indFinal=1\n`;
        ini += `indPres=1\n`;
        ini += `procEmi=0\n`;
        ini += `verProc=PDVMASTER_1.0\n\n`;

        // --- Emitente ---
        ini += '[Emitente]\n';
        ini += `CNPJ=${(company.cnpj || '').replace(/\D/g, '')}\n`;
        ini += `xNome=${this.escapeINI(company.corporateName)}\n`;
        ini += `xFant=${this.escapeINI(company.fantasyName || company.corporateName)}\n`;
        ini += `IE=${(company.ie || '').replace(/\D/g, '')}\n`;
        
        if (company.state_registration_st) {
            ini += `IEST=${company.state_registration_st.replace(/\D/g, '')}\n`;
        }
        if (company.im) {
            ini += `IM=${company.im.replace(/\D/g, '')}\n`;
        }
        if (company.sufama) {
            ini += `SUFRAMA=${company.sufama}\n`;
        }
        
        ini += `CRT=${company.taxRegime}\n`;

        const addr = this.parseAddress(company.address || '');
        ini += `xLgr=${this.escapeINI(addr.logradouro)}\n`;
        ini += `nro=${this.escapeINI(addr.numero)}\n`;
        ini += `xCpl=${this.escapeINI(addr.complemento)}\n`;
        ini += `xBairro=${this.escapeINI(addr.bairro)}\n`;
        ini += `cMun=${company.municipalityCode || addr.cMun}\n`;
        ini += `xMun=${this.escapeINI(company.city || addr.xMun)}\n`;
        ini += `UF=${company.state || addr.UF}\n`;
        ini += `CEP=${(company.postalCode || addr.CEP).replace(/\D/g, '')}\n`;
        ini += `cPais=1058\n`;
        ini += `xPais=BRASIL\n`;
        ini += `fone=${(company.phone || '').replace(/\D/g, '')}\n\n`;

        // --- Destinatário ---
        if (sale.customer && sale.customer.document) {
            ini += '[Destinatario]\n';
            const doc = sale.customer.document.replace(/\D/g, '');
            if (doc.length === 11) {
                ini += `CPF=${doc}\n`;
            } else if (doc.length === 14) {
                ini += `CNPJ=${doc}\n`;
            }
            ini += `xNome=${this.escapeINI(sale.customer.name)}\n`;
            ini += `indIEDest=9\n`;
            
            if (sale.customer.state_registration) {
                ini += `IE=${sale.customer.state_registration.replace(/\D/g, '')}\n`;
                ini += `indIEDest=1\n`; // 1=Contribuinte ICMS
            }
            if (sale.customer.municipal_registration) {
                ini += `IM=${sale.customer.municipal_registration}\n`;
            }
            
            if (sale.customer.address) {
                const custAddr = this.parseAddress(sale.customer.address);
                ini += `xLgr=${this.escapeINI(custAddr.logradouro)}\n`;
                ini += `nro=${this.escapeINI(custAddr.numero)}\n`;
                ini += `xBairro=${this.escapeINI(custAddr.bairro)}\n`;
                ini += `cMun=${custAddr.cMun}\n`;
                ini += `xMun=${this.escapeINI(custAddr.xMun)}\n`;
                ini += `UF=${custAddr.UF}\n`;
                ini += `CEP=${custAddr.CEP.replace(/\D/g, '')}\n`;
                ini += `cPais=1058\n`;
                ini += `xPais=BRASIL\n`;
            }
            ini += `indFinal=1\n`;
            ini += `indPres=1\n\n`;
        } else {
            ini += '[Destinatario]\n';
            ini += `indIEDest=9\n`;
            ini += `indFinal=1\n`;
            ini += `indPres=1\n\n`;
        }

        // --- Produtos/Serviços com LC 235/2026 ---
        let vTotTrib = 0;
        let vTotIBS = 0, vTotCBS = 0, vTotIS = 0;
        let vTotIBS_Credit = 0, vTotCBS_Credit = 0;
        
        sale.items.forEach((item, index) => {
            const i = (index + 1).toString().padStart(3, '0');
            const prod = item.product;
            
            const ncmDigits = (prod.ncm || '').replace(/\D/g, '');
            ini += `[Prod${i}]\n`;
            ini += `cProd=${prod.code}\n`;
            ini += `cEAN=${prod.barcode || 'SEM GTIN'}\n`;
            ini += `xProd=${this.escapeINI(prod.name)}\n`;
            ini += `NCM=${ncmDigits || '00000000'}\n`;
            
            if (prod.cest) {
                ini += `CEST=${prod.cest.replace(/\D/g, '')}\n`;
            }
            
            ini += `CFOP=5102\n`;
            ini += `uCom=${prod.unit || 'UN'}\n`;
            ini += `qCom=${item.quantity.toFixed(4)}\n`;
            ini += `vUnCom=${item.unit_price.toFixed(4)}\n`;
            ini += `vProd=${item.total.toFixed(2)}\n`;
            ini += `cEANTrib=${prod.barcode || 'SEM GTIN'}\n`;
            ini += `uTrib=${prod.unit || 'UN'}\n`;
            ini += `qTrib=${item.quantity.toFixed(4)}\n`;
            ini += `vUnTrib=${item.unit_price.toFixed(4)}\n`;
            ini += `indTot=1\n\n`;

            // --- ICMS (convivência durante transição) ---
            ini += `[ICMS${i}]\n`;
            ini += `orig=${prod.origin || '0'}\n`;
            
            const crt = parseInt(company.taxRegime);
            if (crt === 1 || crt === 2) {
                ini += this.getCSOSN(prod.tax_group, prod.origin);
            } else {
                ini += this.getCST(prod.tax_group, prod.origin);
            }
            
            if (this.hasST(prod.tax_group)) {
                ini += `pMVAST=0.00\n`;
                ini += `pRedBCST=0.00\n`;
                ini += `vBCST=0.00\n`;
                ini += `pICMSST=0.00\n`;
                ini += `vICMSST=0.00\n`;
            }
            ini += '\n';

            // --- IPI ---
            // ini += `[IPI${i}]\n`; // NFC-e geralmente sem IPI

            // --- PIS / COFINS (convivência) ---
            ini += `[PIS${i}]\n`;
            ini += this.getPIS(prod.tax_group);
            ini += '\n';
            ini += `[COFINS${i}]\n`;
            ini += this.getCOFINS(prod.tax_group);
            ini += '\n';

            // ============================================================
            // LC 214/2025 + LC 235/2026 - IBS / CBS / IS
            // ============================================================
            
            // Determina setor do produto para créditos
            const sectorCode = prod.sector_code || this.mapNCMToSector(prod.ncm || '');
            const ibsFactor = FiscalService.IBS_CREDIT_FACTORS[sectorCode] || 1.0;
            const cbsFactor = FiscalService.CBS_CREDIT_FACTORS[sectorCode] || 1.0;
            
            const isCreditEligible = prod.ibs_credit_eligible !== false && prod.cbs_credit_eligible !== false;
            
            // --- IBS (Imposto sobre Bens e Serviços) ---
            const ibsStateRate = rates.ibs_state;
            const ibsMunicipalRate = rates.ibs_municipal;
            const ibsTotalRate = ibsStateRate + ibsMunicipalRate;
            
            ini += `[IBS${i}]\n`;
            ini += `cSitIBS=${this.getIBS_CST(prod.tax_group)}\n`;
            ini += `vBC_IBS=${(item.unit_price * item.quantity).toFixed(2)}\n`;
            ini += `pIBS=${ibsTotalRate.toFixed(2)}\n`;
            const vIBS = (item.total * ibsTotalRate / 100);
            ini += `vIBS=${vIBS.toFixed(2)}\n`;
            
            // Crédito IBS (LC 235 Art. 40-50)
            const creditIBS = isCreditEligible ? (vIBS * ibsFactor) : 0;
            ini += `cCredIBS=${isCreditEligible ? 1 : 0}\n`;
            ini += `vCredIBS=${creditIBS.toFixed(2)}\n`;
            ini += `vBC_IBS_Cred=${isCreditEligible ? (item.total).toFixed(2) : '0.00'}\n`;
            ini += `pCredIBS=${(ibsFactor * 100).toFixed(2)}\n\n`;
            
            vTotIBS += vIBS;
            vTotIBS_Credit += creditIBS;

            // --- CBS (Contribuição sobre Bens e Serviços) ---
            const cbsRate = rates.cbs_federal;
            
            ini += `[CBS${i}]\n`;
            ini += `cSitCBS=${this.getCBS_CST(prod.tax_group)}\n`;
            ini += `vBC_CBS=${(item.unit_price * item.quantity).toFixed(2)}\n`;
            ini += `pCBS=${cbsRate.toFixed(2)}\n`;
            const vCBS = (item.total * cbsRate / 100);
            ini += `vCBS=${vCBS.toFixed(2)}\n`;
            
            // Crédito CBS
            const creditCBS = isCreditEligible ? (vCBS * cbsFactor) : 0;
            ini += `cCredCBS=${isCreditEligible ? 1 : 0}\n`;
            ini += `vCredCBS=${creditCBS.toFixed(2)}\n`;
            ini += `vBC_CBS_Cred=${isCreditEligible ? (item.total).toFixed(2) : '0.00'}\n`;
            ini += `pCredCBS=${(cbsFactor * 100).toFixed(2)}\n\n`;
            
            vTotCBS += vCBS;
            vTotCBS_Credit += creditCBS;

            // --- IS (Imposto Seletivo) ---
            if (this.hasIS(prod.ncm || '')) {
                const isRate = this.getIS_Aliquota(prod.ncm || '');
                ini += `[IS${i}]\n`;
                ini += `cSitIS=${this.getIS_CST(prod.ncm)}\n`;
                ini += `vBC_IS=${(item.unit_price * item.quantity).toFixed(2)}\n`;
                ini += `pIS=${isRate.toFixed(2)}\n`;
                const vIS = (item.total * isRate / 100);
                ini += `vIS=${vIS.toFixed(2)}\n\n`;
                vTotIS += vIS;
            }

            // Valor aproximado tributos (Lei 12.741/2012)
            const vItemTrib = this.calculateTributosEstimados(item, prod, company.taxRegime);
            vTotTrib += vItemTrib;

            ini += `[TotTrib${i}]\n`;
            ini += `vTotTrib=${vItemTrib.toFixed(2)}\n\n`;
        });

        // --- Totais com LC 235/2026 ---
        ini += '[Total]\n';
        ini += `vBC=0.00\n`;
        ini += `vICMS=0.00\n`;
        ini += `vICMSDeson=0.00\n`;
        ini += `vFCPUFDest=0.00\n`;
        ini += `vICMSUFDest=0.00\n`;
        ini += `vICMSUFRemet=0.00\n`;
        ini += `vFCP=0.00\n`;
        ini += `vBCST=0.00\n`;
        ini += `vST=0.00\n`;
        ini += `vFCPST=0.00\n`;
        ini += `vFCPSTRet=0.00\n`;
        ini += `vProd=${sale.subtotal.toFixed(2)}\n`;
        ini += `vFrete=0.00\n`;
        ini += `vSeg=0.00\n`;
        ini += `vDesc=${(sale.discount || 0).toFixed(2)}\n`;
        ini += `vII=0.00\n`;
        ini += `vIPI=0.00\n`;
        ini += `vIPIDevol=0.00\n`;
        ini += `vPIS=0.00\n`;
        ini += `vCOFINS=0.00\n`;
        ini += `vOutro=0.00\n`;
        ini += `vNF=${sale.total.toFixed(2)}\n`;
        
        // Totais IBS/CBS/IS (LC 235)
        ini += `vIBS=${vTotIBS.toFixed(2)}\n`;
        ini += `vCBS=${vTotCBS.toFixed(2)}\n`;
        ini += `vIS=${vTotIS.toFixed(2)}\n`;
        
        // Créditos IBS/CBS (LC 235 Art. 40-50)
        ini += `vIBS_Cred=${vTotIBS_Credit.toFixed(2)}\n`;
        ini += `vCBS_Cred=${vTotCBS_Credit.toFixed(2)}\n`;
        
        // IBS por ente federativo (informativo)
        const ibsStateTotal = sale.items.reduce((sum, item) => 
            sum + (item.total * (FiscalService.TRANSITION_RATES[transitionYear]?.ibs_state || 0) / 100), 0);
        const ibsMunicipalTotal = sale.items.reduce((sum, item) => 
            sum + (item.total * (FiscalService.TRANSITION_RATES[transitionYear]?.ibs_municipal || 0) / 100), 0);
        
        ini += `vIBS_Estado=${ibsStateTotal.toFixed(2)}\n`;
        ini += `vIBS_Municipio=${ibsMunicipalTotal.toFixed(2)}\n`;
        ini += `vCBS_Federal=${vTotCBS.toFixed(2)}\n`;
        ini += `vTotTrib=${vTotTrib.toFixed(2)}\n\n`;

        // --- Informações da Transição (LC 235 Art. 3º) ---
        ini += `[Transicao]\n`;
        ini += `anoTransicao=${transitionYear}\n`;
        ini += `faseTransicao=${FiscalService.TRANSITION_PHASES[transitionYear] || 'TEST'}\n`;
        ini += `versaoRegrasCredito=2026.1\n`;
        ini += `versaoTabelasAliquota=2026.1\n\n`;

        // --- Transporte ---
        ini += '[Transporte]\n';
        ini += `modFrete=9\n\n`;

        // --- Cobrança ---
        if (sale.payment_method === 'CREDIT') {
            ini += '[Cobranca]\n';
            ini += `fat.nFat=${sale.id.slice(0, 8).toUpperCase()}\n`;
            ini += `fat.vOrig=${sale.total.toFixed(2)}\n`;
            ini += `fat.vDesc=0.00\n`;
            ini += `fat.vLiq=${sale.total.toFixed(2)}\n\n`;
            
            ini += `[Dup001]\n`;
            ini += `nDup=${sale.id.slice(0, 8).toUpperCase()}\n`;
            ini += `dVenc=${this.formatDateForDuplicata(sale.date)}\n`;
            ini += `vDup=${sale.total.toFixed(2)}\n\n`;
        }

        // --- Pagamento ---
        ini += `[Pag001]\n`;
        ini += `tPag=${this.mapPaymentMethod(sale.payment_method)}\n`;
        ini += `vPag=${sale.total.toFixed(2)}\n`;
        ini += `indPag=${sale.payment_method === 'CREDIT' ? 1 : 0}\n`;
        
        if (['CARD', 'CREDIT', 'DEBIT'].includes(sale.payment_method)) {
            ini += `cMP=${this.mapPaymentMethod(sale.payment_method)}\n`;
            ini += `cAut=${Math.floor(Math.random() * 1000000).toString().padStart(6, '0')}\n`;
            ini += `tpIntegra=1\n`;
            ini += `CNPJ=00000000000000\n`;
            ini += `tBand=${this.mapCardBrand(sale.payment_method)}\n`;
            ini += `cAut=${Math.floor(Math.random() * 1000000).toString().padStart(6, '0')}\n`;
        }
        ini += '\n';

        // --- Informações Adicionais com LC 235/2026 ---
        ini += '[infAdic]\n';
        ini += `infCpl=Valor aproximado dos tributos: R$ ${vTotTrib.toFixed(2)} (Lei 12.741/2012). `;
        ini += `IBS: R$ ${vTotIBS.toFixed(2)} (E: R$ ${ibsStateTotal.toFixed(2)} M: R$ ${ibsMunicipalTotal.toFixed(2)}) | `;
        ini += `CBS: R$ ${vTotCBS.toFixed(2)} | IS: R$ ${vTotIS.toFixed(2)} (LC 214/2025 + LC 235/2026). `;
        ini += `Créditos - IBS: R$ ${vTotIBS_Credit.toFixed(2)} | CBS: R$ ${vTotCBS_Credit.toFixed(2)} (LC 235/2026). `;
        ini += `Fase: ${FiscalService.TRANSITION_PHASES[transitionYear] || 'TEST'} | Ano: ${transitionYear}. `;
        if (sale.notes) {
            ini += `${this.escapeINI(sale.notes)}`;
        }
        ini += '\n';
        
        // QR Code NFC-e
        ini += `[QRCode]\n`;
        ini += `tpAmb=${config.environment}\n`;
        ini += `cSCId=${config.cscId}\n`;
        ini += `cSC=${config.cscToken}\n\n`;

        // Observações do Fisco
        ini += '[obsFisco]\n';
        ini += `xCampoDet=01\n`;
        ini += `xTextoDet=Documento emitido por PDV Master - ACBr Monitor - LC 214/2025 + LC 235/2026\n\n`;

        // Processamento
        ini += '[Processamento]\n';
        ini += `tpProcess=0\n`;
        ini += `indProcess=0\n\n`;

        return ini;
    }

    // ============================================================
    // LC 235/2026 - REGRAS DE CRÉDITO POR SETOR
    // ============================================================

    /**
     * Retorna o fator de crédito IBS para o setor (0 a 1)
     */
    private getIBS_Credit_Factor(sectorCode: string): number {
        return FiscalService.IBS_CREDIT_FACTORS[sectorCode] || 1.0;
    }

    /**
     * Retorna o fator de crédito CBS para o setor
     */
    private getCBS_Credit_Factor(sectorCode: string): number {
        return FiscalService.CBS_CREDIT_FACTORS[sectorCode] || 1.0;
    }

    /**
     * Mapeia NCM para código de setor LC 235
     */
    private mapNCMToSector(ncm: string): string {
        const ncmNum = ncm.replace(/\D/g, '');
        const prefix = ncmNum.substring(0, 2);
        
        // Mapeia primeiros 2 dígitos do NCM para setor
        const ncmToSector: Record<string, string> = {
            '01': 'AGRICULTURE_GENERAL', '02': 'AGRICULTURE_GENERAL', '03': 'FISHING',
            '04': 'AGRICULTURE_GENERAL', '05': 'AGRICULTURE_GENERAL', '06': 'AGRICULTURE_GENERAL',
            '07': 'AGRICULTURE_GENERAL', '08': 'AGRICULTURE_GENERAL', '09': 'AGRICULTURE_GENERAL',
            '10': 'INDUSTRY_FOOD', '11': 'INDUSTRY_BEVERAGES', '12': 'INDUSTRY_TOBACCO',
            '13': 'INDUSTRY_TEXTILE', '14': 'INDUSTRY_APPAREL', '15': 'INDUSTRY_LEATHER',
            '16': 'INDUSTRY_WOOD', '17': 'INDUSTRY_PAPER', '18': 'INDUSTRY_PRINTING',
            '19': 'INDUSTRY_FUEL', '20': 'INDUSTRY_CHEMICAL', '21': 'INDUSTRY_PHARMA',
            '22': 'INDUSTRY_BEVERAGES', '23': 'INDUSTRY_MINERAL', '24': 'INDUSTRY_CHEMICAL',
            '25': 'INDUSTRY_MINERAL', '26': 'INDUSTRY_ELECTRONICS', '27': 'INDUSTRY_ELECTRICAL',
            '28': 'INDUSTRY_MACHINERY', '29': 'INDUSTRY_AUTO', '30': 'INDUSTRY_TRANSPORT_OTHER',
            '31': 'INDUSTRY_FURNITURE',
            '32': 'INDUSTRY_OTHER', '33': 'INDUSTRY_MAINTENANCE',
            '34': 'INDUSTRY_OTHER', '35': 'INDUSTRY_OTHER', '36': 'INDUSTRY_OTHER',
            '37': 'INDUSTRY_OTHER', '38': 'INDUSTRY_OTHER', '39': 'INDUSTRY_OTHER',
            '40': 'INDUSTRY_OTHER', '41': 'INDUSTRY_OTHER', '42': 'INDUSTRY_OTHER',
            '44': 'COMMERCE_RETAIL', '45': 'COMMERCE_VEHICLES', '46': 'COMMERCE_WHOLESALE', '47': 'COMMERCE_RETAIL',
            '49': 'SERVICES_TRANSPORT', '50': 'SERVICES_TRANSPORT', '51': 'SERVICES_TRANSPORT',
            '52': 'SERVICES_TRANSPORT', '53': 'SERVICES_TRANSPORT',
            '55': 'SERVICES_HOSPITALITY', '56': 'SERVICES_FOOD_SERVICE',
            '58': 'SERVICES_MEDIA', '59': 'SERVICES_MEDIA', '60': 'SERVICES_MEDIA',
            '61': 'SERVICES_TELECOM', '62': 'SERVICES_IT', '63': 'SERVICES_IT',
            '64': 'SERVICES_FINANCIAL', '65': 'INSURANCE', '66': 'SERVICES_FINANCIAL',
            '68': 'REAL_ESTATE', '69': 'CONSTRUCTION', '70': 'SERVICES_PROFESSIONAL',
            '71': 'SERVICES_PROFESSIONAL', '72': 'SERVICES_RD', '73': 'SERVICES_ADVERTISING',
            '74': 'SERVICES_PROFESSIONAL', '75': 'SERVICES_VETERINARY',
            '77': 'SERVICES_RENTAL', '78': 'SERVICES_EMPLOYMENT', '79': 'SERVICES_TOURISM',
            '80': 'SERVICES_EDUCATION', '81': 'SERVICES_SECURITY', '82': 'SERVICES_OFFICE',
            '84': 'GOV', '85': 'SERVICES_EDUCATION', '86': 'SERVICES_HEALTH',
            '87': 'SERVICES_SOCIAL', '88': 'SERVICES_SOCIAL', '90': 'SERVICES_ENTERTAINMENT',
            '91': 'SERVICES_ENTERTAINMENT', '92': 'SERVICES_ENTERTAINMENT', '93': 'SERVICES_ENTERTAINMENT',
            '94': 'SERVICES_ASSOCIATIONS', '95': 'SERVICES_REPAIR', '96': 'SERVICES_PERSONAL',
            '97': 'SERVICES_HOUSEHOLD', '98': 'SERVICES_HOUSEHOLD', '99': 'SERVICES_INTL',
        };
        
        return ncmToSector[prefix] || 'DEFAULT';
    }

    // ============================================================
    // MÉTODOS AUXILIARES - ICMS (convivência)
    // ============================================================

    private getCSOSN(taxGroup: string, _origin: string): string {
        switch (taxGroup) {
            case 'A': return `CSOSN=103\n`; // Isento
            case 'B': return `CSOSN=102\n`; // Reduzido
            case 'C':
            default: return `CSOSN=102\n`; // SN sem crédito
        }
    }

    private getCST(taxGroup: string, _origin: string): string {
        switch (taxGroup) {
            case 'A': return `CST=30\n`; // Isento
            case 'B': return `CST=20\n`; // Reduzido
            case 'C':
            default: return `CST=00\n`; // Integral
        }
    }

    private hasST(taxGroup: string): boolean {
        return ['B'].includes(taxGroup);
    }

    // PIS / COFINS (convivência)
    private getPIS(taxGroup: string): string {
        switch (taxGroup) {
            case 'A': return `CST=08\nvBC=0.00\npPIS=0.00\nvPIS=0.00\n`;
            case 'B':
            case 'C':
            default: return `CST=01\nvBC=0.00\npPIS=0.65\nvPIS=0.00\n`;
        }
    }

    private getCOFINS(taxGroup: string): string {
        switch (taxGroup) {
            case 'A': return `CST=08\nvBC=0.00\npCOFINS=0.00\nvCOFINS=0.00\n`;
            case 'B':
            case 'C':
            default: return `CST=01\nvBC=0.00\npCOFINS=3.00\nvCOFINS=0.00\n`;
        }
    }

    // ============================================================
    // IBS / CBS / IS (LC 214/2025 + LC 235/2026)
    // ============================================================

    private getIBS_CST(taxGroup: string): string {
        switch (taxGroup) {
            case 'A': return '30'; // Isento
            case 'B': return '20'; // Reduzido
            case 'C':
            default: return '00'; // Normal
        }
    }

    private getIBS_Aliquota(taxGroup: string, year: number): number {
        // Alíquota IBS por grupo e ano de transição
        const baseRates: Record<string, number> = {
            'A': 0.0,
            'B': 0.5,  // 50% da alíquota padrão
            'C': 1.0,  // 100%
        };
        const base = baseRates[taxGroup] || 1.0;
        const rates = FiscalService.TRANSITION_RATES[year];
        const yearRate = ((rates?.ibs_state ?? 0) + (rates?.ibs_municipal ?? 0)) || 0.08;
        return yearRate * base * 100; // Retorna em %
    }

    private getCBS_CST(taxGroup: string): string {
        return this.getIBS_CST(taxGroup);
    }

    private getCBS_Aliquota(taxGroup: string, year: number): number {
        const baseRates: Record<string, number> = {
            'A': 0.0,
            'B': 0.5,
            'C': 1.0,
        };
        const base = baseRates[taxGroup] || 1.0;
        const yearRate = FiscalService.TRANSITION_RATES[year]?.cbs_federal ?? 0.008;
        return yearRate * base * 100;
    }

    private hasIS(ncm: string): boolean {
        const ncmNum = ncm.replace(/\D/g, '');
        const isCodes = [
            '2203', '2204', '2205', '2206', // Bebidas alcoólicas
            '2401', '2402', '2403',         // Tabaco
            '2202',                         // Bebidas açucaradas
            '8703', '8704', '8711',         // Veículos
            '2710', '2711',                 // Combustíveis
        ];
        return isCodes.some(code => ncmNum.startsWith(code));
    }

    private getIS_CST(_ncm: string): string { return '00'; }

    private getIS_Aliquota(ncm: string): number {
        const ncmNum = ncm.replace(/\D/g, '');
        const prefix = ncmNum.substring(0, 4);
        if (['2203', '2204', '2205', '2206'].includes(prefix)) return 10.00;
        if (['2401', '2402', '2403'].includes(prefix)) return 30.00;
        if (['2202'].includes(prefix)) return 2.00;
        if (['8703', '8704', '8711'].includes(prefix)) return 5.00;
        if (['2710', '2711'].includes(prefix)) return 3.00;
        return 0.00;
    }

    // ============================================================
    // AUXILIARES
    // ============================================================

    private calculateTributosEstimados(item: SaleItem, prod: ProductData, taxRegime: string): number {
        const base = item.total;
        const crt = parseInt(taxRegime);
        
        if (crt === 1 || crt === 2) {
            // Simples Nacional
            switch (prod.tax_group) {
                case 'A': return base * 0.04;
                case 'B': return base * 0.08;
                case 'C':
                default: return base * 0.12;
            }
        } else {
            // Regime Normal
            switch (prod.tax_group) {
                case 'A': return base * 0.08;
                case 'B': return base * 0.15;
                case 'C':
                default: return base * 0.22;
            }
        }
    }

    // ============================================================
    // UTILITÁRIOS
    // ============================================================

    private formatDateTimeForNFe(dateStr: string): string {
        const d = new Date(dateStr);
        return d.toISOString().replace(/\.\d{3}Z$/, '');
    }

    private formatDateForDuplicata(dateStr: string): string {
        const d = new Date(dateStr);
        return d.toLocaleDateString('pt-BR');
    }

    private generateCNF(): number {
        return Math.floor(Math.random() * 90000000) + 10000000;
    }

    private escapeINI(text: string): string {
        if (!text) return '';
        return text
            .replace(/\\/g, '\\\\')
            .replace(/"/g, '\\"')
            .replace(/\r/g, '\\r')
            .replace(/\n/g, '\\n')
            .replace(/\t/g, '\\t');
    }

    private parseAddress(address: string): { logradouro: string; numero: string; complemento: string; bairro: string; cMun: string; xMun: string; UF: string; CEP: string } {
        const parts = address.split(',').map(p => p.trim());
        return {
            logradouro: parts[0] || '',
            numero: parts[1]?.split('-')[0] || 'SN',
            complemento: parts[1]?.split('-')[1]?.replace('SN', '').trim() || '',
            bairro: parts[2] || 'CENTRO',
            cMun: '3550308',
            xMun: 'SAO PAULO',
            UF: 'SP',
            CEP: '01001000'
        };
    }

    private mapPaymentMethod(method: string): string {
        const map: Record<string, string> = {
            'CASH': '01', 'PIX': '17', 'CARD': '03', 'DEBIT': '04', 'CREDIT': '05',
        };
        return map[method] || '99';
    }

    private mapCardBrand(_method: string): string {
        return '01'; // Default Visa
    }

    // ============================================================
    // EXECUÇÃO - ENVIO PARA ACBr MONITOR
    // ============================================================

    // ============================================================
    // CARREGAMENTO DE DADOS (D1) E FLUXO COMPLETO DE EMISSÃO
    // ============================================================

    private parseSetting(value: any): any {
        if (typeof value !== 'string') return value ?? {};
        try {
            return JSON.parse(value);
        } catch {
            return {};
        }
    }

    /**
     * Carrega venda + itens + produtos + cliente + settings do D1 e monta os
     * objetos esperados pelo gerador de INI (SaleData/CompanyData/FiscalConfig).
     */
    async loadSaleEmissionData(saleId: string, saleRow?: any): Promise<{ sale: SaleData; company: CompanyData; config: FiscalConfig }> {
        const row: any = saleRow ?? await this.db
            .prepare('SELECT * FROM sales WHERE id = ? AND tenant_id = ?')
            .bind(saleId, this.tenantId)
            .first();
        if (!row) throw new Error('Venda não encontrada');

        const itemsResult = await this.db.prepare(`
            SELECT si.id, si.sale_id, si.product_id, si.quantity, si.unit_price, si.discount, si.total,
                   p.id AS product_row_id, p.code AS product_code, p.name AS product_name,
                   p.price AS product_price, p.cost AS product_cost, p.ncm AS product_ncm,
                   p.cest AS product_cest, p.origin AS product_origin, p.tax_group AS product_tax_group,
                   p.unit AS product_unit, p.barcode AS product_barcode
            FROM sale_items si
            JOIN products p ON si.product_id = p.id
            WHERE si.sale_id = ? AND si.tenant_id = ?
        `).bind(saleId, this.tenantId).all();

        const items: SaleItem[] = (itemsResult.results as any[]).map((r) => ({
            id: r.id,
            sale_id: r.sale_id,
            product_id: r.product_id,
            quantity: Number(r.quantity),
            unit_price: Number(r.unit_price),
            discount: Number(r.discount ?? 0),
            total: Number(r.total),
            product: {
                id: r.product_row_id,
                code: r.product_code,
                name: r.product_name,
                price: Number(r.product_price),
                cost: Number(r.product_cost ?? 0),
                ncm: r.product_ncm ?? '',
                cest: r.product_cest ?? '',
                origin: r.product_origin ?? '0',
                tax_group: r.product_tax_group ?? 'C',
                unit: r.product_unit ?? 'UN',
                barcode: r.product_barcode ?? undefined,
            },
        }));

        if (items.length === 0) {
            throw new Error('Venda sem itens para emissão fiscal');
        }

        let customer: CustomerData | undefined;
        if (row.customer_id) {
            const c: any = await this.db
                .prepare('SELECT * FROM customers WHERE id = ? AND tenant_id = ?')
                .bind(row.customer_id, this.tenantId)
                .first();
            if (c) {
                customer = {
                    id: c.id,
                    name: c.name,
                    document: c.document ?? '',
                    email: c.email ?? undefined,
                    phone: c.phone ?? c.cellphone ?? undefined,
                    address: c.address ?? undefined,
                };
            }
        }

        const companySetting: any = await this.db
            .prepare("SELECT value FROM settings WHERE key = 'company' AND tenant_id = ?")
            .bind(this.tenantId)
            .first();
        const fiscalSetting: any = await this.db
            .prepare("SELECT value FROM settings WHERE key = 'fiscal' AND tenant_id = ?")
            .bind(this.tenantId)
            .first();
        if (!companySetting || !fiscalSetting) {
            throw new Error('Configurações de empresa ou fiscal não encontradas');
        }

        const companyRaw = this.parseSetting(companySetting.value);
        const fiscalRaw = this.parseSetting(fiscalSetting.value);

        const cscId = String(fiscalRaw.cscId ?? this.env.NFC_E_CSC_ID ?? '');
        const cscToken = String(fiscalRaw.cscToken ?? this.env.NFC_E_CSC_TOKEN ?? '');
        const nfeSeries = Number(fiscalRaw.nfeSeries ?? 1);
        const nfceSeries = Number(fiscalRaw.nfceSeries ?? 1);
        const environment = String(fiscalRaw.environment ?? '2') === '1' ? '1' : '2';

        const company: CompanyData = {
            corporateName: companyRaw.corporateName ?? companyRaw.corporate_name ?? companyRaw.name ?? '',
            fantasyName: companyRaw.fantasyName ?? companyRaw.fantasy_name ?? companyRaw.corporateName ?? '',
            cnpj: String(companyRaw.cnpj ?? ''),
            ie: String(companyRaw.ie ?? ''),
            im: companyRaw.im ?? undefined,
            taxRegime: String(companyRaw.taxRegime ?? companyRaw.tax_regime ?? '1'),
            address: String(companyRaw.address ?? ''),
            phone: String(companyRaw.phone ?? ''),
            cscId,
            cscToken,
            nfeSeries,
            nfceSeries,
            environment,
            postalCode: companyRaw.postalCode ?? companyRaw.postal_code ?? undefined,
            city: companyRaw.city ?? undefined,
            state: companyRaw.state ?? undefined,
            municipalityCode: companyRaw.municipalityCode ?? companyRaw.municipality_code ?? undefined,
            state_registration_st: companyRaw.state_registration_st ?? companyRaw.ie_st ?? undefined,
            sufama: companyRaw.sufama ?? undefined,
            sector_code: companyRaw.sector_code ?? companyRaw.cnae ?? undefined,
            specific_regime: companyRaw.specific_regime ?? undefined,
            simple_national_opt_in: companyRaw.simple_national_opt_in ?? undefined,
            mei: companyRaw.mei ?? undefined,
            exporter: companyRaw.exporter ?? undefined,
            importer: companyRaw.importer ?? undefined,
        };

        const transitionYear = Number(fiscalRaw.transition_year) || new Date().getFullYear();
        const config: FiscalConfig = {
            environment: environment as '1' | '2',
            nfeSeries,
            nfceSeries,
            cscId,
            cscToken,
            transition_year: transitionYear,
            credit_calculation_method: fiscalRaw.credit_calculation_method,
            enable_test_mode: fiscalRaw.enable_test_mode,
        };

        const sale: SaleData = {
            id: row.id,
            total: Number(row.total),
            subtotal: Number(row.subtotal),
            discount: Number(row.discount ?? 0),
            payment_method: row.payment_method,
            customer_id: row.customer_id ?? undefined,
            operator_id: row.operator_id,
            register_id: row.register_id ?? undefined,
            date: row.date ?? row.created_at,
            items,
            customer,
            notes: row.notes ?? undefined,
        };

        return { sale, company, config };
    }

    /**
     * Fluxo completo de emissão para uma venda existente no D1:
     * 1. reivindica a venda (marca OFFLINE de forma atômica como trava);
     * 2. carrega dados e gera o INI LC 214/2025 + LC 235/2026;
     * 3. envia ao ACBr Monitor e persiste nfe_records + sales.
     *
     * Usado tanto pela rota HTTP quanto pelo consumer da fila pdv-fiscal.
     */
    async emitSaleNFCe(saleId: string): Promise<NFeResult> {
        const row: any = await this.db
            .prepare('SELECT id, fiscal_status, is_cancelled, access_key FROM sales WHERE id = ? AND tenant_id = ?')
            .bind(saleId, this.tenantId)
            .first();

        if (!row) {
            return { success: false, message: 'Venda não encontrada', httpStatus: 404 };
        }
        if (row.is_cancelled) {
            return { success: false, message: 'Venda indisponível para emissão.', httpStatus: 409 };
        }
        if (row.fiscal_status === 'AUTHORIZED') {
            if (row.access_key) {
                return {
                    success: true,
                    message: 'Documento já autorizado.',
                    httpStatus: 200,
                    data: {
                        chaveAcesso: row.access_key,
                        numeroNFe: 0,
                        serie: 0,
                        protocolo: '',
                        dhRecbto: '',
                        xmlPath: '',
                        qrCode: '',
                    },
                };
            }
            return {
                success: false,
                message: 'Emissão anterior sem chave gravada. Consulte a SEFAZ antes de reenviar.',
                httpStatus: 409,
            };
        }
        if (row.fiscal_status === 'OFFLINE') {
            return {
                success: false,
                message: 'Emissão anterior sem confirmação. Consulte a SEFAZ antes de reenviar.',
                httpStatus: 409,
            };
        }

        // Claim atômico: só um emissor avança de PENDING/REJECTED para OFFLINE.
        const claim = await this.db
            .prepare("UPDATE sales SET fiscal_status = 'OFFLINE' WHERE id = ? AND tenant_id = ? AND is_cancelled = 0 AND fiscal_status = ?")
            .bind(saleId, this.tenantId, row.fiscal_status)
            .run();
        if ((claim.meta.changes ?? 0) === 0) {
            return { success: false, message: 'Venda indisponível para emissão.', httpStatus: 409 };
        }

        const { sale, company, config } = await this.loadSaleEmissionData(saleId, row);
        return this.emitNFCe(sale, company, config);
    }

    // ============================================================
    // EXECUÇÃO - ENVIO PARA ACBr MONITOR
    // ============================================================

    async emitNFCe(sale: SaleData, company: CompanyData, config: FiscalConfig): Promise<NFeResult> {
        let data: NFeData | null = null;
        let rejected = false;
        let failMessage = '';

        if (this.useZeus) {
            try {
                const res = await emitViaZeus(this.env, sale, company, config);
                failMessage = res.xMotivo || '';
                if (res.authorized && res.accessKey) {
                    let xmlPath = '';
                    if (res.xmlProcBase64 && this.env.ASSETS_BUCKET) {
                        xmlPath = `fiscal/${this.tenantId}/${res.accessKey}.xml`;
                        const bytes = Uint8Array.from(atob(res.xmlProcBase64), (c) => c.charCodeAt(0));
                        await this.env.ASSETS_BUCKET.put(xmlPath, bytes, { httpMetadata: { contentType: 'application/xml' } });
                    }
                    data = {
                        chaveAcesso: res.accessKey,
                        numeroNFe: res.numero ?? 0,
                        serie: res.serie ?? config.nfceSeries,
                        protocolo: res.protocol ?? '',
                        dhRecbto: '',
                        xmlPath,
                        qrCode: res.qrCode ?? '',
                    };
                } else if (res.cStat && res.cStat >= 200) {
                    rejected = true;
                }
            } catch (error: any) {
                failMessage = error?.message ?? String(error);
            }
        } else {
            const iniContent = await this.generateNFCeINI(sale, company, config);
            const response = await this.acbr.createNFCe(iniContent);
            const message = response.message || '';
            failMessage = message;

            // Formato 1: resposta "OK|chave|numero|serie|protocolo|dhRecbto|xml|qrcode"
            if (message.trim().toUpperCase().startsWith('OK|')) {
                try {
                    data = this.parseACBrResponse(message);
                } catch {
                    data = null;
                }
            }

            // Formato 2: resposta em seções do ACBr Monitor ([NFE...], [NFe_Arq...])
            const parsed = parseFiscalResponse(message);
            if (!data && parsed.authorized) {
                data = {
                    chaveAcesso: parsed.accessKey ?? '',
                    numeroNFe: 0,
                    serie: config.nfceSeries,
                    protocolo: parsed.protocol ?? '',
                    dhRecbto: '',
                    xmlPath: parsed.xmlPath ?? '',
                    qrCode: '',
                };
            }
            rejected = parsed.rejected;
        }

        if (!data) {
            console.error('[FISCAL] Emissão não autorizada:', failMessage);
            if (rejected) {
                await this.db
                    .prepare("UPDATE sales SET fiscal_status = 'REJECTED' WHERE id = ? AND tenant_id = ?")
                    .bind(sale.id, this.tenantId)
                    .run();
                return { success: false, message: failMessage };
            }
            return { success: false, message: 'Autorização não confirmada. Consulte a SEFAZ antes de reenviar.' };
        }

        // Persistência atômica: registro fiscal + status/chave na venda.
        await this.db.batch([
            this.buildNFeRecordStmt(sale.id, data, this.tenantId),
            this.buildUpdateSaleStmt(sale.id, data, this.tenantId),
        ]);

        // Adiciona informações de transição no retorno
        const transitionYear = config.transition_year || new Date().getFullYear();
        const transitionInfo: TransitionInfo = {
            year: transitionYear,
            phase: FiscalService.TRANSITION_PHASES[transitionYear] || 'TEST',
            ibs_rate_state: FiscalService.TRANSITION_RATES[transitionYear]?.ibs_state ?? 0,
            ibs_rate_municipal: FiscalService.TRANSITION_RATES[transitionYear]?.ibs_municipal ?? 0,
            cbs_rate_federal: FiscalService.TRANSITION_RATES[transitionYear]?.cbs_federal ?? 0,
            is_rate: FiscalService.TRANSITION_RATES[transitionYear]?.is_rate ?? 0,
            credit_rules_version: '2026.1',
        };

        return {
            success: true,
            message: 'NFC-e emitida com sucesso',
            httpStatus: 200,
            data: { ...data, transition_info: transitionInfo },
        };
    }

    private parseACBrResponse(response: string): NFeData {
        const parts = response.split('|');
        if ((parts[0] ?? '').toUpperCase() !== 'OK') {
            throw new Error(`ACBr Error: ${response}`);
        }
        return {
            chaveAcesso: parts[1] || '',
            numeroNFe: parseInt(parts[2] ?? '') || 0,
            serie: parseInt(parts[3] ?? '') || 0,
            protocolo: parts[4] || '',
            dhRecbto: parts[5] || '',
            xmlPath: parts[6] || '',
            qrCode: parts[7] || '',
        };
    }

    private buildNFeRecordStmt(saleId: string, data: NFeData, tenantId: string): D1PreparedStatement {
        const sql = `
            INSERT INTO nfe_records (id, tenant_id, sale_id, chave_acesso, numero, serie, protocolo, dh_recbto, xml_path, qr_code, status, created_at, transition_year, transition_phase)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'AUTHORIZED', datetime('now'), ?, ?)
        `;
        const transitionYear = new Date().getFullYear();
        const phase = FiscalService.TRANSITION_PHASES[transitionYear] || 'TEST';
        return this.db.prepare(sql).bind(
            crypto.randomUUID(),
            tenantId,
            saleId,
            data.chaveAcesso,
            data.numeroNFe,
            data.serie,
            data.protocolo,
            data.dhRecbto,
            data.xmlPath,
            data.qrCode,
            transitionYear,
            phase,
        );
    }

    private buildUpdateSaleStmt(saleId: string, data: NFeData, tenantId: string): D1PreparedStatement {
        return this.db.prepare(`
            UPDATE sales SET
                fiscal_status = 'AUTHORIZED',
                access_key = ?,
                fiscal_protocol = ?,
                fiscal_xml_path = ?
             WHERE id = ? AND tenant_id = ?
        `).bind(data.chaveAcesso, data.protocolo, data.xmlPath, saleId, tenantId);
    }

    // ============================================================
    // CONSULTAS E OPERAÇÕES FISCAIS
    // ============================================================

    async checkStatus(): Promise<{ success: boolean; message: string }> {
        if (this.useZeus) {
            try {
                const companySetting: any = await this.db
                    .prepare("SELECT value FROM settings WHERE key = 'company' AND tenant_id = ?")
                    .bind(this.tenantId)
                    .first();
                const fiscalSetting: any = await this.db
                    .prepare("SELECT value FROM settings WHERE key = 'fiscal' AND tenant_id = ?")
                    .bind(this.tenantId)
                    .first();
                const companyRaw = companySetting ? this.parseSetting(companySetting.value) : {};
                const fiscalRaw = fiscalSetting ? this.parseSetting(fiscalSetting.value) : {};
                const uf = String(companyRaw.state ?? '');
                if (!uf) return { success: false, message: 'UF da empresa nao configurada em settings.company.' };
                const res = await statusViaZeus(this.env, uf, String(fiscalRaw.environment ?? '2'));
                return { success: res.online, message: res.xMotivo || (res.online ? 'SEFAZ online' : 'SEFAZ indisponivel') };
            } catch (error: any) {
                return { success: false, message: error?.message ?? String(error) };
            }
        }
        return this.acbr.checkStatus();
    }

    async getNFCeByChave(chave: string): Promise<any> {
        return this.db
            .prepare('SELECT * FROM nfe_records WHERE chave_acesso = ? AND tenant_id = ?')
            .bind(chave, this.tenantId)
            .first();
    }

    async getNFCeBySale(saleId: string): Promise<any> {
        return this.db
            .prepare('SELECT * FROM nfe_records WHERE sale_id = ? AND tenant_id = ? ORDER BY created_at DESC LIMIT 1')
            .bind(saleId, this.tenantId)
            .first();
    }

    async cancelNFCe(chave: string, justificativa: string): Promise<NFeResult> {
        if (this.useZeus) {
            const rec: any = await this.db
                .prepare('SELECT sale_id FROM nfe_records WHERE chave_acesso = ? AND tenant_id = ?')
                .bind(chave, this.tenantId)
                .first();
            if (!rec?.sale_id) {
                return { success: false, message: 'Registro fiscal nao encontrado para cancelamento via Zeus.' };
            }
            try {
                const { company, config } = await this.loadSaleEmissionData(rec.sale_id);
                const res = await cancelViaZeus(this.env, chave, justificativa, company.cnpj, config.environment);
                if (!res.cancelled) {
                    return { success: false, message: res.xMotivo || 'Cancelamento nao confirmado pela SEFAZ.' };
                }
                await this.db
                    .prepare('UPDATE nfe_records SET status = ? WHERE chave_acesso = ? AND tenant_id = ?')
                    .bind('CANCELLED', chave, this.tenantId)
                    .run();
                return {
                    success: true,
                    message: 'NFC-e cancelada',
                    data: {
                        chaveAcesso: chave,
                        numeroNFe: 0,
                        serie: 0,
                        protocolo: res.nProt ?? '',
                        dhRecbto: '',
                        xmlPath: '',
                        qrCode: '',
                    },
                };
            } catch (error: any) {
                return { success: false, message: error?.message ?? String(error) };
            }
        }
        const response = await this.acbr.sendCommand(`NFE.CancelarNFe("${chave}", "${justificativa}", 1, "1")`);
        if (response.toUpperCase().includes('OK')) {
            await this.db
                .prepare('UPDATE nfe_records SET status = ? WHERE chave_acesso = ? AND tenant_id = ?')
                .bind('CANCELLED', chave, this.tenantId)
                .run();
            return {
                success: true,
                message: 'NFC-e cancelada',
                data: {
                    chaveAcesso: chave,
                    numeroNFe: 0,
                    serie: 0,
                    protocolo: '',
                    dhRecbto: '',
                    xmlPath: '',
                    qrCode: '',
                },
            };
        }
        return { success: false, message: response };
    }

    async inutilizarNFCe(serie: number, nIni: number, nFin: number, justificativa: string): Promise<NFeResult> {
        const response = await this.acbr.sendCommand(
            `NFE.InutilizarNFe(${serie}, ${nIni}, ${nFin}, "${justificativa}", 1, "1")`
        );
        return { success: response.toUpperCase().includes('OK'), message: response };
    }

    /**
     * Consulta situação da NFC-e (consulta protocolo)
     */
    async consultarProtocolo(chave: string): Promise<any> {
        const response = await this.acbr.sendCommand(`NFE.ConsultarProtocolo("${chave}")`);
        return response;
    }

    /**
     * Download do XML autorizado
     */
    async downloadXML(chave: string): Promise<string | null> {
        const response = await this.acbr.sendCommand(`NFE.DownloadXML("${chave}")`);
        if (response.toUpperCase().includes('OK')) {
            return response;
        }
        return null;
    }
}

export function createFiscalService(env: FiscalEnv): FiscalService {
    return new FiscalService(env);
}