import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { designThemeAlias } from "./scripts/design-theme.ts";

const project = process.cwd();
const gallery = resolve(project, "src/development/workbench-ui");
export default defineConfig({
    root: gallery,
    publicDir: resolve(project, "public"),
    build: {
        rolldownOptions: {
            input: [
                resolve(gallery, "index.html"),
                resolve(gallery, "fixtures/smooth-dropdown.html"),
            ],
        },
    },
    cacheDir: resolve(project, "node_modules/.vite-workbench-ui"),
    resolve: { tsconfigPaths: true, alias: designThemeAlias(project) },
    plugins: [react(), tailwindcss()],
    server: {
        host: "127.0.0.1",
        port: 3002,
        strictPort: true,
        fs: { allow: [project] },
    },
});
