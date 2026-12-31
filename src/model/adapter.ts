export type ModelRequest = {
  system: string;
  messages: { role: "user" | "assistant"; content: string }[];
  json?: boolean;
  temperature?: number;
};

export interface Model {
  name: string;
  complete(req: ModelRequest): Promise<string>;
}

/** Any OpenAI-compatible chat-completions endpoint: Groq, OpenAI, Together, a local server. */
export class OpenAICompatibleModel implements Model {
  name: string;
  constructor(private apiKey: string, private baseUrl: string, private model: string) {
    this.name = model;
  }

  async complete(req: ModelRequest): Promise<string> {
    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${this.apiKey}` },
      body: JSON.stringify({
        model: this.model,
        temperature: req.temperature ?? 0.2,
        ...(req.json ? { response_format: { type: "json_object" } } : {}),
        messages: [{ role: "system", content: req.system }, ...req.messages],
      }),
    });
    if (!res.ok) throw new Error(`model ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    return data.choices?.[0]?.message?.content ?? "";
  }
}

/**
 * A deterministic stand-in for a model, used by the test suite and by
 * MODEL_PROVIDER=scripted. It is not a language model: it turns the evidence it
 * is given into extractive sentences. That is the point, because the tests then
 * measure the agent's plumbing (routing, memory, the evidence gate) rather than
 * a model's mood.
 */
export class ScriptedModel implements Model {
  name = "scripted";

  async complete(req: ModelRequest): Promise<string> {
    const last = req.messages[req.messages.length - 1]?.content ?? "";

    if (req.json) {
      const m = last.match(/QUESTION:\s*(.+)/i);
      const question = (m ? m[1] : last).trim();
      const named = [...question.matchAll(/\b([A-Z][A-Za-z0-9]+(?:\s+[A-Z][A-Za-z0-9]+)?)\b/g)].map((x) => x[1]);
      const entities = [...new Set(named)].filter((e) => !/^(What|Has|Last|On|The|I|Is|Monday|Tuesday|November)$/.test(e)).slice(0, 3);
      const queries = entities.length
        ? entities.map((e) => `${e} pricing change`)
        : [question.replace(/[?.]/g, "").slice(0, 80)];
      return JSON.stringify({ queries, entities });
    }

    const idx = last.lastIndexOf("EVIDENCE:");
    const block = idx >= 0 ? last.slice(idx + "EVIDENCE:".length) : "";
    const items = block
      .split("\n")
      .filter((l) => l.trim().startsWith("-"))
      .map((l) => l.replace(/^\s*-\s*/, ""));

    if (!items.length) return "I could not find a fetched source for that.";

    const sentences = items.slice(0, 3).map((line) => {
      const m = line.match(/^(.*?)\s*\((.*?)\)\s*:\s*(.*)$/);
      if (!m) return line;
      const [, title, url, snippet] = m;
      const first = snippet.split(/(?<=[.!?])\s/)[0].replace(/\.$/, "");
      return `${title} says ${first} (${url}).`;
    });
    return sentences.join(" ");
  }
}
