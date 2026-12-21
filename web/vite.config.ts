import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  base: '/app/',
  server: {
    host: '0.0.0.0',
    allowedHosts: ['.e2b.app'],
    // Allow the single shared token stylesheet imported from server/public/.
    fs: { allow: [fileURLToPath(new URL('../server/public/', import.meta.url))] },
  },
  publicDir: false,
  // Serve only the shared local assets needed by the development showcase.
  // The standalone showcase HTML is not an input to the production build.
  plugins: [{
    name: 'showcase-shared-assets',
    apply: 'serve',
    configureServer(server) {
      const assets = {
        '/icons.svg': ['../server/public/icons.svg', 'image/svg+xml'],
        '/alexandria-arabic.woff2': ['../server/public/alexandria-arabic.woff2', 'font/woff2'],
        '/Cairo-Variable.ttf': ['../server/public/Cairo-Variable.ttf', 'font/ttf'],
      } as const;
      server.middlewares.use((req, res, next) => {
        const asset = assets[(req.url ?? '').split('?')[0] as keyof typeof assets];
        if (!asset) return next();
        res.setHeader('Content-Type', asset[1]);
        res.end(readFileSync(fileURLToPath(new URL(asset[0], import.meta.url))));
      });
    },
  }],
  build: {
    assetsDir: '',
    target: 'es2020',
    rollupOptions: {
      output: {
        chunkFileNames: 'index-[hash].js',
        assetFileNames: 'index-[hash][extname]',
        manualChunks(id) {
          if (id.includes('node_modules/react') || id.includes('node_modules/react-dom')) return 'vendor';
          if (id.includes('platform-session')) return 'platform';
        },
      },
    },
  },
});
