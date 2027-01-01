import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import type { Plugin } from "vite";
import react from "@vitejs/plugin-react";

/** Writes sw.js with the names of the built files in it, for a device to keep. The engine view is left out. */
function offline(): Plugin {
  return {
    name: "heatguard-offline",
    apply: "build",
    enforce: "post",
    generateBundle(_, bundle) {
      const files = [
        ...Object.keys(bundle).filter((name) => name.startsWith("assets/") && !name.includes("EngineView")).sort(),
        "favicon.svg", "icon-192.png", "manifest.webmanifest",
      ];
      const page = bundle["index.html"];
      const version = createHash("sha256")
        .update(files.join() + (page?.type === "asset" ? page.source : "")).digest("hex").slice(0, 12);
      const source = readFileSync(new URL("./src/offline/sw.js", import.meta.url), "utf8")
        .replace("__FILES__", JSON.stringify(files))
        .replace("__VERSION__", JSON.stringify(version));
      this.emitFile({ type: "asset", fileName: "sw.js", source });
    },
  };
}

// Production/Docker: dashboard is served at /dashboard/ behind the same host as the API.
// Local `npm run dev` also uses this base — open http://localhost:5173/dashboard/
// The engine view loads on its own (App.tsx), and its chart library with it.
// A site's phones and tablets are often years old: the code is written for browsers from 2021 on.
export default defineConfig({
  base: "/dashboard/",
  build: { target: ["chrome87", "edge88", "firefox78", "safari14"] },
  plugins: [react(), offline()],
});
