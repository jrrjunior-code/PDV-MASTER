import { defineConfig } from 'vitest/config';

// Testes unitários com mocks de D1 (sem runtime Miniflare/Workers):
// os services recebem um D1Database falso injetado, então rodam em Node puro.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    globals: true,
    setupFiles: ['./test/setup.ts'],
    testTimeout: 10000
  }
});
