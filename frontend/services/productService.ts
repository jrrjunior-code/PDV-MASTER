import { IProduct } from '../types';
import { StorageService } from './storageService';

/**
 * Rascunho de produto vindo do formulário: campos numéricos chegam como
 * string e os opcionais podem vir vazios (relatório item 6).
 */
export interface ProductDraft {
    code?: string;
    name?: string;
    price?: number | string;
    cost?: number | string;
    stock?: number | string;
    minStock?: number | string;
    ncm?: string;
    cest?: string;
    origin?: IProduct['origin'];
    taxGroup?: IProduct['taxGroup'];
    unit?: IProduct['unit'];
    barcode?: string;
    description?: string;
    imageUrl?: string | null;
}

/**
 * Cadastra um produto NOVO: nunca envia `id` gerado no cliente (o backend
 * cria o registro e o id; um id de cliente faria o storageService escolher
 * PUT /products/:id inexistente → 404). O estoque informado entra na própria
 * criação — nenhum movimento de kardex extra (relatório item 6).
 */
export const saveNewProduct = async (draft: ProductDraft): Promise<IProduct> => {
    const product = {
        ...(draft.code !== undefined ? { code: draft.code } : {}),
        ...(draft.name !== undefined ? { name: draft.name } : {}),
        price: Number(draft.price || 0),
        cost: Number(draft.cost || 0),
        stock: Number(draft.stock || 0),
        minStock: Number(draft.minStock || 0),
        ncm: draft.ncm || '',
        cest: draft.cest || '',
        origin: draft.origin || ('0' as const),
        taxGroup: draft.taxGroup || ('A' as const),
        unit: draft.unit || ('UN' as const),
        ...(draft.barcode !== undefined ? { barcode: draft.barcode } : {}),
        ...(draft.description !== undefined ? { description: draft.description } : {}),
        ...(draft.imageUrl !== undefined ? { imageUrl: draft.imageUrl } : {})
    } as IProduct;

    return (await StorageService.saveProduct(product)) || product;
};
