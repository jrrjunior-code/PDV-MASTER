import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../components/Toast';
import { apiHelpers } from '../../lib/api';
import { ShoppingCart, Eye, EyeOff, Loader2, KeyRound } from 'lucide-react';

export function ChangePasswordPage() {
  const { user, logout } = useAuth();
  const { toast } = useToast();
  const navigate = useNavigate();

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const forced = Boolean(user?.must_change_password);

  const validate = () => {
    const newErrors: Record<string, string> = {};
    if (!currentPassword) newErrors.current = 'Senha atual é obrigatória';
    if (!newPassword) newErrors.newPassword = 'Nova senha é obrigatória';
    else if (newPassword.length < 6) newErrors.newPassword = 'Nova senha deve ter pelo menos 6 caracteres';
    if (!confirmPassword) newErrors.confirm = 'Confirme a nova senha';
    else if (confirmPassword !== newPassword) newErrors.confirm = 'As senhas não conferem';
    if (newPassword && currentPassword && newPassword === currentPassword) {
      newErrors.newPassword = 'A nova senha deve ser diferente da atual';
    }
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validate()) return;

    setLoading(true);
    try {
      await apiHelpers.changePassword(currentPassword, newPassword);
      toast({
        title: 'Senha alterada',
        message: 'Sua senha foi atualizada. Faça login novamente.',
        type: 'success',
      });
      await logout();
      navigate('/login', { replace: true });
    } catch (error: any) {
      const message =
        error.response?.data?.error ||
        (error.response ? 'Não foi possível alterar a senha' : 'Não foi possível conectar ao servidor.');
      toast({ title: 'Erro', message, type: 'error' });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 px-4">
      <div className="w-full max-w-md">
        <div className="text-center mb-8">
          <div className="inline-flex items-center gap-2 mb-4">
            <div className="w-12 h-12 bg-primary-600 rounded-xl flex items-center justify-center">
              <ShoppingCart className="w-7 h-7 text-white" />
            </div>
            <span className="text-2xl font-bold text-gray-900">PDV Master</span>
          </div>
          <h1 className="text-xl font-semibold text-gray-900 flex items-center justify-center gap-2">
            <KeyRound className="w-5 h-5" />
            {forced ? 'Troca de senha obrigatória' : 'Alterar senha'}
          </h1>
          <p className="text-gray-500 mt-1">
            {forced
              ? 'Por segurança, defina uma nova senha antes de continuar.'
              : 'Informe sua senha atual e escolha uma nova senha.'}
          </p>
        </div>

        <div className="card">
          <div className="card-body">
            <form onSubmit={handleSubmit} className="space-y-5">
              <div>
                <label htmlFor="current-password" className="label">Senha atual</label>
                <div className="relative">
                  <input
                    id="current-password"
                    type={showPassword ? 'text' : 'password'}
                    className={`input pr-12 ${errors.current ? 'border-danger-500 focus:ring-danger-500' : ''}`}
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    placeholder="••••••••"
                    autoComplete="current-password"
                    disabled={loading}
                  />
                  <button
                    type="button"
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                    onClick={() => setShowPassword(!showPassword)}
                  >
                    {showPassword ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                  </button>
                </div>
                {errors.current && <p className="mt-1 text-sm text-danger-600">{errors.current}</p>}
              </div>

              <div>
                <label htmlFor="new-password" className="label">Nova senha</label>
                <input
                  id="new-password"
                  type={showPassword ? 'text' : 'password'}
                  className={`input ${errors.newPassword ? 'border-danger-500 focus:ring-danger-500' : ''}`}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Mínimo 6 caracteres"
                  autoComplete="new-password"
                  disabled={loading}
                />
                {errors.newPassword && <p className="mt-1 text-sm text-danger-600">{errors.newPassword}</p>}
              </div>

              <div>
                <label htmlFor="confirm-password" className="label">Confirmar nova senha</label>
                <input
                  id="confirm-password"
                  type={showPassword ? 'text' : 'password'}
                  className={`input ${errors.confirm ? 'border-danger-500 focus:ring-danger-500' : ''}`}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Repita a nova senha"
                  autoComplete="new-password"
                  disabled={loading}
                />
                {errors.confirm && <p className="mt-1 text-sm text-danger-600">{errors.confirm}</p>}
              </div>

              <button type="submit" className="btn-primary w-full py-3" disabled={loading}>
                {loading ? (
                  <span className="flex items-center justify-center gap-2">
                    <Loader2 className="w-5 h-5 animate-spin" />
                    Salvando...
                  </span>
                ) : (
                  'Salvar nova senha'
                )}
              </button>

              {!forced && (
                <button
                  type="button"
                  className="btn-secondary w-full py-2.5"
                  disabled={loading}
                  onClick={() => navigate(-1)}
                >
                  Cancelar
                </button>
              )}
            </form>
          </div>
        </div>
      </div>
    </div>
  );
}
