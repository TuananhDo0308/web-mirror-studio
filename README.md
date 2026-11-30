# Web Mirror Studio

A **Node.js + Playwright** local web studio & CLI to mirror modern websites offline while preserving **full JS hydration, CSS/JS animations, WebGL/WASM effects, hover states, and custom cursors** — built for frontend learning and motion research.

## Why it preserves full animations & interactions

Unlike `wget` or browser "Save Page As" (which break React/Next.js hydration and miss lazy-loaded chunks):

1. **Captures raw SSR HTML** before client JS mutates the DOM, so React/Next.js/Vite hydrates cleanly on `localhost`.
2. **Manifest-backed local server (`__mirror_manifest.json`)** replays exact original paths & query strings (`/_next/static/...`, `/_next/image?url=...&w=...`, `.wasm`, `.woff2`) without corrupting minified bundles.
3. **Auto-scroll + Auto-hover** triggers `IntersectionObserver` scroll animations, lazy chunks, and hover-activated WebGL/cursor assets on hero headings, links, and buttons.
4. **Recursive CSS & JS asset scanning** fetches un-triggered `url(...)` references (`:hover`, `cursor: url(...)`, `@font-face`) and dynamic Turbopack/Next.js JS & WASM chunks.
5. **Blocks noisy trackers** and strips CSP/SRI attributes for clean offline playback.

## Quick Start

### Requirements
- Node.js 18+

### Install

```bash
git clone https://github.com/TuananhDo0308/web-mirror-studio.git
cd web-mirror-studio
npm install
npx playwright install chromium
```

### Run Web UI Studio

```bash
npm run studio
```

- Opens **Web Mirror Studio** at `http://127.0.0.1:4100`.
- Paste any public URL → click **⚡ Capture Site** to watch live logs and auto-open the offline preview.
- Manage captured sites: **Open Offline Preview** (auto-allocates ports `4173`, `4174`, ...), **Stop**, **Re-capture**, **Open Folder**, or **Delete**.
- **macOS shortcut:** Double-click `Web Mirror Studio.command` in Finder.

### CLI Usage

```bash
# Capture a URL and immediately serve it offline
node src/cli.js run https://example.com

# Capture only
node src/cli.js capture https://example.com --out ./sites/example

# Serve an already-captured folder offline
node src/cli.js serve ./sites/example --port 4173
```

## Disclaimer

This tool is intended strictly for **personal learning, UI/motion research, and offline archiving of websites you have permission to inspect**. Please respect website Terms of Service and copyright.

## License

MIT
