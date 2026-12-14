import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      // autoUpdate ensures returning visitors always get the latest bundle;
      // registration is handled explicitly by `src/lib/offline/registerSW.ts`
      // via `workbox-window` so we don't double-register.
      registerType: "autoUpdate",
      injectRegister: null,
      // Disable in dev — service workers + Vite HMR don't mix gracefully and
      // we want field testing to use the actual production-built worker.
      devOptions: { enabled: false },
      includeAssets: ["favicon.svg"],
      manifest: {
        name: "CityWater",
        short_name: "CityWater",
        description: "Asset & work management for water utilities",
        theme_color: "#0f172a",
        background_color: "#020617",
        display: "standalone",
        orientation: "any",
        start_url: "/",
        scope: "/",
        icons: [
          {
            src: "/icon-192.svg",
            sizes: "192x192",
            type: "image/svg+xml",
            purpose: "any maskable",
          },
          {
            src: "/icon-512.svg",
            sizes: "512x512",
            type: "image/svg+xml",
            purpose: "any maskable",
          },
        ],
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,svg,png,ico,woff2}"],
        // Don't precache MapLibre chunks — they're large and only the /map
        // route needs them.
        globIgnores: ["**/maplibre-*.js"],
        // Each rebrand bumps cache names so old SWs purge cleanly.
        cacheId: "citywater",
        // Authenticated tenant /api/v1/* responses are deliberately NEVER
        // cached in Workbox CacheStorage (keyed only by URL, which would leak
        // Tenant A's data to Tenant B on shared field tablets). Offline reads
        // go through the tenant-scoped IndexedDB cache instead.
        runtimeCaching: [],
        navigateFallback: "/index.html",
        navigateFallbackDenylist: [/^\/api\//, /^\/tiles\//, /^\/healthz/],
      },
    }),
  ],
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          maplibre: ["maplibre-gl"],
        },
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": "http://127.0.0.1:5000",
      "/healthz": "http://127.0.0.1:5000",
    },
  },
});
