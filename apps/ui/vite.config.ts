import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const API_PROXY = {
  "/v1": "http://127.0.0.1:8789",
  "/health": "http://127.0.0.1:8789",
};

export default defineConfig({
  plugins: [react()],
  server: {
    port: 4200,
    // the api lives on the node server; the dev proxy must follow it there
    proxy: API_PROXY,
  },
  // `preview` is a separate server with its own options: without this block the
  // built ui asked /v1 of vite, got a 404 from the static handler and showed an
  // empty graph — which reads exactly like «the graph failed to load».
  preview: {
    port: 4400,
    proxy: API_PROXY,
  },
});
