import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api, apiHelpers } from '../../lib/api';
import { Save, CheckCircle, AlertCircle, Building, FileText, CreditCard, Settings as SettingsIcon, Server, Shield, Eye, EyeOff, RefreshCw } from 'lucide-react';
import { useToast } from '../../components/Toast';

type FieldType = 'text' | 'textarea' | 'select' | 'number' | 'file' | 'password';

interface FieldDef {
  key: string;
  label: string;
  type: FieldType;
  options?: string[];
  required?: boolean;
  placeholder?: string;
}

const sections = [
  { key: 'company', label: 'Dados da Empresa', icon: Building },
  { key: 'fiscal', label: 'Configurações Fiscais', icon: FileText },
  { key: 'payment', label: 'Configurações de Pagamento', icon: CreditCard },
  { key: 'acbr', label: 'ACBr Monitor', icon: Server },
  { key: 'audit', label: 'Logs de Auditoria', icon: Shield },
  { key: 'system', label: 'Sistema', icon: SettingsIcon },
];

const sectionFields: Record<string, FieldDef[]> = {
  company: [
    { key: 'corporateName', label: 'Razão Social', type: 'text', required: true },
    { key: 'fantasyName', label: 'Nome Fantasia', type: 'text', required: true },
    { key: 'cnpj', label: 'CNPJ', type: 'text', required: true, placeholder: '00.000.000/0000-00' },
    { key: 'ie', label: 'Inscrição Estadual', type: 'text' },
    {
      key: 'taxRegime',
      label: 'Regime Tributário',
      type: 'select',
      options: [
        '1 - Simples Nacional',
        '2 - Simples Nacional (Excesso)',
        '3 - Lucro Presumido',
        '4 - Lucro Real',
      ],
    },
    { key: 'address', label: 'Endereço Completo', type: 'textarea', required: true },
    { key: 'phone', label: 'Telefone', type: 'text', placeholder: '(00) 0000-0000' },
  ],
  fiscal: [
    { key: 'environment', label: 'Ambiente', type: 'select', options: ['1 - Produção', '2 - Homologação'] },
    { key: 'nfeSeries', label: 'Série NF-e', type: 'number' },
    { key: 'nfceSeries', label: 'Série NFC-e', type: 'number' },
    { key: 'cscId', label: 'CSC ID', type: 'text' },
    { key: 'cscToken', label: 'CSC Token', type: 'password' },
  ],
  payment: [
    { key: 'pixKey', label: 'Chave PIX', type: 'text', placeholder: 'chave@exemplo.com' },
    {
      key: 'pixKeyType',
      label: 'Tipo da Chave PIX',
      type: 'select',
      options: ['CPF', 'CNPJ', 'EMAIL', 'PHONE', 'RANDOM'],
    },
  ],
  acbr: [
    { key: 'enabled', label: 'Habilitado', type: 'select', options: ['true', 'false'] },
    { key: 'host', label: 'Host', type: 'text', placeholder: 'localhost' },
    { key: 'port', label: 'Porta', type: 'number', placeholder: '3434' },
    { key: 'timeout', label: 'Timeout (ms)', type: 'number', placeholder: '10000' },
  ],
  audit: [], // Dynamic - loaded from API
  system: [
    { key: 'version', label: 'Versão', type: 'text' },
    { key: 'lastMigrate', label: 'Última Migração', type: 'text' },
    { key: 'syncEnabled', label: 'Sincronização Ativada', type: 'select', options: ['true', 'false'] },
    { key: 'cacheEnabled', label: 'Cache Ativado', type: 'select', options: ['true', 'false'] },
  ],
};

