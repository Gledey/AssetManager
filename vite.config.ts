import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { buildPlan, registrySource, styleSources } from "./scripts/modules.mjs";

function extensions(input?: string): Plugin {
  const { enabled, selection } = buildPlan(input);
  const virtualId = "\0virtual:modules";
  return {
    name: "asset-manager-extensions",
    enforce: "pre",
    resolveId(id) {
      if (id === "virtual:modules") return virtualId;
    },
    load(id) {
      if (id === virtualId) return registrySource(enabled);
    },
    transform(css, id) {
      if (id.split("?")[0].replaceAll("\\", "/").endsWith("/src/styles.css")) {
        return css.replace("/* module sources */", styleSources(enabled));
      }
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "modules.txt", source: selection + "\n" });
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [extensions(loadEnv(mode, ".", "VITE_MODULES").VITE_MODULES), react(), tailwindcss()],
  server: { port: 1420, strictPort: true, watch: { ignored: ["**/src-tauri/**", "**/.dev-data/**"] } },
}));
