import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
	plugins: [react(), tailwindcss()],
	resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
	build: { chunkSizeWarningLimit: 1300 },
	server: {
		host: "127.0.0.1",
		port: 8788,
		strictPort: true,
		// The server compares Host with Origin, so the page's own address has to reach it as it is.
		proxy: { "/api": { target: process.env.LINHCHI_SERVER ?? "http://127.0.0.1:8787", changeOrigin: false } },
	},
});
