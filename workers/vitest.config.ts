import { defineConfig } from 'vitest/config';
import { cloudflare } from '@cloudflare/vite-plugin';

export default defineConfig({
  plugins: [cloudflare()],
  
  test: {
    environment: 'miniflare',
    include: ['src/**/*.test.ts'],
    globals: true,
    setupFiles: ['./test/setup.ts'],
    poolOptions: {
      miniflare: {
        wranglerConfigPath: './wrangler.jsonc',
        // D1 local para testes
        d1Databases: ['DB'],
        kvNamespaces: ['CACHE_KV', 'SESSION_KV', 'RATE_LIMIT_KV'],
        r2Buckets: ['ASSETS_BUCKET', 'BACKUP_BUCKET'],
        queues: ['pdv-fiscal', 'pdv-sync', 'pdv-reports'],
        durableObjects: { CASH_REGISTER_DO: 'CashRegisterDurableObject' }
      }
    },
    testTimeout: 10000
  }
});