export function SettingsPage() {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [activeSection, setActiveSection] = useState('company');
  const [formData, setFormData] = useState<Record<string, any>>({});
  const [originalData, setOriginalData] = useState<Record<string, any>>({});
  const [saveStatus, setSaveStatus] = useState<'idle' | 'success' | 'error'>('idle');
  const [showPassword, setShowPassword] = useState<Record<string, boolean>>({});
  const [testAcbrResult, setTestAcbrResult] = useState<{ success: boolean; message: string } | null>(null);
  const [testingAcbr, setTestingAcbr] = useState(false);
  const [logoPreview, setLogoPreview] = useState<string | null>(null);
  const [certPreview, setCertPreview] = useState<string | null>(null);

  const { data: settings, isLoading } = useQuery({
    queryKey: ['settings'],
    queryFn: apiHelpers.getSettings,
  });

  // Audit logs
  const { data: auditData, isLoading: auditLoading, refetch: refetchAudit } = useQuery({
    queryKey: ['audit-logs'],
    queryFn: () => apiHelpers.listAuditLogs({ limit: 50 }),
    enabled: activeSection === 'audit',
  });

  useEffect(() => {
    if (settings?.data && activeSection) {
      const sectionData = (settings.data as any)[activeSection] || {};
      setFormData({ ...sectionData });
      setOriginalData({ ...sectionData });
      setSaveStatus('idle');
    }
  }, [settings, activeSection]);

  const saveMutation = useMutation({
    mutationFn: (payload: Record<string, any>) => api.patch(`/settings/${activeSection}`, { value: payload }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['settings'] });
      setOriginalData({ ...formData });
      setSaveStatus('success');
      toast({ title: 'Salvo', message: 'Configurações atualizadas com sucesso', type: 'success' });
      window.setTimeout(() => setSaveStatus('idle'), 3000);
    },
    onError: (error: any) => {
      setSaveStatus('error');
      toast({
        title: 'Erro',
        message: error.response?.data?.error || 'Falha ao salvar',
        type: 'error',
      });
    },
  });

  const batchSaveMutation = useMutation({
    mutationFn: (payload: Record<string, any>) => apiHelpers.batchUpdateSettings(payload),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['settings'] });
      toast({ title: 'Salvo', message: 'Todas as configurações salvas', type: 'success' });
    },
    onError: (error: any) => {
      toast({ title: 'Erro', message: error.response?.data?.error || 'Falha ao salvar em lote', type: 'error' });
    },
  });

  const handleChange = (field: string, value: any) => {
    setFormData((prev) => ({ ...prev, [field]: value }));
    setSaveStatus('idle');
  };

  const handleFileChange = async (field: string, file: File | null) => {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      toast({ title: 'Erro', message: 'Arquivo muito grande (máx. 5MB)', type: 'error' });
      return;
    }

    // Logo: upload para R2 e salvar path em app_logo_path
    if (field === 'logo') {
      try {
        const res = await apiHelpers.uploadFile(file);
        const uploadPath = res.data?.path; // ex: "/uploads/file-xxx.png"
        if (uploadPath) {
          // Salva na chave raiz app_logo_path (lida pelo /pos/config)
          await apiHelpers.updateSetting('app_logo_path', uploadPath);
          setLogoPreview(res.data?.url);
          toast({ title: 'Sucesso', message: 'Logo atualizada', type: 'success' });
          queryClient.invalidateQueries({ queryKey: ['settings'] });
        }
      } catch (error: any) {
        toast({ title: 'Erro', message: error.response?.data?.error || 'Falha no upload', type: 'error' });
      }
      return;
    }

    // Certificate: mantém base64
    const reader = new FileReader();
    reader.onload = (e) => {
      const base64 = e.target?.result as string;
      handleChange(field, base64);
      if (field === 'certificate') setCertPreview(base64);
    };
    reader.readAsDataURL(file);
  };

  const testAcbr = async () => {
    if (!formData.host || !formData.port) {
      setTestAcbrResult({ success: false, message: 'Preencha host e porta' });
      return;
    }
    setTestingAcbr(true);
    setTestAcbrResult(null);
    try {
      const res = await api.post('/fiscal/status', {}, {
        headers: { 'X-ACBr-Host': formData.host, 'X-ACBr-Port': String(formData.port) },
      });
      setTestAcbrResult({ success: res.status === 200, message: res.data?.message || 'Conexão OK' });
    } catch (error: any) {
      setTestAcbrResult({ success: false, message: error.response?.data?.message || 'Falha na conexão' });
    } finally {
      setTestingAcbr(false);
    }
  };

  const hasChanges = JSON.stringify(formData) !== JSON.stringify(originalData);

  if (isLoading) {
    return (
      <div className="p-8 text-center">
        <div className="animate-spin rounded-full h-8 w-8 border-4 border-primary-500 border-t-transparent mx-auto" />
      </div>
    );
  }

  const currentSectionFields = activeSection === 'audit' ? [] : (sectionFields[activeSection] ?? []);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900 flex items-center gap-2">
          <SettingsIcon className="w-7 h-7 text-primary-600" /> Configurações
        </h1>
        <p className="text-gray-500 mt-1">Gerencie as configurações do sistema</p>
      </div>

      <div className="card">
        <div className="flex flex-col lg:flex-row">
          <div className="lg:w-64 border-b lg:border-b-0 lg:border-r border-gray-200">
            <nav className="p-4 space-y-1">
              {sections.map((section) => (
                <button
                  key={section.key}
                  onClick={() => { setActiveSection(section.key); if (section.key === 'audit') refetchAudit(); }}
                  className={`w-full text-left px-4 py-2.5 rounded-lg text-sm font-medium transition-colors flex items-center gap-2 ${
                    activeSection === section.key
                      ? 'bg-primary-50 text-primary-700'
                      : 'text-gray-600 hover:bg-gray-100'
                  }`}
                >
                  <section.icon className="w-5 h-5" />
                  {section.label}
                </button>
              ))}
            </nav>
          </div>
          <div className="flex-1 p-6 lg:p-8 overflow-y-auto">
            <div className="max-w-3xl">
              <div className="flex items-center justify-between mb-6 gap-4">
                <h2 className="text-xl font-semibold text-gray-900">
                  {sections.find((s) => s.key === activeSection)?.label}
                </h2>
                <div className="flex items-center gap-3">
                  {saveStatus === 'success' && (
                    <span className="flex items-center gap-1 text-sm text-success-600">
                      <CheckCircle className="w-4 h-4" /> Salvo
                    </span>
                  )}
                  {saveStatus === 'error' && (
                    <span className="flex items-center gap-1 text-sm text-danger-600">
                      <AlertCircle className="w-4 h-4" /> Erro ao salvar
                    </span>
                  )}
                  {activeSection !== 'audit' && (
                    <button
                      onClick={() => saveMutation.mutate(formData)}
                      disabled={!hasChanges || saveMutation.isPending}
                      className="btn-primary"
                    >
                      <Save className="w-4 h-4" />
                      {saveMutation.isPending ? 'Salvando...' : 'Salvar'}
                    </button>
                  )}
                  {activeSection !== 'audit' && hasChanges && (
                    <button
                      onClick={() => batchSaveMutation.mutate(settings?.data as any || {})}
                      className="btn-secondary"
                    >
                      Salvar Todas
                    </button>
                  )}
                </div>
              </div>

              {activeSection === 'audit' ? (
                <AuditLogsView
                  auditData={auditData}
                  auditLoading={auditLoading}
                  refetchAudit={refetchAudit}
                />
              ) : (
                <form onSubmit={(e) => { e.preventDefault(); saveMutation.mutate(formData); }} className="space-y-6">
                  {currentSectionFields.map((field) => (
                    <div key={field.key}>
                      <label className="label">
                        {field.label}
                        {field.required && <span className="text-danger-500"> *</span>}
                      </label>

                      {field.type === 'file' ? (
                        <div className="space-y-2">
                          <input
                            type="file"
                            className="input"
                            accept={field.key === 'logo' ? 'image/*' : '.pfx,.p12'}
                            onChange={(e) => {
                              const file = e.target.files?.[0] ?? null;
                              handleFileChange(field.key, file);
                            }}
                          />
                          {(field.key === 'logo' && logoPreview) || (field.key === 'certificate' && certPreview) ? (
                            <img
                              src={(field.key === 'logo' ? logoPreview : certPreview) || undefined}
                              alt="Preview"
                              className="max-h-32 max-w-64 rounded border"
                            />
                          ) : formData[field.key] ? (
                            <div className="text-sm text-gray-500">
                              {field.key === 'logo' ? 'Logo atual carregada' : 'Certificado carregado'}
                            </div>
                          ) : null}
                        </div>
                      ) : field.type === 'select' ? (
                        <select
                          className="input"
                          value={formData[field.key] ?? ''}
                          onChange={(e) => handleChange(field.key, e.target.value)}
                        >
                          <option value="">Selecione...</option>
                          {field.options?.map((opt) => (
                            <option key={opt} value={opt}>{opt}</option>
                          ))}
                        </select>
                      ) : field.type === 'textarea' ? (
                        <textarea
                          className="input min-h-[100px] resize-y"
                          rows={3}
                          value={formData[field.key] ?? ''}
                          onChange={(e) => handleChange(field.key, e.target.value)}
                        />
                      ) : field.type === 'number' ? (
                        <input
                          type="number"
                          className="input"
                          value={formData[field.key] ?? ''}
                          onChange={(e) =>
                            handleChange(field.key, e.target.value === '' ? '' : Number(e.target.value))
                          }
                          placeholder={field.placeholder}
                        />
                      ) : field.type === 'password' ? (
                        <div className="relative">
                          <input
                            type={showPassword[field.key] ? 'text' : 'password'}
                            className="input pr-12"
                            value={formData[field.key] ?? ''}
                            onChange={(e) => handleChange(field.key, e.target.value)}
                            placeholder={field.placeholder}
                          />
                          <button
                            type="button"
                            className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                            onClick={() => setShowPassword((prev) => ({ ...prev, [field.key]: !prev[field.key] }))}
                          >
                            {showPassword[field.key] ? <EyeOff className="w-5 h-5" /> : <Eye className="w-5 h-5" />}
                          </button>
                        </div>
                      ) : (
                        <input
                          type="text"
                          className="input"
                          value={formData[field.key] ?? ''}
                          onChange={(e) => handleChange(field.key, e.target.value)}
                          required={field.required}
                          placeholder={field.placeholder}
                        />
                      )}
                    </div>
                  ))}

                  {activeSection === 'acbr' && (
                    <div className="pt-4 border-t">
                      <div className="flex items-center gap-3">
                        <button
                          type="button"
                          onClick={testAcbr}
                          disabled={testingAcbr || !formData.host || !formData.port}
                          className="btn-secondary"
                        >
                          <RefreshCw className={`w-4 h-4 ${testingAcbr ? 'animate-spin' : ''}`} />
                          {testingAcbr ? 'Testando...' : 'Testar Conexão ACBr'}
                        </button>
                        {testAcbrResult && (
                          <span className={`flex items-center gap-1 text-sm ${testAcbrResult.success ? 'text-success-600' : 'text-danger-600'}`}>
                            {testAcbrResult.success ? (
                              <CheckCircle className="w-4 h-4" />
                            ) : (
                              <AlertCircle className="w-4 h-4" />
                            )}
                            {testAcbrResult.message}
                          </span>
                        )}
                      </div>
                    </div>
                  )}

                  {activeSection === 'company' && (
                    <div className="pt-4 border-t">
                      <h3 className="text-lg font-medium text-gray-900 mb-4 flex items-center gap-2">
                        Logo da Empresa
                        <span className="text-xs text-gray-400">(salva no R2, usada no PDV)</span>
                      </h3>
                      <div className="space-y-2">
                        <input
                          type="file"
                          accept="image/*"
                          className="input"
                          onChange={(e) => { const file = e.target.files?.[0] ?? null; handleFileChange('logo', file); }}
                        />
                        {logoPreview && (
                          <div className="flex items-center gap-3">
                            <img src={logoPreview} alt="Logo preview" className="max-h-24 max-w-48 rounded border" />
                            <span className="text-sm text-success-600">Logo atualizada — salva no PDV</span>
                          </div>
                        )}
                        {!logoPreview && formData.logo && (
                          <div className="text-sm text-gray-500">Logo atual carregada</div>
                        )}
                      </div>
                    </div>
                  )}

                  {activeSection === 'fiscal' && (
                    <div className="pt-4 border-t">
                      <h3 className="text-lg font-medium text-gray-900 mb-4">Certificado Digital (A1)</h3>
                      <div className="space-y-2">
                        <input
                          type="file"
                          accept=".pfx,.p12"
                          className="input"
                          onChange={(e) => { const file = e.target.files?.[0] ?? null; handleFileChange('certificate', file); }}
                        />
                        <input
                          type="password"
                          className="input"
                          placeholder="Senha do certificado"
                          value={formData.certPassword ?? ''}
                          onChange={(e) => handleChange('certPassword', e.target.value)}
                        />
                        {certPreview && <div className="text-sm text-success-600">Certificado carregado</div>}
                        {formData.certificate && !certPreview && (
                          <div className="text-sm text-gray-500">Certificado atual carregado</div>
                        )}
                      </div>
                    </div>
                  )}
                </form>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function AuditLogsView({ auditData, auditLoading, refetchAudit }: any) {
  const dateTime = (v?: string | null) => {
    if (!v) return '—';
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('pt-BR');
  };

  const logs = auditData?.data?.results ?? [];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-medium text-gray-900">Logs de Auditoria</h3>
        <button onClick={refetchAudit} className="btn-secondary">
          <RefreshCw className="w-4 h-4" /> Atualizar
        </button>
      </div>
      {auditLoading ? (
        <div className="p-8 text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-4 border-primary-500 border-t-transparent mx-auto" />
        </div>
      ) : logs.length === 0 ? (
        <div className="p-12 text-center">
          <Shield className="w-12 h-12 text-gray-300 mx-auto mb-2" />
          <p className="text-gray-500">Nenhum log de auditoria encontrado</p>
        </div>
      ) : (
        <div className="table-container">
          <table className="table">
            <thead>
              <tr>
                <th>Data/Hora</th>
                <th>Usuário</th>
                <th>Ação</th>
                <th>Recurso</th>
                <th>IP</th>
                <th>Severidade</th>
              </tr>
            </thead>
            <tbody>
              {logs.map((log: any) => (
                <tr key={log.id}>
                  <td>{dateTime(log.timestamp)}</td>
                  <td>{log.user_role} - {log.user_id?.slice(0, 8)}</td>
                  <td className="font-mono text-sm">{log.action}</td>
                  <td>{log.resource_type || '—'} {log.resource_id ? `(${log.resource_id.slice(0, 8)})` : ''}</td>
                  <td>{log.ip_address || '—'}</td>
                  <td>
                    <span className={`badge ${
                      log.severity === 'CRITICAL' ? 'badge-danger' : log.severity === 'WARNING' ? 'badge-warning' : 'badge-secondary'
                    }`}>
                      {log.severity}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}