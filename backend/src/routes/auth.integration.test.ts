import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import bcrypt from 'bcryptjs';
import { startTestApi, TestApi } from '../test/harness.js';
import { authRoutes } from './auth.js';

/**
 * Ciclo de vida de must_change_password (relatório item 9): o login expõe a
 * flag e a troca de senha pelo próprio usuário limpa a flag.
 */

let api: TestApi;
const EMAIL = 'troca-senha-it@pdvmaster.br';
const INITIAL = 'PrimeiraSenha#2026';
let userId = '';

beforeAll(async () => {
    api = await startTestApi([{ path: '/api/auth', router: authRoutes }]);

    const hash = await bcrypt.hash(INITIAL, 4);
    const row = await api.db.query(
        `INSERT INTO users (name, email, password_hash, role, must_change_password)
         VALUES ('Troca Senha', $1, $2, 'ADMIN', true)
         RETURNING id`,
        [EMAIL, hash]
    );
    userId = row.rows[0].id;
}, 60000);

afterAll(async () => {
    await api?.close();
}, 30000);

describe('must_change_password no fluxo de login/troca (relatório item 9)', () => {
    it('login devolve mustChangePassword = true para o admin recém-criado', async () => {
        const res = await api.post('/api/auth/login', {
            email: EMAIL,
            password: INITIAL
        });

        expect(res.status).toBe(200);
        expect(res.body.user.mustChangePassword).toBe(true);
        expect(res.body.token).toBeTruthy();
        const restricted = await api.get('/api/auth/profile', res.body.token);
        expect(restricted.status).toBe(403);
        expect(restricted.body.code).toBe('PASSWORD_CHANGE_REQUIRED');
    });

    it('change-password limpa must_change_password', async () => {
        const login = await api.post('/api/auth/login', {
            email: EMAIL,
            password: INITIAL
        });
        const token = login.body.token;

        const change = await api.post('/api/auth/change-password', {
            currentPassword: INITIAL,
            newPassword: 'SenhaNova#2026',
            confirmPassword: 'SenhaNova#2026'
        }, token);
        expect(change.status).toBe(200);
        expect((await api.get('/api/auth/profile', token)).status).toBe(401);

        const again = await api.post('/api/auth/login', {
            email: EMAIL,
            password: 'SenhaNova#2026'
        });
        expect(again.status).toBe(200);
        expect(again.body.user.mustChangePassword).toBe(false);

        expect(userId).toBeTruthy();
    });
});
