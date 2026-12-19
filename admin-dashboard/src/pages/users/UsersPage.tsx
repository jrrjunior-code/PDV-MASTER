import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { Search, Edit, Shield, UserPlus, X, ChevronLeft, ChevronRight, UserX, UserCheck, RefreshCw } from 'lucide-react';
import { useToast } from '../../components/Toast';
import { useLazyQuery } from '../../hooks/useLazyQuery';

const roles = ['ADMIN', 'MANAGER', 'CASHIER'] as const;
const roleLabels: Record<string, string> = { ADMIN: 'Administrador', MANAGER: 'Gerente', CASHIER: 'Caixa' };
const roleColors: Record<string, string> = {
  ADMIN: 'bg-purple-100 text-purple-700',
  MANAGER: 'bg-blue-100 text-blue-700',
  CASHIER: 'bg-green-100 text-green-700',
};

const emptyForm = { name: '', email: '', password: '', role: 'CASHIER', is_active: true };

export function UsersPage() {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize] = useState(20);
  const [showModal, setShowModal] = useState(false);
  const [editingUser, setEditingUser] = useState<any>(null);
  const [formData, setFormData] = useState<any>(emptyForm);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);

  // Lazy query
  const { data, isPending, isError, error, trigger, isIdle } = useLazyQuery(
    ['users', search, page, pageSize],
    () =>
      api.get('/users', {
        params: { search: search || undefined, limit: pageSize, offset: (page - 1) * pageSize },
      })
  );



  const createMutation = useMutation({
    mutationFn: (payload: any) => api.post('/users', payload),
    onSuccess: async () => {
      await trigger();
      closeModal();
      toast({ title: 'Sucesso', message: 'Usuário criado', type: 'success' });
    },
    onError: (e: any) => toast({ title: 'Erro', message: e.response?.data?.error || 'Falha ao criar', type: 'error' }),
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: any }) => api.patch(`/users/${id}`, payload),
    onSuccess: async () => {
      queryClient.invalidateQueries({ queryKey: ['users'] });
      closeModal();
      toast({ title: 'Sucesso', message: 'Usuário atualizado', type: 'success' });
    },
    onError: (e: any) => toast({ title: 'Erro', message: e.response?.data?.error || 'Falha ao atualizar', type: 'error' }),
  });

  const toggleMutation = useMutation({
    mutationFn: ({ id, is_active }: { id: string; is_active: boolean }) => api.patch(`/users/${id}`, { is_active }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['users'] });
      toast({ title: 'Sucesso', message: 'Status do usuário alterado', type: 'success' });
    },
    onError: (e: any) => toast({ title: 'Erro', message: e.response?.data?.error || 'Falha ao alterar status', type: 'error' }),
  });

  const toggleUserStatus = (user: any) => {
    toggleMutation.mutate({ id: user.id, is_active: !user.is_active });
  };

  const openCreate = () => {
    setEditingUser(null);
    setFormData({ ...emptyForm });
    setErrors({});
    setShowModal(true);
  };

  const openEdit = (user: any) => {
    setEditingUser(user);
    setFormData({
      name: user.name,
      email: user.email,
      password: '',
      role: user.role,
      is_active: Boolean(user.is_active),
    });
    setErrors({});
    setShowModal(true);
  };

  function closeModal() {
    setShowModal(false);
    setEditingUser(null);
    setFormData({ ...emptyForm });
    setErrors({});
  }

  const validate = () => {
    const errs: Record<string, string> = {};
    if (!formData.name.trim()) errs.name = 'Nome é obrigatório';
    if (!formData.email.trim()) errs.email = 'E-mail é obrigatório';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formData.email)) errs.email = 'E-mail inválido';
    if (!editingUser && !formData.password) errs.password = 'Senha é obrigatória para novo usuário';
    else if (formData.password && formData.password.length < 6) errs.password = 'Senha deve ter pelo menos 6 caracteres';
    setErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validate()) return;

    const payload: any = {
      name: formData.name,
      email: formData.email,
      role: formData.role,
      is_active: formData.is_active,
    };
    if (formData.password) payload.password = formData.password;

    setSubmitting(true);
    try {
      if (editingUser) await updateMutation.mutateAsync({ id: editingUser.id, payload });
      else await createMutation.mutateAsync(payload);
    } finally {
      setSubmitting(false);
    }
  };

  const users = data?.data?.results ?? [];
  const totalPages = Math.max(1, Math.ceil((data?.data?.total ?? users.length) / pageSize));

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
            <Shield className="w-7 h-7 text-primary-600" /> Usuários
          </h1>
          <p className="text-gray-500 mt-1">Gerencie usuários e permissões</p>
        </div>
        <button onClick={openCreate} className="btn-primary">
          <UserPlus className="w-4 h-4" /> Novo Usuário
        </button>
      </div>

      <div className="card">
        <div className="card-body">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400" />
            <input
              type="text"
              placeholder="Buscar por nome ou e-mail..."
              className="input pl-10"
              value={search}
              onChange={(e) => { setSearch(e.target.value); setPage(1); }}
            />
          </div>
        </div>
        <div className="card-body p-0">
          {isIdle ? (
            <div className="p-8 text-center">
              <Shield className="w-16 h-16 text-gray-300 mx-auto mb-4" />
              <h3 className="text-lg font-medium text-gray-900 mb-2">Dados não carregados</h3>
              <p className="text-gray-500 mb-4">Clique em "Carregar" para buscar os usuários.</p>
              <button
                onClick={() => trigger()}
                disabled={isPending}
                className="btn-primary inline-flex items-center gap-2"
              >
                <RefreshCw className={`w-4 h-4 ${isPending ? 'animate-spin' : ''}`} />
                {isPending ? 'Carregando...' : 'Carregar usuários'}
              </button>
              {isError && (
                <p className="mt-4 text-sm text-danger-600">Erro: {error?.message || 'Falha ao carregar'}</p>
              )}
            </div>
          ) : isPending ? (
            <div className="p-8 text-center">
              <div className="animate-spin rounded-full h-8 w-8 border-4 border-primary-500 border-t-transparent mx-auto" />
              <p className="mt-2 text-gray-500">Carregando usuários...</p>
            </div>
          ) : users.length === 0 ? (
            <div className="p-12 text-center">
              <Shield className="w-12 h-12 text-gray-300 mx-auto mb-2" />
              <p className="text-gray-500">Nenhum usuário encontrado</p>
              <button onClick={openCreate} className="btn-primary mt-4 inline-flex">
                <UserPlus className="w-4 h-4" /> Criar primeiro
              </button>
            </div>
          ) : (
            <>
              <div className="table-container">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Nome</th>
                      <th>E-mail</th>
                      <th>Role</th>
                      <th>Status</th>
                      <th>Trocar Senha</th>
                      <th className="w-20">Ações</th>
                    </tr>
                  </thead>
                  <tbody>
                    {users.map((user: any) => (
                      <tr key={user.id}>
                        <td className="font-medium">{user.name}</td>
                        <td>{user.email}</td>
                        <td>
                          <span className={`badge ${roleColors[user.role] || 'badge-gray'}`}>
                            {roleLabels[user.role] || user.role}
                          </span>
                        </td>
                        <td>
                          <span className={user.is_active ? 'badge badge-success' : 'badge badge-gray'}>
                            {user.is_active ? 'Ativo' : 'Inativo'}
                          </span>
                        </td>
                        <td>
                          <span className={user.must_change_password ? 'badge badge-warning' : 'badge badge-gray'}>
                            {user.must_change_password ? 'Sim' : 'Não'}
                          </span>
                        </td>
                        <td>
                          <div className="flex items-center gap-1">
                            <button
                              onClick={() => openEdit(user)}
                              className="p-1.5 rounded hover:bg-gray-100 text-gray-600"
                              title="Editar"
                            >
                              <Edit className="w-4 h-4" />
                            </button>
                            <button
                              onClick={() => toggleUserStatus(user)}
                              className={`p-1.5 rounded hover:bg-gray-100 ${user.is_active ? 'text-red-600' : 'text-green-600'}`}
                              title={user.is_active ? 'Desativar' : 'Ativar'}
                            >
                              {user.is_active ? <UserX className="w-4 h-4" /> : <UserCheck className="w-4 h-4" />}
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {totalPages > 1 && (
                <div className="px-4 py-3 border-t border-gray-200 flex items-center justify-between">
                  <p className="text-sm text-gray-500">Página {page} de {totalPages}</p>
                  <div className="flex gap-2">
                    <button onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page === 1} className="p-2 rounded hover:bg-gray-100 disabled:opacity-50">
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <button onClick={() => setPage((p) => Math.min(totalPages, p + 1))} disabled={page === totalPages} className="p-2 rounded hover:bg-gray-100 disabled:opacity-50">
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div className="bg-white rounded-xl shadow-xl w-full max-w-md max-h-[90vh] overflow-y-auto">
            <div className="p-6 border-b border-gray-200 flex items-center justify-between sticky top-0 bg-white">
              <h2 className="text-xl font-semibold text-gray-900">
                {editingUser ? 'Editar Usuário' : 'Novo Usuário'}
              </h2>
              <button onClick={closeModal} className="p-2 rounded hover:bg-gray-100">
                <X className="w-5 h-5 text-gray-500" />
              </button>
            </div>
            <form onSubmit={handleSubmit} className="p-6 space-y-4">
              <div>
                <label className="label">Nome *</label>
                <input
                  className={`input ${errors.name ? 'border-danger-500' : ''}`}
                  value={formData.name}
                  onChange={(e) => setFormData((p: any) => ({ ...p, name: e.target.value }))}
                />
                {errors.name && <p className="mt-1 text-sm text-danger-600">{errors.name}</p>}
              </div>
              <div>
                <label className="label">E-mail *</label>
                <input
                  type="email"
                  className={`input ${errors.email ? 'border-danger-500' : ''}`}
                  value={formData.email}
                  onChange={(e) => setFormData((p: any) => ({ ...p, email: e.target.value }))}
                />
                {errors.email && <p className="mt-1 text-sm text-danger-600">{errors.email}</p>}
              </div>
              <div>
                <label className="label">
                  {editingUser ? 'Nova Senha (deixe em branco para manter)' : 'Senha *'}
                </label>
                <input
                  type="password"
                  className={`input ${errors.password ? 'border-danger-500' : ''}`}
                  value={formData.password}
                  onChange={(e) => setFormData((p: any) => ({ ...p, password: e.target.value }))}
                  placeholder={editingUser ? 'Deixe em branco para manter' : 'Mínimo 6 caracteres'}
                />
                {errors.password && <p className="mt-1 text-sm text-danger-600">{errors.password}</p>}
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="label">Role *</label>
                  <select
                    className="input"
                    value={formData.role}
                    onChange={(e) => setFormData((p: any) => ({ ...p, role: e.target.value }))}
                  >
                    {roles.map((r) => (
                      <option key={r} value={r}>{roleLabels[r]}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="label">Status</label>
                  <select
                    className="input"
                    value={formData.is_active ? 'true' : 'false'}
                    onChange={(e) => setFormData((p: any) => ({ ...p, is_active: e.target.value === 'true' }))}
                  >
                    <option value="true">Ativo</option>
                    <option value="false">Inativo</option>
                  </select>
                </div>
              </div>
              <div className="flex justify-end gap-3 pt-4 border-t">
                <button type="button" onClick={closeModal} className="btn-secondary">Cancelar</button>
                <button type="submit" className="btn-primary" disabled={submitting}>
                  {submitting ? 'Salvando...' : editingUser ? 'Atualizar' : 'Criar'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
