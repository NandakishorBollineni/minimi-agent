import type { SearchResult } from "../types.js";

const STOP = new Set(
  ("the a an and or but if then than that this these those is are was were be been being of to in on for with by as at from it its it's " +
    "i you he she they we my your our their there here what which who whom whose when where why how not no yes do does did done have has had " +
    "can could would should may might will just also more most much many some any about into over under after before between while because so " +
    "than too very only own same such both each few other again further once during out off up down very s t don now").split(/\s+/),
);

function tokens(s: string): string[] {
  return (s.toLowerCase().match(/[a-z0-9][a-z0-9.+-]*/g) ?? []).filter((w) => w.length > 2 && !STOP.has(w));
}

function numbers(s: string): string[] {
  return (s.match(/\d[\d,.]*/g) ?? []).map((n) => n.replace(/,/g, "").replace(/\.$/, ""));
}

export type Verification = {
  kept: string[];
  dropped: string[];
  /** share of draft sentences that survived, 0..1 */
  support: number;
};

/**
 * The gate between the model and the user.
 *
 * A sentence survives only if the fetched snippets support it: either it shares
 * enough of its content words with one snippet, or every number it states appears
 * in one snippet. Numbers are the strict part on purpose. A price, a version or a
 * date that is not in the retrieved text is exactly the kind of confident wrong
 * answer this agent is built not to give.
 */
export function verifyDraft(draft: string, evidence: SearchResult[]): Verification {
  // A citation that lands on its own ("… (https://example.com).") is part of the
  // sentence before it, not a claim of its own, so it is folded back in first.
  const merged: string[] = [];
  for (const piece of draft.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean)) {
    const isCitationOnly = /^\(?\s*https?:\/\/\S+\s*\)?\.?$/.test(piece);
    if (isCitationOnly && merged.length) merged[merged.length - 1] = `${merged[merged.length - 1].replace(/\.$/, "")} ${piece}`;
    else merged.push(piece);
  }
  const sentences = merged.filter((s) => s.split(/\s+/).length > 3);

  if (!sentences.length) return { kept: [], dropped: [], support: 0 };
  if (!evidence.length) return { kept: [], dropped: sentences, support: 0 };

  const kept: string[] = [];
  const dropped: string[] = [];

  for (const rawSentence of sentences) {
    // URLs are checked as text but never counted as evidence for a claim
    const sentence = rawSentence.replace(/https?:\/\/\S+/g, " ");
    const words = tokens(sentence);
    const nums = numbers(sentence);
    let supported = false;

    for (const item of evidence) {
      const hay = `${item.title} ${item.snippet}`.toLowerCase();
      const hayTokens = new Set(tokens(hay));
      const hayNums = new Set(numbers(hay));

      const overlap = words.length ? words.filter((w) => hayTokens.has(w)).length / words.length : 0;
      const numbersOk = nums.length ? nums.every((n) => hayNums.has(n)) : false;
      const numbersCarry = nums.length > 0;

      if (numbersCarry && numbersOk) supported = true;
      else if (!numbersCarry && overlap >= 0.6) supported = true;
      if (supported) break;
    }

    (supported ? kept : dropped).push(rawSentence);
  }

  return { kept, dropped, support: kept.length / sentences.length };
}
