import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      // prompt lets `src/lib/offline/registerSW.ts` wait for user confirmation
      // via `waiting` / `messageSkipWaiting()` instead of swapping workers
      // mid-session and breaking lazy-loaded route chunks.
      registerType: "prompt",
      injectRegister: null,
      // Disable in dev: service workers + Vite HMR don't mix gracefully and
      // we want field testing to use the actual production-built worker.
      devOptions: { enabled: false },
      // globPatterns already matches public/*.svg; avoid duplicate icon entries
      // in Workbox's precache manifest.
      includeManifestIcons: false,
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
          { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
          { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
          {
            src: "/icon-512-maskable.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
          { src: "/icon-192.svg", sizes: "192x192", type: "image/svg+xml", purpose: "any" },
          { src: "/icon-512.svg", sizes: "512x512", type: "image/svg+xml", purpose: "any" },
        ],
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,svg,png,ico,woff2}"],
        // Don't precache MapLibre JS or CSS chunks: they are large and only
        // map routes need them.
        globIgnores: ["**/maplibre-*"],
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
        manualChunks(id) {
          // Keep Rollup's virtual \0commonjsHelpers.js alongside React so
          // Rollup never assigns it to the lazy `maplibre` chunk (which would
          // force the main entry chunk and /login to statically import and
          // modulepreload maplibre-gl).
          if (
            id.includes("commonjsHelpers") ||
            /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)
          ) {
            return "vendor-react";
          }
          if (
            /[\\/]node_modules[\\/](react-router|react-router-dom|@tanstack[\\/]react-query)[\\/]/.test(
              id,
            )
          ) {
            return "vendor-app";
          }
          if (/[\\/]node_modules[\\/]maplibre-gl[\\/]/.test(id)) {
            return "maplibre";
          }
          return undefined;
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
