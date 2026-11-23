// Tiny static server for public/: node scripts/serve.mjs [port]
// Paths without a file extension get index.html, like the deployed single-page app. There is no
// API here; for the /api/* routes use scripts/mock-api.mjs or wrangler dev.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join, extname, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { PRODUCT_NAME } from "../shared/copy.js";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..", "public");
const types = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png",
  ".map": "application/json", ".txt": "text/plain", ".woff": "font/woff", ".xml": "application/xml",
};
const port = Number(process.argv[2] || 8790);
createServer(async (req, res) => {
  let p;
  try {
    p = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^[\\/]+/, "");
  } catch {
    return res.writeHead(400).end("bad request"); // a malformed URL must not end the server
  }
  const file = join(root, p || "index.html");
  if (!file.startsWith(root + sep) && file !== root) return res.writeHead(403).end();
  const target = extname(file) ? file : join(root, "index.html");
  try {
    const body = await readFile(target);
    res.writeHead(200, { "content-type": (types[extname(target)] || "application/octet-stream") + "; charset=utf-8", "cache-control": "no-store" });
    res.end(body);
  } catch {
    res.writeHead(404).end("not found");
  }
}).listen(port, () => console.log(`${PRODUCT_NAME} on http://localhost:${port}`));
