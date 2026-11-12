import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { fileURLToPath, URL } from "node:url"
import { defineConfig } from "vite"

export default defineConfig(({ mode }) => ({
  // GitHub Pages project site: https://mzee04.github.io/takeback/
  base: mode === "production" ? "/takeback/" : "/",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      buffer: "buffer",
      util: "util",
    },
  },
  server: {
    host: "0.0.0.0",
    port: 4287,
    strictPort: true,
  },
  preview: {
    host: "0.0.0.0",
    port: 4287,
    strictPort: true,
  },
}))
