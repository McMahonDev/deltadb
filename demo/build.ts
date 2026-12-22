/** Bundles the demo into ./dist (static files served by the Worker's assets binding). */
import { build } from "esbuild";
import { copyFileSync, mkdirSync, rmSync } from "node:fs";

const here = new URL("./", import.meta.url).pathname, root = here + "../", out = here + "dist/";
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
await build({ entryPoints: { page: here + "page.ts", owner: here + "owner.ts" }, bundle: true, format: "esm", outdir: out, target: "es2022", logLevel: "error", conditions: ["browser"], minify: false });
copyFileSync(root + "node_modules/@sqlite.org/sqlite-wasm/dist/sqlite3.wasm", out + "sqlite3.wasm");
for (const f of ["index.html", "device.html", "style.css"]) copyFileSync(here + f, out + f);
console.log("built", out);
