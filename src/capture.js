import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import {
  extractCssUrls,
  extractJsAssetUrls,
  isTrackingUrl,
  normalizeRouteKey,
  rewriteCss,
  rewriteHtml,
  urlToLocalRelPath,
} from "./utils.js";

function ensureDir(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
}

export async function captureSite(targetUrl, options = {}) {
  const log = typeof options.onLog === "function" ? options.onLog : console.log;
  const parsedTarget = new URL(targetUrl);
  const targetOrigin = parsedTarget.origin;
  const domainFolder = parsedTarget.hostname.replace(/[^a-zA-Z0-9.-]/g, "_");
  const outDir = path.resolve(options.outDir || path.join(process.cwd(), "sites", domainFolder));
  const viewport = {
    width: options.width || 1440,
    height: options.height || 900,
  };
  const maxHoverElements = options.maxHover ?? 45;
  const scrollStep = options.scrollStep || 450;

  fs.mkdirSync(outDir, { recursive: true });

  log(`🌐 Capturing: ${targetUrl}`);
  log(`📁 Output:    ${outDir}`);

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: 2,
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  });

  const page = await context.newPage();

  // Manifest structures
  const routes = {}; // routeKey -> { file, contentType, originalUrl }
  const capturedUrls = new Set();
  const externalUrlMap = new Map(); // fullExternalUrl -> "/__ext/..."
  const cssFilesToProcess = []; // { filePath, originalUrl }
  const jsFilesToScan = []; // { filePath, originalUrl }
  let mainHtmlFile = null;

  async function saveBuffer(urlStr, buffer, contentType = "") {
    if (capturedUrls.has(urlStr)) return;
    capturedUrls.add(urlStr);

    const u = new URL(urlStr);
    const relPath = urlToLocalRelPath(urlStr, targetOrigin, contentType);
    const absPath = path.join(outDir, relPath);
    ensureDir(absPath);
    fs.writeFileSync(absPath, buffer);

    const posixRel = relPath.split(path.sep).join("/");
    const isSameOrigin = u.origin === targetOrigin;

    if (isSameOrigin) {
      const routeKey = normalizeRouteKey(u.pathname, u.search);
      routes[routeKey] = {
        file: posixRel,
        contentType: contentType || "",
        originalUrl: urlStr,
      };
      // Also map clean pathname if query-less entry doesn't exist yet
      const pathOnly = normalizeRouteKey(u.pathname, "");
      if (!routes[pathOnly]) {
        routes[pathOnly] = routes[routeKey];
      }
    } else {
      const localUrlPath = "/" + posixRel;
      externalUrlMap.set(urlStr, localUrlPath);
      routes[localUrlPath] = {
        file: posixRel,
        contentType: contentType || "",
        originalUrl: urlStr,
      };
    }

    const ctLower = (contentType || "").toLowerCase();
    if (ctLower.includes("text/css") || posixRel.endsWith(".css")) {
      cssFilesToProcess.push({ filePath: absPath, originalUrl: urlStr });
    } else if (
      ctLower.includes("javascript") ||
      posixRel.endsWith(".js") ||
      posixRel.endsWith(".mjs")
    ) {
      jsFilesToScan.push({ filePath: absPath, originalUrl: urlStr });
    }

    return absPath;
  }

  // Block noisy tracking scripts during capture so page loads faster & cleaner
  await page.route("**/*", (route) => {
    const reqUrl = route.request().url();
    if (isTrackingUrl(reqUrl)) {
      return route.abort();
    }
    return route.continue();
  });

  // Intercept every successful network response (including RAW SSR HTML before React mutates DOM!)
  const pendingSaves = [];
  page.on("response", (response) => {
    const req = response.request();
    const urlStr = response.url();
    if (!urlStr.startsWith("http://") && !urlStr.startsWith("https://")) return;
    if (isTrackingUrl(urlStr)) return;

    const status = response.status();
    if (status < 200 || status >= 300) return;

    const task = (async () => {
      try {
        const buffer = await response.body();
        const contentType = response.headers()["content-type"] || "";
        const savedPath = await saveBuffer(urlStr, buffer, contentType);

        if (
          req.isNavigationRequest() &&
          req.frame() === page.mainFrame() &&
          contentType.includes("text/html") &&
          !mainHtmlFile
        ) {
          mainHtmlFile = savedPath;
        }
      } catch {
        // Ignore responses whose body is unavailable (e.g. opaque redirects/aborted)
      }
    })();
    pendingSaves.push(task);
  });

  log("⏳ Step 1/4: Loading page and capturing raw SSR HTML + initial assets...");
  await page.goto(targetUrl, { waitUntil: "networkidle", timeout: 60000 }).catch(() => {
    log("   (networkidle timed out, continuing with loaded resources)");
  });
  await page.waitForTimeout(1500);

  log("📜 Step 2/4: Auto-scrolling page to trigger lazy chunks & scroll animations...");
  await page.evaluate(async (step) => {
    const totalHeight = Math.max(
      document.body.scrollHeight,
      document.documentElement.scrollHeight
    );
    for (let y = 0; y <= totalHeight; y += step) {
      window.scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 180));
    }
    window.scrollTo(0, totalHeight);
    await new Promise((r) => setTimeout(r, 400));
    window.scrollTo(0, 0);
    await new Promise((r) => setTimeout(r, 300));
  }, scrollStep);

  log("🖱️  Step 3/4: Hovering interactive elements & hero headings to trigger hover/WebGL/cursor assets...");
  const interactiveLocators = page.locator(
    "h1, h1 span, header a, nav a, button, [role='button'], [data-hover], main a"
  );
  const count = Math.min(await interactiveLocators.count(), maxHoverElements);
  for (let i = 0; i < count; i++) {
    try {
      const el = interactiveLocators.nth(i);
      if (await el.isVisible()) {
        const box = await el.boundingBox();
        if (box && box.width > 10 && box.height > 10) {
          await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
          await page.waitForTimeout(60);
        }
      }
    } catch {
      // Skip elements that detach, animate away, or are obscured
    }
  }
  await page.waitForTimeout(800);
  await Promise.allSettled(pendingSaves);

  // Step 4: Recursively scan captured CSS & JS for hidden/hover-only/cursor/dynamic-chunk assets
  log("🔍 Step 4/4: Scanning CSS & JS bundles for hover, cursor, font, WASM, and dynamic JS chunks...");
  const scannedFiles = new Set();
  for (let pass = 0; pass < 3; pass++) {
    const extraUrls = new Set();

    for (const { filePath, originalUrl } of [...cssFilesToProcess]) {
      if (scannedFiles.has(filePath)) continue;
      scannedFiles.add(filePath);
      try {
        const cssText = fs.readFileSync(filePath, "utf-8");
        for (const u of extractCssUrls(cssText, originalUrl)) {
          if (!capturedUrls.has(u) && !isTrackingUrl(u)) extraUrls.add(u);
        }
      } catch {}
    }

    for (const { filePath } of [...jsFilesToScan]) {
      if (scannedFiles.has(filePath)) continue;
      scannedFiles.add(filePath);
      try {
        const jsText = fs.readFileSync(filePath, "utf-8");
        for (const u of extractJsAssetUrls(jsText, targetOrigin)) {
          if (!capturedUrls.has(u) && !isTrackingUrl(u)) extraUrls.add(u);
        }
      } catch {}
    }

    if (extraUrls.size === 0) break;
    log(`   Pass ${pass + 1}: Found ${extraUrls.size} additional un-triggered assets/chunks. Fetching...`);
    const urlList = [...extraUrls];
    const concurrency = 8;
    for (let i = 0; i < urlList.length; i += concurrency) {
      const batch = urlList.slice(i, i + concurrency);
      await Promise.all(
        batch.map(async (assetUrl) => {
          try {
            const resp = await context.request.get(assetUrl, { timeout: 10000 });
            if (resp.ok()) {
              const buf = await resp.body();
              const ct = resp.headers()["content-type"] || "";
              await saveBuffer(assetUrl, buf, ct);
            }
          } catch {
            // Ignore unreachable optional assets
          }
        })
      );
    }
  }

  await browser.close();

  // Rewrite external origins in captured CSS & main HTML so everything resolves locally
  for (const { filePath } of cssFilesToProcess) {
    try {
      const cssText = fs.readFileSync(filePath, "utf-8");
      const rewritten = rewriteCss(cssText, targetOrigin, externalUrlMap);
      if (rewritten !== cssText) {
        fs.writeFileSync(filePath, rewritten, "utf-8");
      }
    } catch {}
  }

  if (mainHtmlFile && fs.existsSync(mainHtmlFile)) {
    const rawHtml = fs.readFileSync(mainHtmlFile, "utf-8");
    const cleanHtml = rewriteHtml(rawHtml, targetOrigin, externalUrlMap);
    fs.writeFileSync(mainHtmlFile, cleanHtml, "utf-8");
  }

  // Write mirror manifest
  const entryPath = normalizeRouteKey(parsedTarget.pathname, parsedTarget.search);
  const manifest = {
    capturedAt: new Date().toISOString(),
    targetUrl,
    targetOrigin,
    entryPath,
    totalAssets: capturedUrls.size,
    routes,
  };
  fs.writeFileSync(
    path.join(outDir, "__mirror_manifest.json"),
    JSON.stringify(manifest, null, 2),
    "utf-8"
  );

  log(`✅ Capture complete! Saved ${capturedUrls.size} assets to ${outDir}`);
  return { outDir, totalAssets: capturedUrls.size, manifest };
}
