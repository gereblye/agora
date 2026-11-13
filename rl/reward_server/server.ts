// Reward service for the RL loop.
//
// A tiny HTTP server (no framework, no deps) that wraps Agora's resolution
// engine so the Python trainer can score a batch of candidate arguments per
// step. Keeping the prover on the Node side means the reward is computed by the
// *exact same code* that proves and diagrams arguments in the app — one source
// of truth for "is this argument valid and how good is its proof graph".
//
//   POST /score
//     { "conclusionFormula": "mortal_socrates",
//       "premiseFormulas": ["all x (Man(x) -> Mortal(x))", "Man(socrates)"] }
//   -> { reward, metrics, breakdown }
//
//   POST /score/batch
//     { "items": [ {conclusionFormula, premiseFormulas}, ... ] }
//   -> { results: [ {reward, metrics, breakdown}, ... ] }
//
//   GET /health -> { ok: true }
//
// Run it with:  npm run rl:reward   (or  npx tsx rl/reward_server/server.ts)

import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { computeMetrics } from "./graph";
import { score, type RewardWeights } from "./scoring";

const here = dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(readFileSync(join(here, "..", "config.json"), "utf8"));
const weights = config.reward as RewardWeights;
const { host, port } = config.server as { host: string; port: number };

type ScoreItem = { conclusionFormula?: unknown; premiseFormulas?: unknown };

function scoreOne(item: ScoreItem) {
  const conclusion = typeof item.conclusionFormula === "string" ? item.conclusionFormula : "";
  const premises = Array.isArray(item.premiseFormulas)
    ? item.premiseFormulas.map((p) => String(p))
    : [];
  const metrics = computeMetrics(premises, conclusion);
  return score(metrics, weights);
}

function readBody(req: import("node:http").IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (c) => {
      data += c;
      if (data.length > 5_000_000) reject(new Error("body too large"));
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

const server = createServer(async (req, res) => {
  const send = (code: number, obj: unknown) => {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(obj));
  };

  try {
    if (req.method === "GET" && req.url === "/health") return send(200, { ok: true });

    if (req.method === "POST" && req.url === "/score") {
      const body = JSON.parse((await readBody(req)) || "{}");
      return send(200, scoreOne(body));
    }

    if (req.method === "POST" && req.url === "/score/batch") {
      const body = JSON.parse((await readBody(req)) || "{}");
      const items: ScoreItem[] = Array.isArray(body.items) ? body.items : [];
      return send(200, { results: items.map(scoreOne) });
    }

    send(404, { error: "not found" });
  } catch (e) {
    send(400, { error: e instanceof Error ? e.message : String(e) });
  }
});

server.listen(port, host, () => {
  console.log(`[reward] resolution reward server on http://${host}:${port}`);
  console.log(`[reward] weights:`, weights);
});
