import { defineConfig } from "vite";
import { fileURLToPath, URL } from "node:url";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// The direct client (src/direct): the same UI with no Prism Server behind it.
//   npx vite build -c vite.direct.config.ts   → dist-direct/, plain static files
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: { outDir: "dist-direct", rollupOptions: { input: here("./direct.html") } },
  resolve: { alias: { "@tauri-apps/api/core": here("./src/direct/invoke.ts"), "@tauri-apps/api/event": here("./src/tauri-shim/event.ts") } },
});
