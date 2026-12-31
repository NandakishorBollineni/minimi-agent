import type { Evidence, SearchResult, TimeRef, Turn } from "../types.js";
import type { Journal } from "../memory/journal.js";
import type { Model } from "../model/adapter.js";
import type { SearchTool } from "../tools/web_search.js";
import { resolveTimeReference } from "../memory/temporal.js";
import { verifyDraft } from "./verify.js";

export type AnswerPath = "recall" | "recheck" | "fresh" | "refusal";

export type ChatResult = {
  answer: string;
  path: AnswerPath;
  queries: string[];
  evidence: Evidence[];
  dropped: string[];
  ms: number;
};

export type Deps = {
  journal: Journal;
  model: Model;
  search: SearchTool;
  now: () => Date;
  timezone: string;
};

export type StatusEvent = { stage: string; detail?: string };

const RECALL = /\b(what did i (ask|say)|what was my (question|answer)|remind me (what|about)|what did you (tell|say))\b/i;
const RECHECK = /\b(has (any|anything|it|that|the .*)?\s*(changed|shipped|moved|updated)|still (correct|true|accurate|right)|any (pricing |price )?change|since then|since (that|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|price change|gone up|gone down)\b/i;

export function route(text: string): "recall" | "recheck" | "fresh" {
  if (RECALL.test(text)) return "recall";
  if (RECHECK.test(text)) return "recheck";
  return "fresh";
}

const CAP_STOP = new Set(["What", "Has", "The", "Last", "This", "On", "Is", "Are", "Did", "Do", "I", "We", "You", "It", "Any", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]);

export function entitiesFrom(text: string): string[] {
  const caps = [...text.matchAll(/\b([A-Z][A-Za-z0-9][A-Za-z0-9.+-]*)\b/g)]
    .map((m) => m[1])
    .filter((w) => !CAP_STOP.has(w) && w.length > 2);
  return [...new Set(caps)].slice(0, 3);
}

function evidenceLine(r: SearchResult, i: number): string {
  return `- ${r.title} (${r.url}): ${r.snippet.replace(/\s+/g, " ").slice(0, 400)}${r.published ? ` [published ${r.published}]` : ""}${i === 0 ? "" : ""}`;
}

/**
 * What changed, computed in code rather than described by a model.
 *
 * Numbers in the earlier evidence are compared with numbers in the new evidence
 * for the same entity. The result is a hard fact the draft has to carry, so
 * "has any pricing changed since then" cannot be answered with a vague sentence
 * that the gate then waves through.
 */
export function numericDiff(entity: string, before: Evidence[], after: SearchResult[]): string | null {
  // A figure is only compared with a figure that is counted the same way. Pairing
  // numbers by the order they appear gets this wrong the moment a sentence mentions
  // "25 USD for 2 GB": the 25 would be paired with the 2. So figures are keyed by
  // the unit they are counted in (USD, GB, seats), and only same-unit figures are
  // compared. Anything left over is reported as appearing or disappearing, not as
  // a replacement.
  const units = (text: string): Map<string, string[]> => {
    const out = new Map<string, string[]>();
    const re = /(\d[\d,]*(?:\.\d+)?)\s*(usd|dollars?|gb|tb|mb|seats?|users?|licen[cs]es?|per month|a month|per user)/gi;
    for (const m of text.matchAll(re)) {
      const unit = m[2].toLowerCase().replace(/s$/, "").replace(/^dollars?$/, "usd").replace(/^a month$/, "per month");
      const list = out.get(unit) ?? [];
      list.push(m[1].replace(/,/g, ""));
      out.set(unit, list);
    }
    return out;
  };

  const beforeUnits = new Map<string, string[]>();
  for (const e of before) for (const [u, vals] of units(`${e.title} ${e.snippet}`)) beforeUnits.set(u, [...(beforeUnits.get(u) ?? []), ...vals]);

  const afterUnits = new Map<string, string[]>();
  for (const r of after) for (const [u, vals] of units(`${r.title} ${r.snippet}`)) afterUnits.set(u, [...(afterUnits.get(u) ?? []), ...vals]);

  if (!beforeUnits.size && !afterUnits.size) return null;

  const moved: string[] = [];
  const unchanged: string[] = [];
  for (const [unit, oldVals] of beforeUnits) {
    const newVals = afterUnits.get(unit);
    if (!newVals || !newVals.length) continue;
    if (oldVals[0] !== newVals[0]) moved.push(`${unit} was ${oldVals[0]}, now ${newVals[0]}`);
    else unchanged.push(`${unit} unchanged at ${oldVals[0]}`);
  }

  const oldSet = new Set([...beforeUnits.values()].flat());
  const newSet = new Set([...afterUnits.values()].flat());
  const appeared = [...newSet].filter((n) => !oldSet.has(n));
  const vanished = [...oldSet].filter((n) => !newSet.has(n));

  if (!moved.length && !appeared.length && !vanished.length) {
    return `${entity}: no change in the figures since the earlier answer${unchanged.length ? ` (${unchanged.join(", ")})` : ""}.`;
  }
  const pretty = (u: string) => (/^(usd|gb|tb|mb)$/.test(u) ? u.toUpperCase() : u);
  const parts: string[] = [];
  if (moved.length) parts.push(moved.map((m) => m.replace(/^([a-z ]+) /, (full) => `${pretty(full.trim())} `)).join("; "));
  if (vanished.length && !moved.length) parts.push(`${vanished.join(", ")} no longer appears in the sources`);
  if (appeared.length && !moved.length) parts.push(`${appeared.join(", ")} is new in the sources`);
  return `${entity}: ${parts.join("; ")}.`;
}

const SYSTEM = `You are a chat agent whose only tool is web search.
Answer only from the EVIDENCE block. Never add a fact that is not in it.
If the evidence does not answer the question, say so plainly.
Two sentences to four. Cite the source url in brackets after each claim.
If an EARLIER ANSWER is given, say what changed since it, and what did not, with the dates.`;

export async function handleMessage(
  deps: Deps,
  sessionId: string,
  text: string,
  onStatus: (e: StatusEvent) => void = () => {},
): Promise<ChatResult> {
  const started = Date.now();
  const now = deps.now();
  const currentTurn = deps.journal.append({ sessionId, role: "user", text });

  const decision = route(text);
  const timeRef = resolveTimeReference(text, now, deps.timezone);

  if (decision === "recall") {
    onStatus({ stage: "memory", detail: timeRef?.label ?? "recent turns" });
    const turns = recallTurns(deps.journal, timeRef, sessionId, now);
    const answer = composeRecall(turns, timeRef, deps.timezone);
    deps.journal.append({ sessionId, role: "assistant", text: answer, path: "recall", evidence: [] });
    return { answer, path: "recall", queries: [], evidence: [], dropped: [], ms: Date.now() - started };
  }

  const priorTurns = findPriorTurns(deps.journal, text, timeRef, sessionId, now, currentTurn.id);
  const priorUser = [...priorTurns].reverse().find((t) => t.role === "user");
  const priorAnswer = [...priorTurns].reverse().find((t) => t.role === "assistant");
  const priorEvidence = priorTurns.flatMap((t) => t.evidence ?? []);

  const entities = priorUser ? entitiesFrom(priorUser.text) : entitiesFrom(text);
  const queries =
    decision === "recheck" && (priorUser || priorEvidence.length)
      ? buildRecheckQueries(entities, priorUser?.text ?? text)
      : [];

  let allQueries: string[] = [];
  let evidence: SearchResult[] = [];

  if (decision === "recheck" && queries.length) {
    onStatus({ stage: "search", detail: `${queries.length} queries` });
    const batches = await Promise.all(queries.map((q) => deps.search.search(q)));
    allQueries = queries;
    evidence = batches.flat();
  }

  if (!evidence.length) {
    const planned = decision === "recheck" && priorUser ? buildRecheckQueries(entities, priorUser.text) : [];
    const plan = planned.length ? { queries: planned, entities } : await planQueries(deps.model, text);
    allQueries = plan.queries.slice(0, deps.search ? 3 : 1);
    onStatus({ stage: "search", detail: `${allQueries.length} queries` });
    const batches = await Promise.all(allQueries.map((q) => deps.search.search(q)));
    evidence = batches.flat();
  }

  if (!evidence.length) {
    const answer =
      `I could not verify an answer from a fetched source. I searched: ${allQueries.join("; ") || "nothing, because the question named nothing I could search"}. ` +
      `Rather than answer from memory, I would rather tell you that and let you point me at a source.`;
    deps.journal.append({ sessionId, role: "assistant", text: answer, path: "refusal", queries: allQueries, evidence: [] });
    return { answer, path: "refusal", queries: allQueries, evidence: [], dropped: [], ms: Date.now() - started };
  }

  onStatus({ stage: "reading", detail: `${evidence.length} results` });

  const earlier = priorAnswer
    ? `EARLIER ANSWER (${priorAnswer.ts.slice(0, 10)}): ${priorAnswer.text}\nEARLIER EVIDENCE: ${
        priorEvidence.length ? priorEvidence.map((e) => `${e.title} (${e.url})${e.published ? ` [${e.published}]` : ""}`).join("; ") : "none stored"
      }`
    : "EARLIER ANSWER: none";

  const diffLines = (decision === "recheck" ? entities : [])
    .map((e) => numericDiff(e, priorEvidence, evidence))
    .filter((x): x is string => Boolean(x));

  const prompt = [
    `QUESTION: ${text}`,
    earlier,
    diffLines.length ? `WHAT CHANGED (computed from the evidence, not from memory):\n${diffLines.map((d) => `- ${d}`).join("\n")}` : "",
    `EVIDENCE:`,
    ...evidence.slice(0, 8).map(evidenceLine),
  ].join("\n");

  onStatus({ stage: "drafting" });
  const draft = await deps.model.complete({ system: SYSTEM, messages: [{ role: "user", content: prompt }] });

  onStatus({ stage: "checking" });
  const verdict = verifyDraft(draft, evidence);
  const keptText = verdict.kept.join(" ").trim();

  if (!keptText) {
    const answer =
      `I found sources but none of them support an answer to that, so I am not going to state one. ` +
      `I searched: ${allQueries.join("; ")}. If you tell me which source counts for you, I will work from it.`;
    deps.journal.append({ sessionId, role: "assistant", text: answer, path: "refusal", queries: allQueries, evidence: evidence.map(toEvidence) });
    return { answer, path: "refusal", queries: allQueries, evidence: evidence.map(toEvidence), dropped: verdict.dropped, ms: Date.now() - started };
  }

  // If the day the user named has nothing in it, say that rather than quoting a
  // different day back as if it were the one they meant.
  const refHasTurns = timeRef ? deps.journal.between(timeRef.start, timeRef.end, sessionId).length > 0 : false;
  let prefix = "";
  if (decision === "recheck" && priorUser) {
    const when = labelFor(priorUser.ts, deps.timezone);
    prefix = refHasTurns || !timeRef
      ? `On ${when} you asked: "${priorUser.text}". `
      : `I have nothing from ${timeRef.label}. The last time you asked about this was ${when}: "${priorUser.text}". `;
  }

  const changed = diffLines.length && !/no change/i.test(diffLines.join(" "))
    ? `What changed: ${diffLines.filter((d) => !/no change/i.test(d)).join(" ")} `
    : "";
  const answer = prefix + keptText + (changed ? " " + changed.trim() : "");
  const path: AnswerPath = decision === "recheck" ? "recheck" : "fresh";
  deps.journal.append({
    sessionId,
    role: "assistant",
    text: answer,
    path,
    queries: allQueries,
    evidence: evidence.map(toEvidence),
    entities,
  });
  return { answer, path, queries: allQueries, evidence: evidence.map(toEvidence), dropped: verdict.dropped, ms: Date.now() - started };
}

function toEvidence(r: SearchResult): Evidence {
  return { ...r, fetchedAt: new Date().toISOString() };
}

function labelFor(iso: string, timezone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: timezone, day: "numeric", month: "long" }).format(new Date(iso));
}

