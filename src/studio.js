import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { captureSite } from "./capture.js";
import { startMirrorServer } from "./server.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TOOL_ROOT = path.resolve(__dirname, "..");
const SITES_DIR = path.join(TOOL_ROOT, "sites");
const UI_PATH = path.join(TOOL_ROOT, "public", "index.html");

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
      if (data.length > 1024 * 64) {
        reject(new Error("Payload too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

function findFreePort(startPort = 4173) {
  return new Promise((resolve, reject) => {
    const tryPort = (port) => {
      const tester = net.createServer();
      tester.once("error", (err) => {
        if (err.code === "EADDRINUSE") {
          tryPort(port + 1);
        } else {
          reject(err);
        }
      });
      tester.once("listening", () => {
        tester.close(() => resolve(port));
      });
      tester.listen(port, "127.0.0.1");
    };
    tryPort(startPort);
  });
}

function getDirSizeBytes(dirPath) {
  let total = 0;
  try {
    for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
      const full = path.join(dirPath, entry.name);
      if (entry.isDirectory()) total += getDirSizeBytes(full);
      else if (entry.isFile()) total += fs.statSync(full).size;
    }
  } catch {}
  return total;
}

function safeSiteDir(name) {
  if (!name || name.includes("/") || name.includes("\\") || name.includes("..")) {
    return null;
  }
  const full = path.resolve(SITES_DIR, name);
  if (!full.startsWith(SITES_DIR + path.sep)) return null;
  return full;
}

export function startStudioServer({ port = 4100, host = "127.0.0.1", openBrowser = false } = {}) {
  fs.mkdirSync(SITES_DIR, { recursive: true });

  // Active preview servers: siteName -> { server, url, port }
  const previewServers = new Map();
  // Active capture jobs: jobId -> { status, url, logs, listeners, result, error }
  const jobs = new Map();

  function listSites() {
    fs.mkdirSync(SITES_DIR, { recursive: true });
    const entries = fs.readdirSync(SITES_DIR, { withFileTypes: true });
    const sites = [];

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const sitePath = path.join(SITES_DIR, entry.name);
      const manifestFile = path.join(sitePath, "__mirror_manifest.json");
      let manifest = {};
      if (fs.existsSync(manifestFile)) {
        try {
          manifest = JSON.parse(fs.readFileSync(manifestFile, "utf-8"));
        } catch {}
      }
      const running = previewServers.get(entry.name);
      sites.push({
        name: entry.name,
        targetUrl: manifest.targetUrl || `https://${entry.name}`,
        capturedAt: manifest.capturedAt || null,
        totalAssets: manifest.totalAssets || 0,
        sizeBytes: getDirSizeBytes(sitePath),
        running: Boolean(running),
        previewUrl: running ? running.url : null,
        port: running ? running.port : null,
      });
    }

    sites.sort((a, b) => (b.capturedAt || "").localeCompare(a.capturedAt || ""));
    return sites;
  }

  async function ensurePreviewServer(siteName) {
    const existing = previewServers.get(siteName);
    if (existing) return existing;

    const sitePath = safeSiteDir(siteName);
    if (!sitePath || !fs.existsSync(sitePath)) {
      throw new Error("Site not found");
    }

    const freePort = await findFreePort(4173);
    const { server, url } = await startMirrorServer(sitePath, { port: freePort, host });
    const record = { server, url, port: freePort };
    previewServers.set(siteName, record);
    server.on("close", () => {
      if (previewServers.get(siteName) === record) {
        previewServers.delete(siteName);
      }
    });
    return record;
  }

  function stopPreviewServer(siteName) {
    const existing = previewServers.get(siteName);
    if (!existing) return false;
    existing.server.close();
    previewServers.delete(siteName);
    return true;
  }

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || "/", `http://${host}:${port}`);
    const pathname = reqUrl.pathname;

    try {
      // Serve Studio UI
      if (req.method === "GET" && (pathname === "/" || pathname === "/index.html")) {
        const html = fs.readFileSync(UI_PATH, "utf-8");
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(html);
        return;
      }

      // List captured sites
      if (req.method === "GET" && pathname === "/api/sites") {
        return sendJson(res, 200, { sites: listSites() });
      }

      // Start capture job
      if (req.method === "POST" && pathname === "/api/capture") {
        const body = await readJsonBody(req);
        let rawUrl = String(body.url || "").trim();
        if (!rawUrl) return sendJson(res, 400, { error: "URL is required" });
        if (!/^https?:\/\//i.test(rawUrl)) rawUrl = "https://" + rawUrl;

        let parsed;
        try {
          parsed = new URL(rawUrl);
        } catch {
          return sendJson(res, 400, { error: "URL không hợp lệ" });
        }

        const folderName = parsed.hostname.replace(/[^a-zA-Z0-9.-]/g, "_");
        const outDir = path.join(SITES_DIR, folderName);
        const jobId = crypto.randomBytes(6).toString("hex");

        const job = {
          id: jobId,
          url: parsed.href,
          siteName: folderName,
          status: "running",
          logs: [],
          listeners: new Set(),
          result: null,
          error: null,
        };
        jobs.set(jobId, job);

        const broadcast = (event, data) => {
          const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
          for (const listener of job.listeners) {
            try {
              listener.write(payload);
            } catch {}
          }
        };

        // Stop old preview server if re-capturing same site so fresh manifest is loaded later
        stopPreviewServer(folderName);

        captureSite(parsed.href, {
          outDir,
          onLog: (line) => {
            job.logs.push(line);
            broadcast("log", { line });
          },
        })
          .then(async (result) => {
            job.status = "done";
            job.result = { siteName: folderName, totalAssets: result.totalAssets };
            const preview = await ensurePreviewServer(folderName).catch(() => null);
            broadcast("done", {
              siteName: folderName,
              totalAssets: result.totalAssets,
              previewUrl: preview?.url || null,
            });
            for (const listener of job.listeners) listener.end();
            job.listeners.clear();
          })
          .catch((err) => {
            job.status = "error";
            job.error = err?.message || String(err);
            broadcast("fail", { error: job.error });
            for (const listener of job.listeners) listener.end();
            job.listeners.clear();
          });

        return sendJson(res, 200, { jobId, siteName: folderName });
      }

      // SSE log stream for a capture job
      if (req.method === "GET" && pathname.startsWith("/api/jobs/") && pathname.endsWith("/stream")) {
        const jobId = pathname.slice("/api/jobs/".length, -"/stream".length);
        const job = jobs.get(jobId);
        if (!job) return sendJson(res, 404, { error: "Job not found" });

        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });

        for (const line of job.logs) {
          res.write(`event: log\ndata: ${JSON.stringify({ line })}\n\n`);
        }

        if (job.status === "done") {
          const running = previewServers.get(job.siteName);
          res.write(
            `event: done\ndata: ${JSON.stringify({
              ...job.result,
              previewUrl: running?.url || null,
            })}\n\n`
          );
          res.end();
          return;
        }
        if (job.status === "error") {
          res.write(`event: fail\ndata: ${JSON.stringify({ error: job.error })}\n\n`);
          res.end();
          return;
        }

        job.listeners.add(res);
        req.on("close", () => job.listeners.delete(res));
        return;
      }

      // Start preview server for a site
      if (req.method === "POST" && pathname === "/api/serve") {
        const { name } = await readJsonBody(req);
        const rec = await ensurePreviewServer(name);
        return sendJson(res, 200, { previewUrl: rec.url, port: rec.port });
      }

      // Stop preview server
      if (req.method === "POST" && pathname === "/api/stop") {
        const { name } = await readJsonBody(req);
        stopPreviewServer(name);
        return sendJson(res, 200, { ok: true });
      }

      // Open site folder in Finder / OS file explorer
      if (req.method === "POST" && pathname === "/api/open-folder") {
        const { name } = await readJsonBody(req);
        const sitePath = safeSiteDir(name);
        if (!sitePath || !fs.existsSync(sitePath)) {
          return sendJson(res, 404, { error: "Site not found" });
        }
        const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
        execFile(cmd, [sitePath], () => {});
        return sendJson(res, 200, { ok: true });
      }

      // Delete a captured site
      if (req.method === "DELETE" && pathname.startsWith("/api/sites/")) {
        const name = decodeURIComponent(pathname.slice("/api/sites/".length));
        const sitePath = safeSiteDir(name);
        if (!sitePath || !fs.existsSync(sitePath)) {
          return sendJson(res, 404, { error: "Site not found" });
        }
        stopPreviewServer(name);
        fs.rmSync(sitePath, { recursive: true, force: true });
        return sendJson(res, 200, { ok: true });
      }

      return sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      return sendJson(res, 500, { error: err?.message || String(err) });
    }
  });

  process.on("SIGINT", () => {
    for (const rec of previewServers.values()) rec.server.close();
    server.close(() => process.exit(0));
  });

  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(port, host, () => {
      const url = `http://${host}:${port}`;
      console.log(`\n✨ Web Mirror Studio is running at: ${url}`);
      console.log(`   Sites directory: ${SITES_DIR}`);
      console.log(`   Press Ctrl+C to quit.\n`);
      if (openBrowser) {
        const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
        execFile(cmd, [url], () => {});
      }
      resolve({ server, url });
    });
  });
}
