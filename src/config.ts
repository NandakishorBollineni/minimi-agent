export type Config = {
  modelProvider: "openai" | "scripted";
  openaiKey: string;
  openaiBaseUrl: string;
  model: string;
  searchProvider: "tavily" | "brave" | "fixture";
  tavilyKey: string;
  braveKey: string;
  port: number;
  timezone: string;
  journalPath: string;
  maxSearches: number;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const modelProvider = (env.MODEL_PROVIDER ?? "openai") as Config["modelProvider"];
  const searchProvider = (env.SEARCH_PROVIDER ?? "tavily") as Config["searchProvider"];
  return {
    modelProvider,
    openaiKey: env.OPENAI_API_KEY ?? "",
    openaiBaseUrl: (env.OPENAI_BASE_URL ?? "https://api.groq.com/openai/v1").replace(/\/$/, ""),
    model: env.MODEL ?? "llama-3.3-70b-versatile",
    searchProvider,
    tavilyKey: env.TAVILY_API_KEY ?? "",
    braveKey: env.BRAVE_API_KEY ?? "",
    port: Number(env.PORT ?? 5173),
    timezone: env.TIMEZONE ?? "Asia/Kolkata",
    journalPath: env.JOURNAL_PATH ?? "./.data/journal.jsonl",
    maxSearches: Number(env.MAX_SEARCHES ?? 4),
  };
}

export function assertRunnable(c: Config): string[] {
  const problems: string[] = [];
  if (c.modelProvider === "openai" && !c.openaiKey) problems.push("OPENAI_API_KEY is empty (set MODEL_PROVIDER=scripted to run without a model key)");
  if (c.searchProvider === "tavily" && !c.tavilyKey) problems.push("TAVILY_API_KEY is empty (set SEARCH_PROVIDER=fixture to run without a search key)");
  if (c.searchProvider === "brave" && !c.braveKey) problems.push("BRAVE_API_KEY is empty");
  return problems;
}
