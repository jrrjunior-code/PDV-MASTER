import express, { Request, Response } from 'express';
import { acbrService } from '../services/acbrService.js';
import { queryOne, query, transaction } from '../config/database.js';
import { authenticate } from '../middleware/index.js';
import { param } from 'express-validator';
import { handleValidationErrors } from '../middleware/index.js';
import { parseFiscalResponse } from '../services/fiscalResponse.js';
import { generateINI } from '../utils/acbrUtils.js';

const router = express.Router();

// Check ACBr Monitor status
router.get('/status', authenticate, async (req: Request, res: Response) => {
    try {
        const status = await acbrService.checkStatus();
        res.json(status);
    } catch (error: any) {
        res.status(500).json({ success: false, message: error.message });
    }
});

// Emit NFC-e for a sale
router.post('/emitir-nfce/:saleId', authenticate, param('saleId').isUUID(), handleValidationErrors, async (req: Request, res: Response) => {
    const { saleId } = req.params;
    try {
        // 1. Get sale data
        const sale = await queryOne('SELECT * FROM sales WHERE id = $1 AND ($2::boolean OR operator_id = $3)', [saleId, req.user?.role === 'ADMIN', req.user!.id]);
        if (!sale) {
            return res.status(404).json({ success: false, message: 'Venda não encontrada' });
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
            return res.status(400).json({ success: false, message: 'Configurações de empresa ou fiscal não encontradas' });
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

        const claim = await transaction(async client => {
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
        if (claim.error) return res.status(409).json({ error: claim.error });
        if (claim.accessKey) return res.json({ success: true, accessKey: claim.accessKey, message: 'Documento já autorizado.' });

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
        res.json({
            success: parsed.authorized,
            accessKey: parsed.authorized ? parsed.accessKey : undefined,
            message: parsed.authorized || parsed.rejected ? response.message : 'Autorização não confirmada. Consulte a SEFAZ antes de reenviar.',
        });
    } catch (error: any) {
        console.error('Erro ao emitir NFC-e:', error);
        res.status(500).json({ success: false, message: error.message });
    }
});

// Print DANFE
router.post('/imprimir/:saleId', authenticate, param('saleId').isUUID(), handleValidationErrors, async (req: Request, res: Response) => {
    const { saleId } = req.params;
    try {
        const sale = await queryOne(
            "SELECT fiscal_xml_path FROM sales WHERE id = $1 AND fiscal_status = 'AUTHORIZED' AND ($2::boolean OR operator_id = $3)",
            [saleId, req.user?.role === 'ADMIN', req.user!.id],
        );
        if (!sale?.fiscal_xml_path) {
            return res.status(404).json({ error: 'XML da nota autorizada não encontrado para impressão.' });
        }
        res.json(await acbrService.imprimirDANFE(sale.fiscal_xml_path));
    } catch (error: any) {
        res.status(500).json({ success: false, message: error.message });
    }
});

export { router as fiscalRoutes };
