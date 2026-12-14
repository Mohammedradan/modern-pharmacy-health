import { defineConfig } from 'vite';

export default defineConfig({
  base: '/app/',
  publicDir: false,
  build: {
    assetsDir: '',
    target: 'es2020',
    rolldownOptions: {
      output: { chunkFileNames: 'index-[hash].js', assetFileNames: 'index-[hash][extname]' },
    },
  },
});