function recallTurns(journal: Journal, ref: TimeRef | null, sessionId: string, now: Date): Turn[] {
  if (ref) {
    const inRange = journal.between(ref.start, ref.end, sessionId);
    if (inRange.length) return inRange;
    return journal.between(ref.start, ref.end);
  }
  return journal.recent(6, sessionId).filter((t) => Date.parse(t.ts) <= now.getTime());
}

function composeRecall(turns: Turn[], ref: TimeRef | null, timezone: string): string {
  const when = ref?.label ?? "recently";
  const user = turns.filter((t) => t.role === "user");
  const assistant = turns.filter((t) => t.role === "assistant");
  if (!user.length) {
    return `I have no record of anything you asked me ${ref ? `on ${when}` : "in this conversation"}. I only know what is in this journal, so I will not invent a question to fill the gap.`;
  }
  const q = user.map((t) => `"${t.text}"`).join(", then ");
  const a = assistant.length ? ` I answered: "${assistant[assistant.length - 1].text}"` : "";
  const asked = ref ? `On ${when} you asked` : `You asked ${when}`;
  const stale = assistant.length ? ` That answer is from ${labelFor(assistant[assistant.length - 1].ts, timezone)}; ask me whether it still holds and I will re-check the sources.` : "";
  return `${asked} ${q}.${a}${stale}`;
}

