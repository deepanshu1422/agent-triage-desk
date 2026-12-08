import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    env: { MODEL_MODE: 'mock', MASTRA_DB_URL: 'file::memory:' },
  },
})
