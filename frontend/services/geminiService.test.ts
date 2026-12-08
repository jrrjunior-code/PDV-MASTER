import { describe, it, expect, vi, afterEach } from 'vitest';

/**
 * Relatório item 17: geminiService lia process.env.API_KEY — no navegador
 * `process` nem existe (quebrava o bundle do Vite). A chave passa a vir de
 * import.meta.env.VITE_GEMINI_API_KEY, via getGeminiApiKey().
 */

describe('getGeminiApiKey (relatório item 17)', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.resetModules();
    });

    it('não referencia process.env (quebra o bundle do navegador)', async () => {
        const { readFile } = await import('node:fs/promises');
        const path = await import('node:path');
        const source = await readFile(
            path.resolve(process.cwd(), 'services/geminiService.ts'),
            'utf8'
        );
        expect(source).not.toContain('process.env');
    });

    it('lê a chave de import.meta.env.VITE_GEMINI_API_KEY', async () => {
        vi.stubEnv('VITE_GEMINI_API_KEY', 'chave-de-teste');
        vi.resetModules();

        const { getGeminiApiKey } = await import('./geminiService');
        expect(getGeminiApiKey()).toBe('chave-de-teste');
    });

    it('sem a chave configurada devolve undefined (sem crash)', async () => {
        vi.stubEnv('VITE_GEMINI_API_KEY', '');
        vi.resetModules();

        const { getGeminiApiKey } = await import('./geminiService');
        expect(getGeminiApiKey()).toBeFalsy();
    });
});
