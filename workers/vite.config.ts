import { defineConfig } from 'vite';
import { cloudflare } from '@cloudflare/vite-plugin';

export default defineConfig({
  plugins: [
    cloudflare({
      // Configuração do Cloudflare Vite Plugin
      // Detecta automaticamente cloudflare.config.ts ou wrangler.jsonc
    })
  ],
  
  build: {
    target: 'es2022',
    minify: 'esbuild',
    sourcemap: true,
    rollupOptions: {
      external: ['@cloudflare/workers-types'],
      output: {
        format: 'esm',
        entryFileNames: 'index.mjs'
      }
    }
  },
  
  optimizeDeps: {
    exclude: ['@cloudflare/workers-types']
  },
  
  test: {
    environment: 'miniflare',
    include: ['src/**/*.test.ts'],
    globals: true
  }
});