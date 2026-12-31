export type SearchResult = {
  title: string;
  url: string;
  snippet: string;
  published?: string | null;
};

export type Evidence = SearchResult & { fetchedAt: string };

export type Turn = {
  id: string;
  ts: string;
  sessionId: string;
  role: "user" | "assistant";
  text: string;
  path?: string;
  queries?: string[];
  evidence?: Evidence[];
  entities?: string[];
};

export type TimeRef = {
  start: string;
  end: string;
  label: string;
};
