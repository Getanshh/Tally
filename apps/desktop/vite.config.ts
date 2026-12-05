import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const cloud = process.env.TALLYBRIDGE_CLOUD_URL ?? "http://localhost:8787";

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, strictPort: true, proxy: { "/api": cloud } },
  define: { __CLOUD_URL__: JSON.stringify(cloud) },
});
