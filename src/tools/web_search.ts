import fs from "node:fs";
import path from "node:path";
import type { SearchResult } from "../types.js";

export interface SearchProvider {
  name: string;
  search(query: string, opts?: { recencyDays?: number }): Promise<SearchResult[]>;
}

/** Offline provider: a small fixture corpus so the agent runs with no keys. */
export class FixtureSearch implements SearchProvider {
  name = "fixture";
  private corpus: { match: string[]; results: SearchResult[] }[];
  constructor(file = path.join(process.cwd(), "src/fixtures/search.json")) {
    this.corpus = JSON.parse(fs.readFileSync(file, "utf8"));
  }
  async search(query: string): Promise<SearchResult[]> {
    const q = query.toLowerCase();
    const hits: SearchResult[] = [];
    for (const entry of this.corpus) {
      if (entry.match.every((m) => q.includes(m.toLowerCase()))) hits.push(...entry.results);
    }
    return hits.slice(0, 6);
  }
}

export class TavilySearch implements SearchProvider {
  name = "tavily";
  constructor(private apiKey: string) {}
  async search(query: string, opts?: { recencyDays?: number }): Promise<SearchResult[]> {
    const res = await fetch("https://api.tavily.com/search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        api_key: this.apiKey,
        query,
        max_results: 5,
        search_depth: "basic",
        include_answer: false,
        ...(opts?.recencyDays ? { days: opts.recencyDays } : {}),
      }),
    });
    if (!res.ok) throw new Error(`tavily ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = (await res.json()) as { results?: { title: string; url: string; content: string; published_date?: string }[] };
    return (data.results ?? []).map((r) => ({
      title: r.title,
      url: r.url,
      snippet: r.content ?? "",
      published: r.published_date ?? null,
    }));
  }
}

export class BraveSearch implements SearchProvider {
  name = "brave";
  constructor(private apiKey: string) {}
  async search(query: string): Promise<SearchResult[]> {
    const url = new URL("https://api.search.brave.com/res/v1/web/search");
    url.searchParams.set("q", query);
    url.searchParams.set("count", "5");
    const res = await fetch(url, {
      headers: { accept: "application/json", "x-subscription-token": this.apiKey },
    });
    if (!res.ok) throw new Error(`brave ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const data = (await res.json()) as { web?: { results?: { title: string; url: string; description: string; age?: string; page_age?: string }[] } };
    return (data.web?.results ?? []).map((r) => ({
      title: r.title,
      url: r.url,
      snippet: (r.description ?? "").replace(/<[^>]+>/g, ""),
      published: r.page_age ?? r.age ?? null,
    }));
  }
}

/**
 * Every search goes through this wrapper. Two reasons: a per-turn cap so a
 * question cannot turn into twenty API calls, and a same-day cache so the
 * re-check path does not pay twice for a query it already ran today.
 */
export class SearchTool {
  private calls = 0;
  private cache = new Map<string, SearchResult[]>();
  constructor(private provider: SearchProvider, private maxCalls: number, private today: string) {}

  get used(): number {
    return this.calls;
  }

  async search(query: string, opts?: { recencyDays?: number }): Promise<SearchResult[]> {
    const key = `${this.today}|${query}|${opts?.recencyDays ?? ""}`;
    const cached = this.cache.get(key);
    if (cached) return cached;
    if (this.calls >= this.maxCalls) return [];
    this.calls += 1;
    const results = await this.provider.search(query, opts);
    this.cache.set(key, results);
    return results;
  }
}

export function makeSearchTool(provider: SearchProvider, maxCalls: number, now = new Date()): SearchTool {
  return new SearchTool(provider, maxCalls, now.toISOString().slice(0, 10));
}
