import crypto from "node:crypto";
import path from "node:path";

export const IGNORED_TRACKING_HOSTS = [
  "googletagmanager.com",
  "google-analytics.com",
  "analytics.google.com",
  "doubleclick.net",
  "connect.facebook.net",
  "segment.io",
  "segment.com",
  "mixpanel.com",
  "posthog.com",
  "hotjar.com",
  "clarity.ms",
  "sentry.io",
  "intercom.io",
  "crisp.chat",
  "plausible.io",
  "va.vercel-scripts.com",
  "vitals.vercel-insights.com",
];

export function isTrackingUrl(urlStr) {
  try {
    const { hostname } = new URL(urlStr);
    return IGNORED_TRACKING_HOSTS.some(
      (h) => hostname === h || hostname.endsWith("." + h)
    );
  } catch {
    return false;
  }
}

export function normalizeRouteKey(pathname, search = "") {
  const cleanPath = pathname || "/";
  return search ? `${cleanPath}${search}` : cleanPath;
}

/**
 * Convert a URL into a deterministic, filesystem-safe relative path inside outDir.
 * Same-origin assets keep their readable directory structure (e.g. _next/static/...).
 * Cross-origin assets go under __ext/<host>/...
 * Query strings get a short hash suffix so different variants (e.g. /_next/image?w=640 vs w=1080)
 * don't overwrite each other.
 */
export function urlToLocalRelPath(urlStr, targetOrigin, contentType = "") {
  const u = new URL(urlStr);
  const isSameOrigin = u.origin === targetOrigin;

  let segments = u.pathname
    .split("/")
    .filter(Boolean)
    .map((s) => decodeURIComponent(s).replace(/[^a-zA-Z0-9._-]/g, "_"));

  if (segments.length === 0) {
    segments = ["index.html"];
  } else if (u.pathname.endsWith("/")) {
    segments.push("index.html");
  }

  let filename = segments.pop();
  const hasExt = path.extname(filename).length > 0 && path.extname(filename).length <= 8;

  if (!hasExt) {
    const ext = guessExtension(contentType);
    if (ext) filename += ext;
  }

  if (u.search) {
    const hash = crypto
      .createHash("sha1")
      .update(u.search)
      .digest("hex")
      .slice(0, 8);
    const ext = path.extname(filename);
    const base = ext ? filename.slice(0, -ext.length) : filename;
    filename = `${base}__q_${hash}${ext}`;
  }

  segments.push(filename);

  if (isSameOrigin) {
    return path.join(...segments);
  }
  const safeHost = u.host.replace(/[^a-zA-Z0-9._-]/g, "_");
  return path.join("__ext", safeHost, ...segments);
}

export function guessExtension(contentType = "") {
  const ct = contentType.toLowerCase().split(";")[0].trim();
  const map = {
    "text/html": ".html",
    "text/css": ".css",
    "application/javascript": ".js",
    "text/javascript": ".js",
    "application/json": ".json",
    "image/svg+xml": ".svg",
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/webp": ".webp",
    "image/avif": ".avif",
    "image/gif": ".gif",
    "image/x-icon": ".ico",
    "font/woff2": ".woff2",
    "font/woff": ".woff",
    "font/ttf": ".ttf",
    "video/mp4": ".mp4",
    "video/webm": ".webm",
  };
  return map[ct] || "";
}

export function guessMimeFromPath(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const map = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".avif": "image/avif",
    ".gif": "image/gif",
    ".ico": "image/x-icon",
    ".cur": "image/x-icon",
    ".woff2": "font/woff2",
    ".woff": "font/woff",
    ".ttf": "font/ttf",
    ".otf": "font/otf",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".wasm": "application/wasm",
  };
  return map[ext] || "application/octet-stream";
}

/**
 * Rewrite captured HTML so it hydrates cleanly on localhost:
 * - Remove SRI `integrity="..."` attributes (which break if anything is rewritten)
 * - Remove CSP `<meta http-equiv="Content-Security-Policy" ...>` tags
 * - Rewrite captured cross-origin URLs to `/__ext/...`
 * - Rewrite absolute same-origin URLs (`https://example.com/...`) to root-relative (`/...`)
 */
