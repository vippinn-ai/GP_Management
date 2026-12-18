// Dedicated loopback-only browser-local review server.
import { createServer } from "vite";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../", import.meta.url));
import { fixture } from "./f17-fixture.mjs";
const server = await createServer({
  root,
  envDir: false,
  define: { "import.meta.env.VITE_SUPABASE_URL": "undefined", "import.meta.env.VITE_SUPABASE_ANON_KEY": "undefined" },
  server: { host: "127.0.0.1", port: 4717, strictPort: true },
  plugins: [
    {
      name: "f17-review",
      configureServer(server) {
        server.middlewares.use("/review", (_req, res) => {
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          res.end(
            '<script>const k="game-parlour-management-system/v1";if(!localStorage.getItem(k))localStorage.setItem(k,JSON.stringify(' +
              JSON.stringify(fixture) +
              '));location.replace("/")</script>'
          );
        });
      }
    }
  ]
});
await server.listen();
server.printUrls();
