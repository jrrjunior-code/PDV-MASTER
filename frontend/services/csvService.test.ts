import { describe, expect, it } from 'vitest';
import { CsvService } from './csvService';

const csvFile = (text: string) => new File([text], 'estoque.csv', { type: 'text/csv' });

describe('Importação de produtos por CSV', () => {
    it('usa os cabeçalhos e preserva a diferença entre saldo ausente e zero', async () => {
        const products = await CsvService.parseCsv(csvFile(
            'ESTOQUE_ATUAL;NOME_PRODUTO;CODIGO_BARRAS\n;"Café; torrado";001\n0;Açúcar;002',
        ));

        expect(products[0]).toEqual({ name: 'Café; torrado', code: '001' });
        expect(products[1]).toEqual({ name: 'Açúcar', code: '002', stock: 0 });
    });

    it('rejeita quantidade inválida em vez de convertê-la em zero', async () => {
        await expect(CsvService.parseCsv(csvFile(
            'CODIGO_BARRAS;NOME_PRODUTO;ESTOQUE_ATUAL\n001;Café;inválido',
        ))).rejects.toThrow('Valor inválido em ESTOQUE_ATUAL');
    });
});
