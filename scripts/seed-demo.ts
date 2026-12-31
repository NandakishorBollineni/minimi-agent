/**
 * Writes a demo journal so the two time-dependent paths can be tried straight
 * away: a conversation from 3 November, with the evidence that backed the answer.
 * Nothing here is used by the agent itself; `npm run dev` reads whatever journal
 * is at JOURNAL_PATH.
 */
import fs from "node:fs";
import path from "node:path";

const target = process.env.JOURNAL_PATH ?? "./.data/journal.jsonl";
fs.mkdirSync(path.dirname(target), { recursive: true });

const turns = [
  {
    id: "demo_u_1",
    ts: "2026-11-03T06:30:00.000Z",
    sessionId: "demo",
    role: "user",
    text: "What's the cheapest Postgres hosting for a side project?",
  },
  {
    id: "demo_a_1",
    ts: "2026-11-03T06:30:20.000Z",
    sessionId: "demo",
    role: "assistant",
    path: "fresh",
    text: "HostCompare lists managed Postgres at 25 USD per month for 2 GB (https://example.com/hostcompare/postgres).",
    queries: ["Postgres hosting price"],
    evidence: [
      {
        title: "HostCompare - managed Postgres pricing",
        url: "https://example.com/hostcompare/postgres",
        snippet: "Managed Postgres starts at 25 USD per month for 2 GB.",
        published: "2026-11-01",
        fetchedAt: "2026-11-03T06:30:20.000Z",
      },
    ],
  },
  {
    id: "demo_u_2",
    ts: "2026-11-16T05:10:00.000Z",
    sessionId: "demo",
    role: "user",
    text: "On Monday we shortlisted 5 CRM tools for a 20-person sales team.",
  },
  {
    id: "demo_a_2",
    ts: "2026-11-16T05:10:30.000Z",
    sessionId: "demo",
    role: "assistant",
    path: "fresh",
    text: "Noted: the shortlist is for a 20-person sales team (https://example.com/crm-tracker).",
    queries: ["CRM for 20 person sales team"],
    evidence: [
      {
        title: "CRM pricing tracker - shortlist changes",
        url: "https://example.com/crm-tracker",
        snippet: "Five CRMs are commonly shortlisted for a 20 person sales team.",
        published: "2026-11-14",
        fetchedAt: "2026-11-16T05:10:30.000Z",
      },
    ],
  },
];

fs.writeFileSync(target, turns.map((t) => JSON.stringify(t)).join("\n") + "\n");
console.log(`seeded ${turns.length} turns into ${target}`);
