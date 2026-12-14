import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import type { Plugin } from "vite";

const resolve = createRequire(import.meta.url).resolve;
const page = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Yochacha · Swagger UI</title>
  <link rel="icon" href="data:,">
  <link rel="stylesheet" href="/docs/ui.css">
</head>
<body style="margin:0">
  <div id="swagger-ui"></div>
  <script src="/docs/ui.js"></script>
  <script src="/docs/init.js"></script>
</body>
</html>`;
const init = `SwaggerUIBundle({
  dom_id: "#swagger-ui",
  url: "/docs/openapi.json",
  validatorUrl: null,
  deepLinking: true,
  displayOperationId: true,
  docExpansion: "none",
  filter: true,
  supportedSubmitMethods: ["get"]
});`;

// 仅在本地开发时挂载，按白名单读取本机依赖和当前导出的规范。
export function swagger(): Plugin {
  return {
    name: "yochacha-swagger",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const path = req.url?.split("?")[0];
        if (path === "/swagger" || path === "/swagger/" || path === "/docs/") {
          res.writeHead(302, { Location: "/docs" }).end();
          return;
        }
        if (path !== "/docs" && !path?.startsWith("/docs/")) return next();
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Referrer-Policy", "no-referrer");
        res.setHeader(
          "Content-Security-Policy",
          "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'",
        );
        if (req.method !== "GET" && req.method !== "HEAD") {
          res.writeHead(405, { Allow: "GET, HEAD" }).end();
          return;
        }
        function send(type: string, body: string | Buffer) {
          res.setHeader("Content-Type", type + "; charset=utf-8");
          res.end(body);
        }
        try {
          switch (path) {
            case "/docs":
              return send("text/html", page);
            case "/docs/ui.js":
              return send(
                "text/javascript",
                await readFile(resolve("swagger-ui-dist/swagger-ui-bundle.js")),
              );
            case "/docs/ui.css":
              return send(
                "text/css",
                await readFile(resolve("swagger-ui-dist/swagger-ui.css")),
              );
            case "/docs/init.js":
              return send("text/javascript", init);
            case "/docs/openapi.json":
              return send(
                "application/json",
                await readFile(
                  new URL(
                    "../../packages/api-client/openapi.json",
                    import.meta.url,
                  ),
                ),
              );
            default:
              res.writeHead(404).end();
          }
        } catch (error) {
          next(error);
        }
      });
    },
  };
}
