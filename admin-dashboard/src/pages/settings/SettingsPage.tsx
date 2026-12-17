import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api, apiHelpers } from '../../lib/api';
import { Save, CheckCircle, AlertCircle, Building, FileText, CreditCard, Settings as SettingsIcon } from 'lucide-react';
import { useToast } from '../../components/Toast';

type FieldType = 'text' | 'textarea' | 'select' | 'number';

interface FieldDef {
  key: string;
  label: string;
  type: FieldType;
  options?: string[];
  required?: boolean;
}

const sections = [
  { key: 'company', label: 'Dados da Empresa', icon: Building },
  { key: 'fiscal', label: 'Configurações Fiscais', icon: FileText },
  { key: 'payment', label: 'Configurações de Pagamento', icon: CreditCard },
  { key: 'system', label: 'Sistema', icon: SettingsIcon },
];

const sectionFields: Record<string, FieldDef[]> = {
  company: [
    { key: 'corporateName', label: 'Razão Social', type: 'text', required: true },
    { key: 'fantasyName', label: 'Nome Fantasia', type: 'text', required: true },
    { key: 'cnpj', label: 'CNPJ', type: 'text', required: true },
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
    { key: 'phone', label: 'Telefone', type: 'text' },
  ],
  fiscal: [
    { key: 'environment', label: 'Ambiente', type: 'select', options: ['1 - Produção', '2 - Homologação'] },
    { key: 'nfeSeries', label: 'Série NF-e', type: 'number' },
    { key: 'nfceSeries', label: 'Série NFC-e', type: 'number' },
    { key: 'cscId', label: 'CSC ID', type: 'text' },
    { key: 'cscToken', label: 'CSC Token', type: 'text' },
  ],
  payment: [
    { key: 'pixKey', label: 'Chave PIX', type: 'text' },
    {
      key: 'pixKeyType',
      label: 'Tipo da Chave PIX',
      type: 'select',
      options: ['CPF', 'CNPJ', 'EMAIL', 'PHONE', 'RANDOM'],
    },
  ],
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

  const { data: settings, isLoading } = useQuery({
    queryKey: ['settings'],
    queryFn: apiHelpers.getSettings,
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

  const handleChange = (field: string, value: any) => {
    setFormData((prev) => ({ ...prev, [field]: value }));
    setSaveStatus('idle');
  };

  const hasChanges = JSON.stringify(formData) !== JSON.stringify(originalData);

  if (isLoading) {
    return (
      <div className="p-8 text-center">
        <div className="animate-spin rounded-full h-8 w-8 border-4 border-primary-500 border-t-transparent mx-auto" />
      </div>
    );
  }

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
                  onClick={() => setActiveSection(section.key)}
                  className={`w-full text-left px-4 py-2.5 rounded-lg text-sm font-medium transition-colors ${
                    activeSection === section.key
                      ? 'bg-primary-50 text-primary-700'
                      : 'text-gray-600 hover:bg-gray-100'
                  }`}
                >
                  {section.label}
                </button>
              ))}
            </nav>
          </div>
          <div className="flex-1 p-6 lg:p-8 overflow-y-auto">
            <div className="max-w-2xl">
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
                  <button
                    onClick={() => saveMutation.mutate(formData)}
                    disabled={!hasChanges || saveMutation.isPending}
                    className="btn-primary"
                  >
                    <Save className="w-4 h-4" />
                    {saveMutation.isPending ? 'Salvando...' : 'Salvar'}
                  </button>
                </div>
              </div>

              <form onSubmit={(e) => { e.preventDefault(); saveMutation.mutate(formData); }} className="space-y-6">
                {(sectionFields[activeSection] ?? []).map((field) => (
                  <div key={field.key}>
                    <label className="label">
                      {field.label}
                      {field.required && <span className="text-danger-500"> *</span>}
                    </label>

                    {field.type === 'select' ? (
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
                      />
                    ) : (
                      <input
                        type="text"
                        className="input"
                        value={formData[field.key] ?? ''}
                        onChange={(e) => handleChange(field.key, e.target.value)}
                        required={field.required}
                      />
                    )}
                  </div>
                ))}
              </form>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
