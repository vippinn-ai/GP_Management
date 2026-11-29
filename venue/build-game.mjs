import { build } from "esbuild";
import { fileURLToPath } from "node:url";
const path = (name) => fileURLToPath(new URL(name, import.meta.url));
await build({
  entryPoints: [path("./game-pricing.ts")],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile: path("./.build/game-pricing.cjs"),
  target: "node20",
  logLevel: "warning"
});
