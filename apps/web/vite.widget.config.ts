import { defineConfig } from 'vite';

/**
 * Builds `/widget.js`, the website widget, as one self-contained IIFE file that a site
 * loads with a plain `<script>` tag. It has no React and no imports, and its name is not
 * hashed, because sites link it by a fixed URL.
 *
 * `npm run build` writes it to `dist/` after the app build. `npm run dev:widget` rebuilds it
 * into `public/` on every change, where the Vite dev server serves it; that copy is
 * git-ignored.
 */
export default defineConfig({
  publicDir: false,
  build: {
    outDir: process.env.WIDGET_OUT_DIR ?? 'dist',
    emptyOutDir: false,
    // ES2022 keeps class fields native. An older target makes esbuild emit field helpers
    // ahead of the IIFE, as globals on the host page (`var q=…`), where they could clash
    // with the site's own scripts.
    target: 'es2022',
    lib: {
      entry: 'src/widget/index.ts',
      name: 'AcruxWidget',
      formats: ['iife'],
      fileName: () => 'widget.js',
    },
  },
});
