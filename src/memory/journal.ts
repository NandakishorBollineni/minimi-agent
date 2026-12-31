import fs from "node:fs";
import path from "node:path";
import type { Evidence, Turn } from "../types.js";

/**
 * The journal is the agent's memory. It is append-only JSONL, one line per turn,
 * with the evidence that backed every assistant claim.
 *
 * Why a file and not a vector store: recall here is exact (a date, a topic name,
 * a product), and exact beats fuzzy when the user asks "what did I ask you on
 * 3 November". It also keeps the dependency list empty, so `npm install` works on
 * a reviewer's machine without a native build step. SQLite is the next step when
 * a single journal outgrows memory; the interface below is what that swap needs.
 */
export class Journal {
  private turns: Turn[] = [];
  constructor(private readonly filePath: string) {
    this.load();
  }

  private load() {
    if (!fs.existsSync(this.filePath)) return;
    const raw = fs.readFileSync(this.filePath, "utf8");
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        this.turns.push(JSON.parse(line) as Turn);
      } catch {
        // a half-written line from a crash is skipped, not fatal
      }
    }
  }

  append(turn: Omit<Turn, "id" | "ts"> & { ts?: string; id?: string }): Turn {
    const full: Turn = {
      id: turn.id ?? `t_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      ts: turn.ts ?? new Date().toISOString(),
      sessionId: turn.sessionId,
      role: turn.role,
      text: turn.text,
      path: turn.path,
      queries: turn.queries,
      evidence: turn.evidence,
      entities: turn.entities,
    };
    this.turns.push(full);
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.appendFileSync(this.filePath, JSON.stringify(full) + "\n");
    return full;
  }

  all(): Turn[] {
    return [...this.turns];
  }

  recent(n = 8, sessionId?: string): Turn[] {
    const pool = sessionId ? this.turns.filter((t) => t.sessionId === sessionId) : this.turns;
    return pool.slice(-n);
  }

  between(startIso: string, endIso: string, sessionId?: string): Turn[] {
    const start = Date.parse(startIso);
    const end = Date.parse(endIso);
    return this.turns.filter((t) => {
      const ts = Date.parse(t.ts);
      return ts >= start && ts <= end && (!sessionId || t.sessionId === sessionId);
    });
  }

  /** Turns that mention any of the given tokens, most recent first. */
  matching(tokens: string[], limit = 4): Turn[] {
    const wanted = tokens.map((t) => t.toLowerCase()).filter((t) => t.length > 2);
    if (!wanted.length) return [];
    const scored = this.turns.map((turn) => {
      const hay = turn.text.toLowerCase();
      let score = 0;
      for (const token of wanted) if (hay.includes(token)) score += 1;
      return { turn, score };
    });
    return scored
      .filter((s) => s.score > 0)
      .sort((a, b) => b.score - a.score || Date.parse(b.turn.ts) - Date.parse(a.turn.ts))
      .slice(0, limit)
      .map((s) => s.turn);
  }
}

export function lastUserTurn(turns: Turn[]): Turn | undefined {
  return [...turns].reverse().find((t) => t.role === "user");
}

export function evidenceOf(turns: Turn[]): Evidence[] {
  return turns.flatMap((t) => t.evidence ?? []);
}