export function rewriteHtml(html, targetOrigin, externalUrlMap) {
  let out = html;

  // Strip CSP meta tags
  out = out.replace(
    /<meta[^>]+http-equiv=["']Content-Security-Policy["'][^>]*>/gi,
    ""
  );

  // Strip integrity attributes
  out = out.replace(/\sintegrity=["'][^"']*["']/gi, "");

  // Rewrite captured external URLs (longest first to avoid partial collisions)
  const extEntries = [...externalUrlMap.entries()].sort(
    (a, b) => b[0].length - a[0].length
  );
  for (const [extUrl, localUrlPath] of extEntries) {
    if (out.includes(extUrl)) {
      out = out.split(extUrl).join(localUrlPath);
    }
    const escaped = extUrl.replace(/&/g, "&amp;");
    if (escaped !== extUrl && out.includes(escaped)) {
      out = out.split(escaped).join(localUrlPath);
    }
  }

  // Rewrite same-origin absolute URLs in src/href/srcset attributes to root-relative
  const escapedOrigin = targetOrigin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  out = out.replace(
    new RegExp(`(href|src|poster)=["']${escapedOrigin}(/[^"']*)["']`, "gi"),
    '$1="$2"'
  );

  return out;
}

/**
 * Rewrite external URLs inside CSS files (e.g. Google Fonts woff2, external cursor/bg images)
 */
export function rewriteCss(css, targetOrigin, externalUrlMap) {
  let out = css;
  const extEntries = [...externalUrlMap.entries()].sort(
    (a, b) => b[0].length - a[0].length
  );
  for (const [extUrl, localUrlPath] of extEntries) {
    if (out.includes(extUrl)) {
      out = out.split(extUrl).join(localUrlPath);
    }
  }
  const escapedOrigin = targetOrigin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  out = out.replace(
    new RegExp(`url\\((["']?)${escapedOrigin}(/[^)"']+)\\1\\)`, "gi"),
    'url($1$2$1)'
  );
  return out;
}

/**
 * Extract url(...) references from CSS (covers :hover backgrounds, custom cursor: url(...), @font-face)
 */
export function extractCssUrls(cssText, cssBaseUrl) {
  const urls = new Set();
  const regex = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;
  let match;
  while ((match = regex.exec(cssText)) !== null) {
    const raw = match[2].trim();
    if (!raw || raw.startsWith("data:") || raw.startsWith("#") || raw.startsWith("blob:")) {
      continue;
    }
    try {
      urls.add(new URL(raw, cssBaseUrl).href);
    } catch {
      // ignore invalid URLs
    }
  }
  return [...urls];
}

/**
 * Extract same-origin static asset paths AND dynamic JS/WASM chunks embedded in JS bundles
 * (e.g. Next.js /_next/static/... SVGs, cursors, images, audio, lottie JSON,
 *  and Turbopack relative chunk strings like "static/immutable/chunks/abc.js" or ".wasm")
 */
export function extractJsAssetUrls(jsText, targetOrigin) {
  const urls = new Set();

  // 1. Root-relative static assets (including .js and .wasm)
  const rootAssetRegex =
    /["'`](\/(?:_next\/static|assets|static|images|img|icons|cursors|media|fonts)\/[^"'`\s\\<>]+\.(?:svg|png|jpg|jpeg|webp|avif|gif|cur|ico|woff2?|ttf|otf|mp4|webm|json|lottie|wasm|js|mjs))["'`]/gi;
  let match;
  while ((match = rootAssetRegex.exec(jsText)) !== null) {
    try {
      urls.add(new URL(match[1], targetOrigin).href);
    } catch {
      // ignore
    }
  }

  // 2. Turbopack / Next.js relative chunk paths ("static/immutable/chunks/..." or "static/chunks/...")
  const nextChunkRegex =
    /["'`](static\/(?:immutable\/)?(?:chunks|media|css)\/[^"'`\s\\<>]+\.(?:js|mjs|css|wasm|svg|png|webp|woff2?))["'`]/gi;
  while ((match = nextChunkRegex.exec(jsText)) !== null) {
    try {
      urls.add(new URL("/_next/" + match[1], targetOrigin).href);
    } catch {
      // ignore
    }
  }

  return [...urls];
}