function findPriorTurns(journal: Journal, text: string, ref: TimeRef | null, sessionId: string, now: Date, excludeId: string): Turn[] {
  if (ref) {
    const inRange = journal.between(ref.start, ref.end, sessionId);
    if (inRange.length) return inRange;
  }

  const tokens = text.toLowerCase().match(/[a-z][a-z0-9.+-]{3,}/g) ?? [];
  const candidates = journal
    .matching(tokens, 10)
    // the question being asked right now is not a memory of an earlier one
    .filter((t) => t.id !== excludeId)
    // A recall question is not the thing that was asked. Without this filter,
    // "what did I ask you on 3 November" becomes the most recent turn that
    // mentions the topic, and the next re-check quotes itself.
    .filter((t) => !RECALL.test(t.text));

  const asked = candidates.filter((t) => t.role === "user");
  const anchor = asked[0] ?? candidates[0];
  if (!anchor) return journal.recent(4, sessionId).filter((t) => Date.parse(t.ts) <= now.getTime());

  // The original question plus the answer that followed it, so the draft knows
  // what was claimed last time and can say what changed.
  const all = journal.all();
  const idx = all.findIndex((t) => t.id === anchor.id);
  const after = idx >= 0 ? all.slice(idx + 1).find((t) => t.role === "assistant") : undefined;
  return after ? [anchor, after] : [anchor];
}

