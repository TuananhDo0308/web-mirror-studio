#!/usr/bin/env node
import { captureSite } from "./capture.js";
import { startMirrorServer } from "./server.js";
import { startStudioServer } from "./studio.js";

function printHelp() {
  console.log(`
web-mirror-tool — Capture & replay modern websites offline (full JS, animations, hover, cursor)

Usage:
  node src/cli.js studio [--port <port>] [--open]
      Launch Web Mirror Studio UI (default: http://127.0.0.1:4100).

  node src/cli.js run <url> [--out <dir>] [--port <port>]
      Capture a URL and immediately start the local offline server.

  node src/cli.js capture <url> [--out <dir>]
      Capture a URL to a local folder (default: ./sites/<domain>).

  node src/cli.js serve <dir> [--port <port>]
      Serve an already-captured mirror folder on localhost.

Examples:
  node src/cli.js studio --open
  node src/cli.js run https://www.restless.ai
  node src/cli.js serve ./sites/www.restless.ai --port 4173
`);
}

function parseArgs(argv) {
  const args = argv.slice(2);
  const command = args[0];
  const positional = [];
  const flags = {};

  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = args[i + 1];
      if (next && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(arg);
    }
  }
  return { command, positional, flags };
}

async function main() {
  const { command, positional, flags } = parseArgs(process.argv);

  if (!command || command === "studio") {
    const studioPort = flags.port ? Number(flags.port) : 4100;
    await startStudioServer({ port: studioPort, openBrowser: Boolean(flags.open) });
    return;
  }

  if (command === "-h" || command === "--help" || command === "help") {
    printHelp();
    process.exit(0);
  }

  const port = flags.port ? Number(flags.port) : 4173;

  if (command === "capture") {
    const url = positional[0];
    if (!url) {
      console.error("❌ Please provide a URL. Example: node src/cli.js capture https://www.restless.ai");
      process.exit(1);
    }
    const { outDir } = await captureSite(url, { outDir: flags.out });
    console.log(`👉 To run offline:\n   node src/cli.js serve "${outDir}" --port ${port}\n`);
    return;
  }

  if (command === "serve") {
    const dir = positional[0];
    if (!dir) {
      console.error("❌ Please provide a mirror folder. Example: node src/cli.js serve ./sites/www.restless.ai");
      process.exit(1);
    }
    await startMirrorServer(dir, { port });
    return;
  }

  if (command === "run") {
    const url = positional[0];
    if (!url) {
      console.error("❌ Please provide a URL. Example: node src/cli.js run https://www.restless.ai");
      process.exit(1);
    }
    const { outDir } = await captureSite(url, { outDir: flags.out });
    await startMirrorServer(outDir, { port });
    return;
  }

  console.error(`❌ Unknown command: ${command}`);
  printHelp();
  process.exit(1);
}

main().catch((err) => {
  console.error("❌ Error:", err);
  process.exit(1);
});
