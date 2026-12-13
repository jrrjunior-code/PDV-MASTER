import OfflineCacheService from './offlineCacheService';

// Determina a URL da API baseado na configuração.
// No deploy (Worker/nginx) o próprio host serve /api, então o padrão é a
// origem da página. Só o servidor de desenvolvimento do Vite fala com o
// backend local em :3001.
const getApiBaseUrl = (): string => {
    const configured = import.meta.env.VITE_API_URL;
    if (configured) {
        return configured;
    }
    if (import.meta.env.DEV) {
        return 'http://localhost:3001/api';
    }
    return `${window.location.origin}/api`;
};

const API_BASE_URL = getApiBaseUrl();

const cacheScope = (endpoint: string): string | undefined => {
    try {
        const user = JSON.parse(localStorage.getItem('pdv_master_session') || 'null');
        const allowed = endpoint === '/products?active=true' || endpoint === '/register/current'
            || (endpoint === '/settings' && user?.role === 'CASHIER');
        return allowed && user?.id ? `${user.id}:${user.role}` : undefined;
    } catch {
        return undefined;
    }
};

// Verifica se está online
const isOnline = (): boolean => {
    return navigator.onLine;
};

export const apiService = {
    get: async (endpoint: string) => {
        const url = `${API_BASE_URL}${endpoint}`;

        const scope = cacheScope(endpoint);
        const cacheKey = scope ? `${scope}:${url}` : undefined;
        if (!isOnline()) {
            const cached = cacheKey ? await OfflineCacheService.get(cacheKey, 'GET') : null;
            if (cached) return cached;
            throw new Error('Modo offline: dados não disponíveis no cache local.');
        }

        try {
            const response = await fetch(url, {
                headers: {
                    'Authorization': `Bearer ${localStorage.getItem('token')}`
                }
            });
            if (response.status === 401) {
                localStorage.removeItem('token');
                localStorage.removeItem('pdv_master_session');
                window.location.href = '/#/login';
                throw new Error('Sessão expirada. Por favor, faça login novamente.');
            }
            if (!response.ok) {
                throw new Error(`Erro na requisição: ${response.status} ${response.statusText}`);
            }
            const data = await response.json();
            if (cacheKey) await OfflineCacheService.set(cacheKey, 'GET', data).catch(() => undefined);
            return data;
        } catch (error: any) {
            throw error;
        }
    },

    post: async (endpoint: string, data?: any) => {
        const url = `${API_BASE_URL}${endpoint}`;

        if (!isOnline()) {
            throw new TypeError('Sem conexão com o servidor.');
        }

        try {
            const response = await fetch(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${localStorage.getItem('token')}`
                },
                body: data ? JSON.stringify(data) : undefined
            });
            // 401 no login significa credencial inválida, não sessão expirada.
            if (response.status === 401 && endpoint !== '/auth/login') {
                localStorage.removeItem('token');
                localStorage.removeItem('pdv_master_session');
                window.location.href = '/#/login';
                throw new Error('Sessão expirada. Por favor, faça login novamente.');
            }
            if (!response.ok) {
                const errorData = await response.json().catch(() => ({}));
                throw new Error(errorData.error || `Erro na requisição: ${response.status}`);
            }
            return await response.json();
        } catch (error: any) {
            throw error;
        }
    },

    put: async (endpoint: string, data?: any) => {
        const url = `${API_BASE_URL}${endpoint}`;
        try {
            const response = await fetch(url, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${localStorage.getItem('token')}`
                },
                body: data ? JSON.stringify(data) : undefined
            });
            if (response.status === 401) {
                localStorage.removeItem('token');
                localStorage.removeItem('pdv_master_session');
                window.location.href = '/#/login';
                throw new Error('Sessão expirada. Por favor, faça login novamente.');
            }
            if (!response.ok) {
                const errorData = await response.json().catch(() => ({}));
                throw new Error(errorData.error || `Erro na requisição: ${response.status}`);
            }
            return await response.json();
        } catch (error: any) {
            throw error;
        }
    },

    delete: async (endpoint: string) => {
        const url = `${API_BASE_URL}${endpoint}`;
        try {
            const response = await fetch(url, {
                method: 'DELETE',
                headers: {
                    'Authorization': `Bearer ${localStorage.getItem('token')}`
                }
            });
            if (response.status === 401) {
                localStorage.removeItem('token');
                localStorage.removeItem('pdv_master_session');
                window.location.href = '/#/login';
                throw new Error('Sessão expirada. Por favor, faça login novamente.');
            }
            if (!response.ok) {
                throw new Error(`Erro na requisição: ${response.status}`);
            }
            return await response.json();
        } catch (error: any) {
            throw error;
        }
    },

    // --- Logo Upload using Local Backend ---
    uploadLogo: async (logoFile: File): Promise<{ message: string, path: string }> => {
        try {
            const formData = new FormData();
            formData.append('file', logoFile);

            const response = await fetch(`${API_BASE_URL}/uploads`, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${localStorage.getItem('token')}`
                },
                body: formData
            });

            if (response.status === 401) {
                localStorage.removeItem('token');
                localStorage.removeItem('pdv_master_session');
                window.location.href = '/#/login';
                throw new Error('Sessão expirada.');
            }

            if (!response.ok) throw new Error('Falha no upload da logo');
            const result = await response.json();

            // Save reference in settings via local API
            await apiService.put('/settings/app_logo_path', { value: result.url });

            return { message: 'Logo salva com sucesso!', path: result.url };
        } catch (error: any) {
            console.error('Error uploading logo:', error);
            throw new Error(error.message || 'Falha no upload da logo.');
        }
    },

    // --- Certificate Upload using Local Backend ---
    uploadCertificate: async (certFile: File, password: string): Promise<{ message: string }> => {
        try {
            const formData = new FormData();
            formData.append('file', certFile);

            const response = await fetch(`${API_BASE_URL}/uploads`, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${localStorage.getItem('token')}`
                },
                body: formData
            });

            if (response.status === 401) {
                localStorage.removeItem('token');
                localStorage.removeItem('pdv_master_session');
                window.location.href = '/#/login';
                throw new Error('Sessão expirada.');
            }

            if (!response.ok) throw new Error('Falha no upload do certificado');
            const result = await response.json();

            // Save password and path in settings
            await apiService.post('/settings/batch', {
                settings: {
                    nfce_cert_password: btoa(password),
                    nfce_cert_path: result.path
                }
            });

            return { message: 'Certificado salvo com sucesso!' };
        } catch (error: any) {
            console.error('Error uploading certificate:', error);
            throw new Error(error.message || 'Falha no upload do certificado.');
        }
    }
};
