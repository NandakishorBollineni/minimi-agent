import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { loadConfig, assertRunnable } from "./config.js";
import { Journal } from "./memory/journal.js";
import { OpenAICompatibleModel, ScriptedModel, type Model } from "./model/adapter.js";
import { BraveSearch, FixtureSearch, TavilySearch, makeSearchTool, type SearchProvider } from "./tools/web_search.js";
import { handleMessage } from "./agent/loop.js";

const cfg = loadConfig();
const problems = assertRunnable(cfg);
if (problems.length) {
  console.error("Cannot start:\n  - " + problems.join("\n  - "));
  process.exit(1);
}

const model: Model =
  cfg.modelProvider === "scripted"
    ? new ScriptedModel()
    : new OpenAICompatibleModel(cfg.openaiKey, cfg.openaiBaseUrl, cfg.model);

const provider: SearchProvider =
  cfg.searchProvider === "fixture" ? new FixtureSearch() : cfg.searchProvider === "brave" ? new BraveSearch(cfg.braveKey) : new TavilySearch(cfg.tavilyKey);

const journal = new Journal(cfg.journalPath);
const publicDir = path.join(process.cwd(), "public");

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
      if (body.length > 1_000_000) reject(new Error("body too large"));
    });
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");

  if (req.method === "POST" && url.pathname === "/api/chat") {
    let payload: { message?: string; sessionId?: string };
    try {
      payload = JSON.parse(await readBody(req));
    } catch {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "bad json" }));
      return;
    }
    const message = (payload.message ?? "").trim();
    const sessionId = payload.sessionId ?? "default";
    if (!message) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "message required" }));
      return;
    }

    // Server-sent events: the work is streamed, the answer is not.
    // An answer only exists once it has passed the evidence gate, so it is sent whole.
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

    try {
      const search = makeSearchTool(provider, cfg.maxSearches);
      const result = await handleMessage({ journal, model, search, now: () => new Date(), timezone: cfg.timezone }, sessionId, message, (status) =>
        send("status", status),
      );
      send("answer", result);
    } catch (err) {
      send("error", { message: err instanceof Error ? err.message : String(err) });
    }
    res.end();
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/journal") {
    const sessionId = url.searchParams.get("sessionId") ?? undefined;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ turns: journal.recent(50, sessionId) }, null, 2));
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, model: model.name, search: provider.name, timezone: cfg.timezone }));
    return;
  }

  const file = path.join(publicDir, url.pathname === "/" ? "index.html" : url.pathname.slice(1));
  if (!file.startsWith(publicDir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
    return;
  }
  const type = file.endsWith(".html") ? "text/html" : file.endsWith(".js") ? "text/javascript" : file.endsWith(".css") ? "text/css" : "application/octet-stream";
  res.writeHead(200, { "content-type": type });
  fs.createReadStream(file).pipe(res);
});

server.listen(cfg.port, () => {
  console.log(`agent on http://localhost:${cfg.port}  model=${model.name}  search=${provider.name}  tz=${cfg.timezone}`);
});
