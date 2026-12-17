import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiHelpers } from '../../lib/api';
import { Plus, Search, Edit, Trash2, X, Package, ChevronLeft, ChevronRight, Tag, BookOpen } from 'lucide-react';
import { useToast } from '../../components/Toast';

const UNITS = ['UN', 'KG', 'L', 'M'];
const TAX_GROUPS = ['A', 'B', 'C'];
const ORIGINS = ['0', '1', '2'];

const initialFormData = {
  code: '', name: '', price: 0, cost: 0, stock: 0, min_stock: 0,
  ncm: '', cest: '', origin: '0', tax_group: 'A', unit: 'UN',
  barcode: '', description: '', image_url: ''
};

export function ProductsPage() {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [showModal, setShowModal] = useState(false);
  const [editingProduct, setEditingProduct] = useState<any>(null);
  const [formData, setFormData] = useState(initialFormData);
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  const { data, isLoading } = useQuery({
    queryKey: ['products', search, page, pageSize],
    queryFn: () => apiHelpers.listProducts({ search: search || undefined, limit: pageSize, offset: (page - 1) * pageSize })
  });

  const createMutation = useMutation({
    mutationFn: (data: any) => apiHelpers.createProduct(data),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['products'] }); closeModal(); toast({ title: 'Sucesso', message: 'Produto criado', type: 'success' }); },
    onError: (error: any) => toast({ title: 'Erro', message: error.response?.data?.error || 'Falha ao criar', type: 'error' })
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: any }) => apiHelpers.updateProduct(id, data),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['products'] }); closeModal(); toast({ title: 'Sucesso', message: 'Produto atualizado', type: 'success' }); },
    onError: (error: any) => toast({ title: 'Erro', message: error.response?.data?.error || 'Falha ao atualizar', type: 'error' })
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiHelpers.deleteProduct(id),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['products'] }); toast({ title: 'Sucesso', message: 'Produto desativado', type: 'success' }); },
    onError: (error: any) => toast({ title: 'Erro', message: error.response?.data?.error || 'Falha ao desativar', type: 'error' })
  });

  const handleOpenCreate = () => { setEditingProduct(null); setFormData(initialFormData); setFormErrors({}); setShowModal(true); };
  const handleOpenEdit = (product: any) => { setEditingProduct(product); setFormData({ ...product }); setFormErrors({}); setShowModal(true); };
  const closeModal = () => { setShowModal(false); setEditingProduct(null); setFormData(initialFormData); setFormErrors({}); };

  const validateForm = () => {
    const errors: Record<string, string> = {};
    if (!formData.code.trim()) errors.code = 'Código é obrigatório';
    if (!formData.name.trim()) errors.name = 'Nome é obrigatório';
    if (formData.price < 0) errors.price = 'Preço deve ser positivo';
    if (formData.cost < 0) errors.cost = 'Custo deve ser positivo';
    if (formData.stock < 0) errors.stock = 'Estoque não pode ser negativo';
    if (formData.min_stock < 0) errors.min_stock = 'Estoque mínimo não pode ser negativo';
    setFormErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateForm()) return;
    setSubmitting(true);
    try {
      if (editingProduct) await updateMutation.mutateAsync({ id: editingProduct.id, data: formData });
      else await createMutation.mutateAsync(formData);
    } finally { setSubmitting(false); }
  };

  const handleDelete = (product: any) => {
    if (confirm(`Desativar "${product.name}"?`)) deleteMutation.mutate(product.id);
  };

  const totalPages = Math.ceil((data?.data?.total ?? data?.data?.results?.length ?? 0) / pageSize);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Produtos</h1>
          <p className="text-gray-500 mt-1">Gerencie seu catálogo de produtos</p>
        </div>
        <div className="flex items-center gap-2">
          <Link to="/etiquetas" className="btn-secondary"><Tag className="w-4 h-4" /> Etiquetas</Link>
          <button onClick={handleOpenCreate} className="btn-primary"><Plus className="w-4 h-4" /> Novo Produto</button>
        </div>
      </div>

      <div className="card">
        <div className="card-body">
          <div className="flex flex-col sm:flex-row gap-4">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400" />
              <input type="text" placeholder="Buscar por nome, código ou descrição..." className="input pl-10" value={search} onChange={e => { setSearch(e.target.value); setPage(1); }} />
            </div>
            <select className="input w-auto" value={pageSize} onChange={e => { setPageSize(Number(e.target.value)); setPage(1); }}>
              <option value={10}>10 por página</option>
              <option value={20}>20 por página</option>
              <option value={50}>50 por página</option>
              <option value={100}>100 por página</option>
            </select>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-body p-0">
          {isLoading ? (
            <div className="p-8 text-center"><div className="animate-spin rounded-full h-8 w-8 border-4 border-primary-500 border-t-transparent mx-auto"></div></div>
          ) : (
            <>
              <div className="table-container">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Código</th><th>Nome</th><th>Preço</th><th>Custo</th>
                      <th>Estoque</th><th>Mín.</th><th>Un.</th><th>Status</th>
                      <th className="w-24">Ações</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data?.data?.results?.length === 0 ? (
                      <tr>
                        <td colSpan={9} className="text-center py-12">
                          <Package className="w-12 h-12 text-gray-300 mx-auto mb-2" />
                          <p className="text-gray-500">Nenhum produto encontrado</p>
                          <button onClick={handleOpenCreate} className="btn-primary mt-4 inline-flex"><Plus className="w-4 h-4" /> Criar primeiro produto</button>
                        </td>
                      </tr>
                    ) : (
                      data?.data?.results?.map((product: any) => (
                        <tr key={product.id}>
                          <td className="font-mono text-sm">{product.code}</td>
                          <td className="font-medium">{product.name}</td>
                          <td>R$ {product.price.toFixed(2)}</td>
                          <td className="text-gray-500">R$ {product.cost.toFixed(2)}</td>
                          <td className={product.stock <= product.min_stock ? 'text-danger-600 font-medium' : ''}>{product.stock} {product.unit}</td>
                          <td>{product.min_stock} {product.unit}</td>
                          <td>{product.unit}</td>
                          <td><span className={product.is_active ? 'badge badge-success' : 'badge badge-gray'}>{product.is_active ? 'Ativo' : 'Inativo'}</span></td>
                          <td>
                            <div className="flex items-center gap-1">
                              <Link to={`/kardex?product_id=${product.id}`} className="p-1.5 rounded hover:bg-gray-100 text-gray-600" title="Kardex do produto"><BookOpen className="w-4 h-4" /></Link>
                              <button onClick={() => handleOpenEdit(product)} className="p-1.5 rounded hover:bg-gray-100 text-gray-600" title="Editar"><Edit className="w-4 h-4" /></button>
                              <button onClick={() => handleDelete(product)} className="p-1.5 rounded hover:bg-gray-100 text-danger-600" title="Desativar"><Trash2 className="w-4 h-4" /></button>
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              {totalPages > 1 && (
                <div className="px-4 py-3 border-t border-gray-200 flex items-center justify-between">
                  <p className="text-sm text-gray-500">Página {page} de {totalPages} — {data?.data?.total ?? data?.data?.results?.length} produtos</p>
                  <div className="flex gap-2">
                    <button onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1} className="p-2 rounded hover:bg-gray-100 disabled:opacity-50"><ChevronLeft className="w-4 h-4" /></button>
                    <button onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={page === totalPages} className="p-2 rounded hover:bg-gray-100 disabled:opacity-50"><ChevronRight className="w-4 h-4" /></button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div className="bg-white rounded-xl shadow-xl w-full max-w-2xl max-h-[90vh] overflow-y-auto">
            <div className="p-6 border-b border-gray-200 flex items-center justify-between sticky top-0 bg-white">
              <h2 className="text-xl font-semibold text-gray-900">{editingProduct ? 'Editar Produto' : 'Novo Produto'}</h2>
              <button onClick={closeModal} className="p-2 rounded hover:bg-gray-100"><X className="w-5 h-5 text-gray-500" /></button>
            </div>
            <form onSubmit={handleSubmit} className="p-6 space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="label">Código *</label>
                  <input className={`input ${formErrors.code ? 'border-danger-500' : ''}`} value={formData.code} onChange={e => setFormData(prev => ({ ...prev, code: e.target.value }))} disabled={editingProduct} />
                  {formErrors.code && <p className="mt-1 text-sm text-danger-600">{formErrors.code}</p>}
                </div>
                <div>
                  <label className="label">Nome *</label>
                  <input className={`input ${formErrors.name ? 'border-danger-500' : ''}`} value={formData.name} onChange={e => setFormData(prev => ({ ...prev, name: e.target.value }))} required />
                  {formErrors.name && <p className="mt-1 text-sm text-danger-600">{formErrors.name}</p>}
                </div>
                <div>
                  <label className="label">Preço de Venda *</label>
                  <input type="number" step="0.01" min="0" className={`input ${formErrors.price ? 'border-danger-500' : ''}`} value={formData.price} onChange={e => setFormData(prev => ({ ...prev, price: parseFloat(e.target.value) || 0 }))} />
                  {formErrors.price && <p className="mt-1 text-sm text-danger-600">{formErrors.price}</p>}
                </div>
                <div>
                  <label className="label">Custo</label>
                  <input type="number" step="0.01" min="0" className={`input ${formErrors.cost ? 'border-danger-500' : ''}`} value={formData.cost} onChange={e => setFormData(prev => ({ ...prev, cost: parseFloat(e.target.value) || 0 }))} />
                </div>
                <div>
                  <label className="label">Estoque Atual</label>
                  <input type="number" step="0.001" min="0" className={`input ${formErrors.stock ? 'border-danger-500' : ''}`} value={formData.stock} onChange={e => setFormData(prev => ({ ...prev, stock: parseFloat(e.target.value) || 0 }))} />
                </div>
                <div>
                  <label className="label">Estoque Mínimo</label>
                  <input type="number" step="0.001" min="0" className={`input ${formErrors.min_stock ? 'border-danger-500' : ''}`} value={formData.min_stock} onChange={e => setFormData(prev => ({ ...prev, min_stock: parseFloat(e.target.value) || 0 }))} />
                </div>
                <div>
                  <label className="label">Unidade</label>
                  <select className="input" value={formData.unit} onChange={e => setFormData(prev => ({ ...prev, unit: e.target.value }))}>
                    {UNITS.map(u => <option key={u} value={u}>{u}</option>)}
                  </select>
                </div>
                <div>
                  <label className="label">Grupo Tributário</label>
                  <select className="input" value={formData.tax_group} onChange={e => setFormData(prev => ({ ...prev, tax_group: e.target.value }))}>
                    {TAX_GROUPS.map(g => <option key={g} value={g}>{g}</option>)}
                  </select>
                </div>
                <div>
                  <label className="label">Origem</label>
                  <select className="input" value={formData.origin} onChange={e => setFormData(prev => ({ ...prev, origin: e.target.value }))}>
                    {ORIGINS.map(o => <option key={o} value={o}>{o === '0' ? '0 - Nacional' : o === '1' ? '1 - Estrangeira' : '2 - Nacional c/ Imp.'}</option>)}
                  </select>
                </div>
                <div>
                  <label className="label">NCM</label>
                  <input className="input" placeholder="0000.00.00" value={formData.ncm} onChange={e => setFormData(prev => ({ ...prev, ncm: e.target.value }))} />
                </div>
                <div>
                  <label className="label">CEST</label>
                  <input className="input" placeholder="00.000.00" value={formData.cest} onChange={e => setFormData(prev => ({ ...prev, cest: e.target.value }))} />
                </div>
                <div>
                  <label className="label">Código de Barras</label>
                  <input className="input" value={formData.barcode} onChange={e => setFormData(prev => ({ ...prev, barcode: e.target.value }))} />
                </div>
                <div className="md:col-span-2">
                  <label className="label">URL da Imagem</label>
                  <input className="input" placeholder="https://exemplo.com/imagem.jpg" value={formData.image_url} onChange={e => setFormData(prev => ({ ...prev, image_url: e.target.value }))} />
                </div>
                <div className="md:col-span-2">
                  <label className="label">Descrição</label>
                  <textarea className="input min-h-[100px] resize-y" rows={3} value={formData.description} onChange={e => setFormData(prev => ({ ...prev, description: e.target.value }))} />
                </div>
              </div>

              <div className="flex justify-end gap-3 pt-4 border-t">
                <button type="button" onClick={closeModal} className="btn-secondary">Cancelar</button>
                <button type="submit" className="btn-primary" disabled={submitting}>{submitting ? 'Salvando...' : editingProduct ? 'Atualizar' : 'Criar'}</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
