/**
 * Rotas fiscais (porta de backend/src/routes/fiscal.ts para Hono).
 *
 * Mudanças: express-validator (param.isUUID + handleValidationErrors) → zod
 * safeParse com 400 { error, details }.
 * Tudo o mais — SQL, respostas, status codes, middlewares — permanece idêntico.
 *
 * ACBr Monitor (TCP localhost:3434 na máquina do lojista): sem Cloudflare
 * Tunnel (fase 2) os comandos falham naturalmente no connect — o try/catch
 * do backend devolve 500/erro controlado, e é isso que mantemos aqui.
 */
import { Hono } from 'hono';
import { z } from 'zod';
import { acbrService } from '../services/acbrService';
import { queryOne, query, transaction } from '../config/database';
import { authenticate } from '../middleware';
import { parseFiscalResponse } from '../utils/fiscalResponse';
import { generateINI } from '../utils/acbrUtils';
import type { AppEnv } from '../types';

const router = new Hono<AppEnv>();

// param('saleId').isUUID() → zod
const saleIdParamSchema = z.object({
  saleId: z.string().uuid(),
});

// Shape do claim da transação (união de retornos tipada explicitamente para
// o acesso a .error/.accessKey compilar sobre todos os membros)
type FiscalClaim = { error?: string; accessKey?: string };

// Check ACBr Monitor status
router.get('/status', authenticate, async (c) => {
  try {
    const status = await acbrService.checkStatus();
    return c.json(status);
  } catch (error: any) {
    return c.json({ success: false, message: error.message }, 500);
  }
});

// Emit NFC-e for a sale
router.post('/emitir-nfce/:saleId', authenticate, async (c) => {
  try {
    const paramParsed = saleIdParamSchema.safeParse(c.req.param());
    if (!paramParsed.success) {
      return c.json({ error: 'Parâmetros inválidos', details: paramParsed.error.issues }, 400);
    }
    const { saleId } = paramParsed.data;
    const user = c.get('user')!;

    // 1. Get sale data
    const sale = await queryOne('SELECT * FROM sales WHERE id = $1 AND ($2::boolean OR operator_id = $3)', [saleId, user.role === 'ADMIN', user.id]);
    if (!sale) {
      return c.json({ success: false, message: 'Venda não encontrada' }, 404);
    }

    const items = await query(`
            SELECT si.*, p.code, p.name, p.ncm, p.barcode, p.unit, p.origin
            FROM sale_items si
            JOIN products p ON si.product_id = p.id
            WHERE si.sale_id = $1
        `, [saleId]);

    const companySetting = await queryOne("SELECT value FROM settings WHERE key = 'company'");
    const fiscalSetting = await queryOne("SELECT value FROM settings WHERE key = 'fiscal'");

    let customer = null;
    if (sale.customer_id) {
      customer = await queryOne('SELECT * FROM customers WHERE id = $1', [sale.customer_id]);
    }

    if (!companySetting || !fiscalSetting) {
      return c.json({ success: false, message: 'Configurações de empresa ou fiscal não encontradas' }, 400);
    }

    // settings.value é JSONB: o driver devolve objeto pronto (JSON.parse
    // em objeto derrubaria a emissão — achado na Task 8)
    const parseSetting = (value: any): any =>
      typeof value === 'string' ? JSON.parse(value) : value;

    // 2. Generate INI
    const iniContent = generateINI(
      sale,
      items,
      parseSetting(companySetting.value),
      parseSetting(fiscalSetting.value),
      customer
    );

    const claim = await transaction<FiscalClaim>(async (client) => {
      const { rows: [current] } = await client.query(
        'SELECT fiscal_status, is_cancelled, access_key FROM sales WHERE id = $1 FOR UPDATE', [saleId],
      );
      if (!current || current.is_cancelled) return { error: 'Venda indisponível para emissão.' };
      if (current.fiscal_status === 'AUTHORIZED') {
        return current.access_key
          ? { accessKey: current.access_key as string }
          : { error: 'Emissão anterior sem chave gravada. Consulte a SEFAZ antes de reenviar.' };
      }
      if (current.fiscal_status === 'OFFLINE') {
        return { error: 'Emissão anterior sem confirmação. Consulte a SEFAZ antes de reenviar.' };
      }
      await client.query("UPDATE sales SET fiscal_status = 'OFFLINE' WHERE id = $1", [saleId]);
      return {};
    });
    if (claim.error) return c.json({ error: claim.error }, 409);
    if (claim.accessKey) return c.json({ success: true, accessKey: claim.accessKey, message: 'Documento já autorizado.' });

    const response = await acbrService.createNFCe(iniContent);
    const parsed = parseFiscalResponse(response.message);
    await query(`
            UPDATE sales SET fiscal_status = $2, access_key = $3, fiscal_protocol = $4, fiscal_xml_path = $5 WHERE id = $1
        `, [
      saleId,
      parsed.authorized ? 'AUTHORIZED' : parsed.rejected ? 'REJECTED' : 'OFFLINE',
      parsed.authorized ? parsed.accessKey : null,
      parsed.authorized ? parsed.protocol : null,
      parsed.authorized ? parsed.xmlPath ?? null : null,
    ]);
    return c.json({
      success: parsed.authorized,
      accessKey: parsed.authorized ? parsed.accessKey : undefined,
      message: parsed.authorized || parsed.rejected ? response.message : 'Autorização não confirmada. Consulte a SEFAZ antes de reenviar.',
    });
  } catch (error: any) {
    console.error('Erro ao emitir NFC-e:', error);
    return c.json({ success: false, message: error.message }, 500);
  }
});

// Print DANFE
router.post('/imprimir/:saleId', authenticate, async (c) => {
  try {
    const paramParsed = saleIdParamSchema.safeParse(c.req.param());
    if (!paramParsed.success) {
      return c.json({ error: 'Parâmetros inválidos', details: paramParsed.error.issues }, 400);
    }
    const { saleId } = paramParsed.data;
    const user = c.get('user')!;

    const sale = await queryOne(
      "SELECT fiscal_xml_path FROM sales WHERE id = $1 AND fiscal_status = 'AUTHORIZED' AND ($2::boolean OR operator_id = $3)",
      [saleId, user.role === 'ADMIN', user.id],
    );
    if (!sale?.fiscal_xml_path) {
      return c.json({ error: 'XML da nota autorizada não encontrado para impressão.' }, 404);
    }
    return c.json(await acbrService.imprimirDANFE(sale.fiscal_xml_path));
  } catch (error: any) {
    return c.json({ success: false, message: error.message }, 500);
  }
});

export { router as fiscalRoutes };