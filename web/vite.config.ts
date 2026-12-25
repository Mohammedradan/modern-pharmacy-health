import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  base: '/app/',
  server: {
    host: '0.0.0.0',
    allowedHosts: ['.e2b.app'],
    // Allow the app sources plus the shared stylesheet/font assets imported from
    // server/public/. Listing paths disables the workspace-root fallback, so the
    // project root must be included explicitly for the dev preview to serve src/.
    fs: {
      allow: [
        fileURLToPath(new URL('.', import.meta.url)),
        fileURLToPath(new URL('../server/public/', import.meta.url)),
      ],
    },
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
        '/Cairo-Variable.woff2': ['../server/public/Cairo-Variable.woff2', 'font/woff2'],
        '/Cairo-Variable.ttf': ['../server/public/Cairo-Variable.ttf', 'font/ttf'],
      } as const;
      server.middlewares.use((req, res, next) => {
        // The dev server rewrites absolute document URLs with the `/app/` base,
        // so accept both `/Cairo-Variable.woff2` and `/app/Cairo-Variable.woff2`.
        // In production both are served from the platform public root.
        const path = (req.url ?? '').split('?')[0] ?? '';
        const asset = assets[(path.replace(/^\/app(?=\/)/, '') || '/') as keyof typeof assets];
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
        // Only third-party code is pinned to a chunk: route modules stay with
        // Rollup so every screen keeps a single, acyclic dependency graph.
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (/node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return 'vendor-react';
            if (/node_modules[\\/]zod[\\/]/.test(id)) return 'vendor-validation';
            return undefined;
          }
          // Shared navigation/session helpers of the platform pages.
          if (/server[\\/]public[\\/]platform-session\.js$/.test(id)) return 'platform';
          return undefined;
        },
      },
    },
  },
});
