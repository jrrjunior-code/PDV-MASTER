

import { IProduct } from "../types";

// Headers definition for the CSV file
const PRODUCT_HEADERS = [
  { label: 'CODIGO_BARRAS', key: 'code' },
  { label: 'NOME_PRODUTO', key: 'name' },
  { label: 'PRECO_VENDA', key: 'price' },
  { label: 'PRECO_CUSTO', key: 'cost' },
  { label: 'ESTOQUE_ATUAL', key: 'stock' },
  { label: 'ESTOQUE_MINIMO', key: 'minStock' },
  { label: 'UNIDADE', key: 'unit' },
  { label: 'NCM', key: 'ncm' },
  { label: 'CEST', key: 'cest' },
  { label: 'ORIGEM', key: 'origin' }, // 0 or 1
  { label: 'GRUPO_TRIB', key: 'taxGroup' }, // A, B, C
];

export const CsvService = {

  exportToCsv: (data: any[], headers: { label: string, key: string }[], filename: string) => {
    if (data.length === 0) return;

    const headerRow = headers.map(h => h.label).join(';');
    const dataRows = data.map(row =>
      headers.map(h => {
        let val = row[h.key];
        if (val === undefined || val === null) val = '';
        if (typeof val === 'number') return val.toString().replace('.', ',');
        if (typeof val === 'string') return `"${val.replace(/"/g, '""')}"`;
        return val;
      }).join(';')
    );

    const csvContent = '\uFEFF' + [headerRow, ...dataRows].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `${filename}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  },

  /**
   * Generates a CSV file and triggers download
   */
  exportProducts: (products: IProduct[]) => {
    if (products.length === 0) return;

    // 1. Create Header Row
    const headerRow = PRODUCT_HEADERS.map(h => h.label).join(';');

    // 2. Create Data Rows
    const dataRows = products.map(p => {
      return PRODUCT_HEADERS.map(h => {
        const val = p[h.key as keyof IProduct];
        // Handle undefined/null
        if (val === undefined || val === null) return '';
        // Handle numbers (replace dot with comma for Brazilian Excel)
        if (typeof val === 'number') return val.toString().replace('.', ',');
        const text = String(val);
        return /[;"\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
      }).join(';');
    });

    // 3. Combine with BOM for UTF-8 support in Excel
    const csvContent = '\uFEFF' + [headerRow, ...dataRows].join('\n');

    // 4. Trigger Download
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `produtos_estoque_${new Date().toISOString().split('T')[0]}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  },

  /**
   * Generates a template file
   */
  downloadTemplate: () => {
    const headerRow = PRODUCT_HEADERS.map(h => h.label).join(';');
    const exampleRow = "789000000000;PRODUTO EXEMPLO;10,00;5,00;100;10;UN;0000.00.00;00.000.00;0;A";
    const csvContent = '\uFEFF' + [headerRow, exampleRow].join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `modelo_importacao_produtos.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  },

  /**
   * Parses CSV file content to Product Objects
   */
  parseCsv: async (file: File): Promise<Partial<IProduct>[]> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();

      reader.onload = (e) => {
        const text = e.target?.result as string;
        if (!text) return resolve([]);

        try {
          // Separadores e quebras de linha dentro de aspas pertencem ao campo.
          const rows: string[][] = [[]];
          let field = '';
          let quoted = false;
          const input = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
          for (let i = 0; i < input.length; i++) {
            const char = input[i];
            if (char === '"') {
              if (quoted && input[i + 1] === '"') { field += '"'; i++; }
              else if (quoted || field === '') quoted = !quoted;
              else throw new Error('Aspas inválidas no CSV.');
            } else if (!quoted && (char === ';' || char === '\n')) {
              rows[rows.length - 1].push(field);
              field = '';
              if (char === '\n') rows.push([]);
            } else {
              field += char;
            }
          }
          if (quoted) throw new Error('Há um campo com aspas abertas no CSV.');
          rows[rows.length - 1].push(field);
          const [header, ...data] = rows.filter(row => row.some(value => value.trim()));
          if (!header) return resolve([]);
          const columns = header.map(value => value.trim().toUpperCase());
          if (new Set(columns).size !== columns.length || !columns.includes('CODIGO_BARRAS') || !columns.includes('NOME_PRODUTO')) {
            throw new Error('Use cabeçalhos únicos e inclua CODIGO_BARRAS e NOME_PRODUTO.');
          }
          const result = data.map((values, index) => {
            const line = index + 2;
            if (values.length !== columns.length) throw new Error(`Quantidade de campos inválida no registro ${line}.`);
            const product: Record<string, string | number> = {};
            for (const { label, key } of PRODUCT_HEADERS) {
              const value = values[columns.indexOf(label)]?.trim();
              if (!value) continue;
              if (['price', 'cost', 'stock', 'minStock'].includes(key)) {
                if (!/^\d+(?:[.,]\d+)?$/.test(value) || !Number.isFinite(Number(value.replace(',', '.')))) {
                  throw new Error(`Valor inválido em ${label}, registro ${line}.`);
                }
                product[key] = Number(value.replace(',', '.'));
              } else {
                product[key] = value;
              }
            }
            if (!product.code || !product.name) throw new Error(`Informe código e nome no registro ${line}.`);
            return product;
          });
          resolve(result);
        } catch (error) {
          reject(error);
        }
      };

      reader.onerror = () => reject("Erro ao ler arquivo");
      reader.readAsText(file, 'UTF-8');
    });
  }
};