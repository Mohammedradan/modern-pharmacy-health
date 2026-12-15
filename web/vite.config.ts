import { defineConfig } from 'vite';

export default defineConfig({
  base: '/app/',
  server: { host: '0.0.0.0', allowedHosts: ['.e2b.app'] },
  publicDir: false,
  build: {
    assetsDir: '',
    target: 'es2020',
    rolldownOptions: {
      output: { chunkFileNames: 'index-[hash].js', assetFileNames: 'index-[hash][extname]' },
    },
  },
});
