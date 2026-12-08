import { describe, expect, it } from 'vitest';
import { parseFiscalResponse } from './fiscalResponse.js';

describe('Resposta fiscal do ACBr', () => {
    it('só reconhece a autorização com chave e protocolo do documento', () => {
        const accessKey = '3'.repeat(44);
        const protocol = '1'.repeat(15);
        expect(parseFiscalResponse(`OK\n[ENVIO]\nCStat=104\n[NFE1]\nCStat=100\nChNFe=${accessKey}\nNProt=${protocol}\n[NFe_Arq]\nArquivo=/notas/autorizada.xml`))
            .toMatchObject({ authorized: true, accessKey, protocol, xmlPath: '/notas/autorizada.xml' });
        expect(parseFiscalResponse('OK\n[ENVIO]\nCStat=104').authorized).toBe(false);
        expect(parseFiscalResponse('OK\n[NFE1]\nCStat=100').authorized).toBe(false);
    });
});
