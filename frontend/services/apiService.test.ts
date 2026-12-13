import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { apiService } from './apiService';

describe('apiService — falhas de autenticação', () => {
    beforeEach(() => {
        localStorage.clear();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('mostra a mensagem do servidor quando o login é recusado', async () => {
        vi.stubGlobal('fetch', vi.fn(async () => new Response(
            JSON.stringify({ error: 'Usuário ou senha inválidos' }),
            { status: 401, headers: { 'Content-Type': 'application/json' } }
        )));

        await expect(apiService.post('/auth/login', { email: 'joao@teste.com', password: 'errada' }))
            .rejects.toThrow('Usuário ou senha inválidos');
    });

    it('encerra a sessão quando uma rota protegida responde 401', async () => {
        localStorage.setItem('token', 'jwt-antigo');
        localStorage.setItem('pdv_master_session', '{"id":"1"}');
        vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));

        await expect(apiService.post('/customers', { name: 'Teste' }))
            .rejects.toThrow(/Sessão expirada/);
        expect(localStorage.getItem('token')).toBeNull();
        expect(localStorage.getItem('pdv_master_session')).toBeNull();
    });
});