function buildRecheckQueries(entities: string[], fallbackText: string): string[] {
  if (entities.length) return entities.slice(0, 3).map((e) => `${e} pricing change`);
  const words = fallbackText.toLowerCase().match(/[a-z][a-z0-9.+-]{4,}/g) ?? [];
  const stop = new Set(["what", "which", "about", "there", "their", "would", "could", "should", "asked", "changed", "since", "still", "correct", "please", "cheapest"]);
  const topic = words.filter((w) => !stop.has(w)).slice(0, 3).join(" ");
  return topic ? [`${topic} pricing`] : [];
}

async function planQueries(model: Model, text: string): Promise<{ queries: string[]; entities: string[] }> {
  try {
    const raw = await model.complete({
      system: "Return JSON only: {\"queries\": string[], \"entities\": string[]}. At most 3 queries. No commentary.",
      messages: [{ role: "user", content: `QUESTION: ${text}` }],
      json: true,
    });
    const parsed = JSON.parse(raw) as { queries?: string[]; entities?: string[] };
    const queries = (parsed.queries ?? []).filter((q) => typeof q === "string" && q.trim()).slice(0, 3);
    if (queries.length) return { queries, entities: parsed.entities ?? [] };
  } catch {
    // a model that cannot produce JSON does not stop the turn
  }
  const fallback = text.replace(/[?.!]/g, "").split(/\s+/).slice(0, 10).join(" ");
  return { queries: [fallback], entities: entitiesFrom(text) };
}
