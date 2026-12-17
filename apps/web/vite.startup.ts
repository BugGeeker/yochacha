import { readFileSync } from "node:fs";
import ts from "typescript";
import type { Plugin } from "vite";
import { copy, delay, fallback } from "./src/app/startup/content";

const read = (file: string) =>
  readFileSync(new URL("./src/app/startup/" + file, import.meta.url), "utf8");

export function startupScript() {
  // Keep this classic script outside the modern app's dependency graph and target.
  const { outputText } = ts.transpileModule(read("guard.ts"), {
    compilerOptions: {
      target: ts.ScriptTarget.ES5,
      module: ts.ModuleKind.None,
      removeComments: true,
    },
  });
  return `(function(startupCopy, startupDelay){\n${outputText}\n})(${JSON.stringify(copy)}, ${delay});`;
}

function fallbackHtml() {
  return read("fallback.html").replace(
    /%%(\w+)%%/g,
    (_, id: keyof typeof fallback) =>
      fallback[id].replaceAll("&", "&amp;").replaceAll("<", "&lt;"),
  );
}

export function startup(): Plugin {
  let src = "/startup.js";
  return {
    name: "startup",
    configureServer(server) {
      server.middlewares.use("/startup.js", (_req, res) => {
        res.setHeader("Content-Type", "text/javascript; charset=utf-8");
        res.end(startupScript());
      });
    },
    generateBundle() {
      const asset = this.emitFile({
        type: "asset",
        name: "startup.js",
        source: startupScript(),
      });
      src = "/" + this.getFileName(asset);
    },
    transformIndexHtml(html, { chunk }) {
      return {
        html: html.replace("<!-- startup -->", fallbackHtml()),
        tags: [
          {
            tag: "script",
            attrs: {
              defer: true,
              src,
              "data-entry": chunk ? "/" + chunk.fileName : "",
            },
            injectTo: "head-prepend",
          },
        ],
      };
    },
  };
}
