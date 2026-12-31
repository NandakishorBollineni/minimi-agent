/**
 * Offline eval harness.
 *
 * `npm run eval` runs a JSONL dataset through the real loop: real routing, real
 * journal, real evidence gate. Only the model and the search provider are
 * doubles, so a reviewer can see how the agent behaves before spending a cent on
 * keys, and can point it at their own dataset with `npm run eval -- my-cases.jsonl`.
 *
 * One line per case:
 *   {"id":"recall-3-nov","question":"What did I ask you on 3 November?",
 *    "now":"2026-12-31T10:00:00+05:30","seed":"eval/seed-november.jsonl",
 *    "expect":{"path":"recall","mustContain":["Postgres hosting"],"maxSearches":0}}
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Journal } from "../memory/journal.js";
import { FixtureSearch, makeSearchTool } from "../tools/web_search.js";
import { ScriptedModel } from "../model/adapter.js";
import { handleMessage, type AnswerPath } from "../agent/loop.js";
import type { Turn } from "../types.js";

type Expect = {
  path?: AnswerPath;
  mustContain?: string[];
  mustNotContain?: string[];
  minEvidence?: number;
  maxSearches?: number;
  maxMs?: number;
};

type Case = {
  id: string;
  question: string;
  now?: string;
  seed?: string;
  expect: Expect;
};

const DATASET = process.argv[2] ?? "eval/cases.jsonl";
const TIMEZONE = process.env.TIMEZONE ?? "Asia/Kolkata";

function loadSeed(file: string | undefined, dir: string): Omit<Turn, "id">[] {
  if (!file) return [];
  const candidates = path.isAbsolute(file) ? [file] : [path.join(dir, file), path.resolve(file), path.resolve("eval", file)];
  const full = candidates.find((c) => fs.existsSync(c));
  if (!full) throw new Error(`seed file not found: ${file} (looked in ${candidates.join(", ")})`);
  return fs
    .readFileSync(full, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Omit<Turn, "id">);
}

function check(actual: { answer: string; path: string; evidence: unknown[]; queries: string[]; ms: number }, expect: Expect): string[] {
  const problems: string[] = [];
  if (expect.path && actual.path !== expect.path) problems.push(`path ${actual.path} (expected ${expect.path})`);
  for (const want of expect.mustContain ?? []) {
    if (!actual.answer.toLowerCase().includes(want.toLowerCase())) problems.push(`missing "${want}"`);
  }
  for (const bad of expect.mustNotContain ?? []) {
    if (actual.answer.toLowerCase().includes(bad.toLowerCase())) problems.push(`contains "${bad}"`);
  }
  if (expect.minEvidence !== undefined && actual.evidence.length < expect.minEvidence) {
    problems.push(`${actual.evidence.length} sources (expected at least ${expect.minEvidence})`);
  }
  if (expect.maxSearches !== undefined && actual.queries.length > expect.maxSearches) {
    problems.push(`${actual.queries.length} searches (max ${expect.maxSearches})`);
  }
  if (expect.maxMs !== undefined && actual.ms > expect.maxMs) problems.push(`${actual.ms}ms (max ${expect.maxMs})`);
  return problems;
}

async function main() {
  const datasetPath = path.resolve(DATASET);
  const dir = path.dirname(datasetPath);
  const cases = fs
    .readFileSync(datasetPath, "utf8")
    .split("\n")
    .filter((l) => l.trim() && !l.trim().startsWith("//"))
    .map((l) => JSON.parse(l) as Case);

  let failed = 0;
  const rows: string[] = [];

  for (const c of cases) {
    try {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "minimi-eval-"));
      const journal = new Journal(path.join(tmp, "journal.jsonl"));
      for (const turn of loadSeed(c.seed, dir)) journal.append(turn);

      const now = c.now ? new Date(c.now) : new Date();
      const search = makeSearchTool(new FixtureSearch(), 4, now);
      const deps = { journal, search, model: new ScriptedModel(), now: () => now, timezone: TIMEZONE };

      const result = await handleMessage(deps, c.id, c.question);
      const problems = check({ ...result, evidence: result.evidence }, c.expect);
      if (c.expect.maxSearches !== undefined && search.used > c.expect.maxSearches) {
        problems.push(`${search.used} search calls spent (max ${c.expect.maxSearches})`);
      }

      const ok = problems.length === 0;
      if (!ok) failed += 1;
      rows.push(
        `${ok ? "PASS" : "FAIL"}  ${c.id.padEnd(22)} ${result.path.padEnd(8)} ${String(result.evidence.length).padStart(2)} src  ${String(result.ms).padStart(4)}ms  ${
          ok ? "" : "· " + problems.join("; ")
        }`,
      );
      if (!ok) rows.push(`      answer: ${result.answer.slice(0, 220)}`);
    } catch (err) {
      failed += 1;
      rows.push(`FAIL  ${c.id.padEnd(22)} threw    ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  console.log(`\nminimi agent · eval · ${cases.length} cases · ${DATASET}\n`);
  for (const row of rows) console.log(row);
  const passed = cases.length - failed;
  console.log(`\n${passed}/${cases.length} passed${failed ? `, ${failed} failed` : ""}\n`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(2);
});
