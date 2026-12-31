import test from "node:test";
import assert from "node:assert/strict";
import { resolveTimeReference } from "../src/memory/temporal.js";

const TZ = "Asia/Kolkata";
const NOW = new Date("2026-12-31T10:00:00+05:30"); // a Thursday

function localDate(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}

test("an explicit day resolves to that day in the user's zone", () => {
  const ref = resolveTimeReference("What did I ask you on 3 November?", NOW, TZ)!;
  assert.equal(localDate(ref.start), "2026-11-03");
  assert.equal(localDate(ref.end), "2026-11-03");
});

test("a bare month-day later in the year belongs to the previous year", () => {
  const ref = resolveTimeReference("what did we say on 5 January", NOW, TZ)!;
  assert.equal(localDate(ref.start), "2026-01-05");
});

test("last Tuesday resolves to the Tuesday before today", () => {
  const ref = resolveTimeReference("Last Tuesday I asked you about Postgres hosting", NOW, TZ)!;
  assert.equal(localDate(ref.start), "2026-12-29");
});

test("a weekday said on that same weekday means the one before", () => {
  const ref = resolveTimeReference("on Monday we shortlisted five CRMs", new Date("2026-12-28T09:00:00+05:30"), TZ)!;
  assert.equal(localDate(ref.start), "2026-12-21");
});

test("yesterday and today are zone-aware", () => {
  assert.equal(localDate(resolveTimeReference("what did I ask yesterday", NOW, TZ)!.start), "2026-12-30");
  assert.equal(localDate(resolveTimeReference("what did I ask today", NOW, TZ)!.start), "2026-12-31");
});

test("no time reference means no reference", () => {
  assert.equal(resolveTimeReference("has any CRM changed pricing since then", NOW, TZ), null);
});
