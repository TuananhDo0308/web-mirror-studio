import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { guessMimeFromPath, normalizeRouteKey } from "./utils.js";

export function startMirrorServer(siteDir, { port = 4173, host = "127.0.0.1" } = {}) {
  const absDir = path.resolve(siteDir);
  const manifestPath = path.join(absDir, "__mirror_manifest.json");

  let manifest = { routes: {}, targetOrigin: "", entryPath: "/" };
  if (fs.existsSync(manifestPath)) {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
  }

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || "/", `http://${host}:${port}`);
    const exactKey = normalizeRouteKey(reqUrl.pathname, reqUrl.search);
    const pathOnlyKey = normalizeRouteKey(reqUrl.pathname, "");

    // 1. Exact route + query match in manifest (handles /_next/image?url=...&w=... etc.)
    let entry = manifest.routes?.[exactKey] || manifest.routes?.[pathOnlyKey];

    // 2. Fallback: map "/" to entryPath or "/index.html"
    if (!entry && (reqUrl.pathname === "/" || reqUrl.pathname === "/index.html")) {
      entry =
        manifest.routes?.[manifest.entryPath] ||
        manifest.routes?.["/"] ||
        manifest.routes?.["/index.html"];
    }

    let filePath = null;
    let contentType = null;

    if (entry) {
      filePath = path.join(absDir, entry.file);
      contentType = entry.contentType || guessMimeFromPath(filePath);
    } else {
      // 3. Direct filesystem lookup (for rewritten /__ext/... or plain static files)
      const rel = decodeURIComponent(reqUrl.pathname).replace(/^\/+/, "");
      const candidate = path.resolve(absDir, rel || "index.html");
      // Prevent directory traversal outside absDir
      if (candidate.startsWith(absDir) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        filePath = candidate;
        contentType = guessMimeFromPath(candidate);
      }
    }

    if (filePath && fs.existsSync(filePath)) {
      res.writeHead(200, {
        "Content-Type": contentType,
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-cache",
      });
      fs.createReadStream(filePath).pipe(res);
      return;
    }

    // Return 204 for missing beacon/analytics/prefetch calls so console stays clean
    if (req.method === "POST" || reqUrl.searchParams.has("_rsc")) {
      res.writeHead(204);
      res.end();
      return;
    }

    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end(`Not captured in offline mirror: ${exactKey}`);
  });

  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(port, host, () => {
      const url = `http://${host}:${port}`;
      console.log(`\n🚀 Offline mirror running at: ${url}`);
      console.log(`   Serving directory: ${absDir}`);
      if (manifest.targetUrl) {
        console.log(`   Captured from:     ${manifest.targetUrl}`);
      }
      console.log(`   Press Ctrl+C to stop.\n`);
      resolve({ server, url });
    });
  });
}
