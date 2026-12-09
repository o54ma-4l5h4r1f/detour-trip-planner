import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/** The dev server injects an inline React-refresh script and an HMR socket: the CSP meta tag applies to the build only. */
const cspBuildOnly = (): Plugin => ({
  name: 'detour:csp-build-only',
  apply: 'serve',
  transformIndexHtml: { order: 'pre', handler: (html) => html.replace(/<meta\s+http-equiv="Content-Security-Policy"[\s\S]*?\/>/, '') },
});

export default defineConfig({
  plugins: [react(), cspBuildOnly()],
  server: { port: 5173 },
  build: {
    // fonts are fetched as files (font-src 'self' has no data:); small images may still be inlined (img-src allows data:)
    assetsInlineLimit: (file) => (/\.(woff2?|ttf|otf)$/.test(file) ? false : undefined),
  },
});
