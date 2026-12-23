import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Production/Docker: dashboard is served at /dashboard/ behind the same host as the API.
// Local `npm run dev` also uses this base — open http://localhost:5173/dashboard/
// The engine view loads on its own (App.tsx), and its chart library with it.
export default defineConfig({
  base: "/dashboard/",
  plugins: [react()],
});
