import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Journal } from "../src/memory/journal.js";
import { FixtureSearch, makeSearchTool } from "../src/tools/web_search.js";
import { ScriptedModel } from "../src/model/adapter.js";
import { handleMessage, route } from "../src/agent/loop.js";
import { verifyDraft } from "../src/agent/verify.js";

const TZ = "Asia/Kolkata";
const NOW = new Date("2026-12-31T10:00:00+05:30");

function freshDeps() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "minimi-"));
  const journal = new Journal(path.join(dir, "journal.jsonl"));
  const search = makeSearchTool(new FixtureSearch(), 4, NOW);
  return { journal, search, deps: { journal, search, model: new ScriptedModel(), now: () => NOW, timezone: TZ } };
}

/** A conversation from 3 November, with the evidence that backed the answer. */
function seedNovember(deps: ReturnType<typeof freshDeps>) {
  deps.journal.append({
    sessionId: "s1",
    role: "user",
    text: "What's the cheapest Postgres hosting for a side project?",
    ts: "2026-11-03T06:30:00.000Z", // 12:00 in IST
  });
  deps.journal.append({
    sessionId: "s1",
    role: "assistant",
    text: "Managed Postgres starts at 25 USD per month for 2 GB (https://example.com/hostcompare/postgres).",
    ts: "2026-11-03T06:30:20.000Z",
    path: "fresh",
    evidence: [
      {
        title: "HostCompare - managed Postgres pricing",
        url: "https://example.com/hostcompare/postgres",
        snippet: "Managed Postgres starts at 25 USD per month for 2 GB.",
        published: "2026-11-01",
        fetchedAt: "2026-11-03T06:30:20.000Z",
      },
    ],
  });
}

test("routing picks the path from the shape of the question", () => {
  assert.equal(route("What did I ask you on 3 November?"), "recall");
  assert.equal(route("Has any pricing changed since then?"), "recheck");
  assert.equal(route("Which CRM is best for a 20 person team?"), "fresh");
});

test("recall answers from the journal, quotes the original, and searches nothing", async () => {
  const d = freshDeps();
  seedNovember(d);
  const res = await handleMessage(d.deps, "s1", "What did I ask you on 3 November?");
  assert.equal(res.path, "recall");
  assert.equal(res.queries.length, 0);
  assert.equal(d.search.used, 0, "recall must not spend a search");
  assert.match(res.answer, /Postgres hosting for a side project/);
  assert.match(res.answer, /3 November/);
});

test("recall on a day with nothing in it says so instead of inventing a question", async () => {
  const d = freshDeps();
  seedNovember(d);
  const res = await handleMessage(d.deps, "s1", "What did I ask you on 12 December?");
  assert.equal(res.path, "recall");
  assert.match(res.answer, /no record/i);
});

test("re-check finds the earlier turn, searches it, and reports what changed", async () => {
  const d = freshDeps();
  seedNovember(d);
  // the same conversation, but this time it really did happen last Tuesday
  d.journal.append({
    sessionId: "s1",
    role: "user",
    text: "What's the cheapest Postgres hosting for a side project?",
    ts: "2026-12-29T06:30:00.000Z",
  });
  const res = await handleMessage(d.deps, "s1", "Last Tuesday I asked you about Postgres hosting. Has any pricing changed since then?");
  assert.equal(res.path, "recheck");
  assert.ok(res.queries.some((q) => /postgres/i.test(q)), `queries were ${JSON.stringify(res.queries)}`);
  assert.ok(res.evidence.length > 0);
  assert.match(res.answer, /35/);
  assert.match(res.answer, /example\.com/);
  assert.match(res.answer, /On 29 December you asked/);
});

test("a re-check after a recall question still points at the original day, not at the recall itself", async () => {
  const d = freshDeps();
  seedNovember(d);
  await handleMessage(d.deps, "s1", "What did I ask you on 3 November?");
  const res = await handleMessage(d.deps, "s1", "Last Tuesday I asked you about Postgres hosting. Has any pricing changed since then?");
  assert.equal(res.path, "recheck");
  assert.match(res.answer, /nothing from last Tuesday/i);
  assert.match(res.answer, /3 November/);
  assert.ok(!/On 31 December you asked/.test(res.answer), "must not quote today's turn back as the original");
  assert.ok(!/Last Tuesday I asked you/.test(res.answer.split("HostCompare")[0]), "must not quote the current question back as the original");
});

test("the change is computed from the evidence, not described by the model", async () => {
  const d = freshDeps();
  seedNovember(d);
  d.journal.append({ sessionId: "s1", role: "user", text: "What's the cheapest Postgres hosting for a side project?", ts: "2026-12-29T06:30:00.000Z" });
  d.journal.append({
    sessionId: "s1",
    role: "assistant",
    text: "Managed Postgres starts at 25 USD per month for 2 GB (https://example.com/hostcompare/postgres).",
    ts: "2026-12-29T06:30:20.000Z",
    path: "fresh",
    evidence: [{ title: "HostCompare - managed Postgres pricing", url: "https://example.com/hostcompare/postgres", snippet: "Managed Postgres starts at 25 USD per month for 2 GB.", published: "2026-11-01", fetchedAt: "2026-12-29T06:30:20.000Z" }],
  });
  const res = await handleMessage(d.deps, "s1", "Last Tuesday I asked you about Postgres hosting. Has any pricing changed since then?");
  assert.match(res.answer, /What changed:/);
  assert.match(res.answer, /usd was 25, now 35/);
});

test("a question the corpus cannot answer ends in an honest refusal, not a guess", async () => {
  const d = freshDeps();
  seedNovember(d);
  const res = await handleMessage(d.deps, "s1", "What does the WidgetX Pro licence cost right now?");
  assert.equal(res.path, "refusal");
  assert.equal(res.evidence.length, 0);
  assert.match(res.answer, /could not verify/i);
  assert.ok(!/\d+\s*(usd|dollars)/i.test(res.answer), "a refusal must not contain a price");
});

test("the evidence gate drops a sentence whose number is not in any source", () => {
  const evidence = [
    { title: "Pricing", url: "https://example.com/p", snippet: "The plan costs 35 USD per month from December 2026.", published: "2026-12-20" },
  ];
  const draft = "The plan costs 35 USD per month (https://example.com/p). The plan also includes 500 GB of storage (https://example.com/p).";
  const verdict = verifyDraft(draft, evidence);
  assert.equal(verdict.kept.length, 1);
  assert.match(verdict.kept[0], /35 USD/);
  assert.equal(verdict.dropped.length, 1);
  assert.match(verdict.dropped[0], /500 GB/);
});

test("every turn is written to the journal with the evidence behind it", async () => {
  const d = freshDeps();
  seedNovember(d);
  const before = d.journal.all().length;
  await handleMessage(d.deps, "s1", "Last Tuesday I asked you about Postgres hosting. Has any pricing changed since then?");
  const after = d.journal.all();
  assert.equal(after.length, before + 2, "one user turn and one assistant turn are appended");
  const last = after[after.length - 1];
  assert.equal(last.role, "assistant");
  assert.ok((last.evidence ?? []).length > 0, "the answer carries its sources");
});
