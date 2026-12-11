import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // shared/ lives above the frontend folder, so allow Vite to read it.
    fs: { allow: [".."] },
    proxy: {
      "/seats": "http://localhost:3000",
      "/holds": "http://localhost:3000",
    },
  },
});
