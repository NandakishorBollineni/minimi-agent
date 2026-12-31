# A chat agent with exactly one tool: web search

Ask it something, and it searches. Ask it what you asked before, and it answers from its own journal without searching. Ask whether an old answer still holds, and it re-checks the sources and tells you what changed.

Built for the Minimi hiring challenge: best architecture, one tool, `npm install` then `npm run dev`.

## Run it

```bash
npm install
cp .env.example .env      # fill in the two keys
npm run seed:demo         # optional: a conversation from 3 November to try recall and re-check
npm run dev               # http://localhost:5173
```

Two keys are needed, both listed in `.env.example`:

| key | why |
| --- | --- |
| `OPENAI_API_KEY` | any OpenAI-compatible chat endpoint. Set `OPENAI_BASE_URL` and `MODEL` to match (the example is Groq). |
| `TAVILY_API_KEY` | the one tool. `SEARCH_PROVIDER=brave` with `BRAVE_API_KEY` works the same way. |

No keys? `MODEL_PROVIDER=scripted SEARCH_PROVIDER=fixture npm run dev` runs the whole loop offline against a fixture corpus, which is also how the tests run.

## Try these, in this order

1. `What did I ask you on 3 November?` → answered from the journal, no search spent.
2. `Last Tuesday I asked you about Postgres hosting. Has any pricing changed since then?` → finds the earlier turn, searches, and states the change computed from the two evidence sets.
3. `What does the WidgetX Pro licence cost right now?` → nothing in the corpus, so it refuses instead of guessing.

## How it is built

```
src/
  agent/loop.ts       routing, the three answer paths, the tool budget
  agent/verify.ts     the evidence gate: sentences without a source are dropped
  memory/journal.ts   append-only JSONL of turns and the evidence behind them
  memory/temporal.ts  "3 November" / "last Tuesday" → absolute instant ranges
  tools/web_search.ts the one tool: Tavily, Brave, or a fixture corpus, with a per-turn cap and a day cache
  model/adapter.ts    OpenAI-compatible client, plus a scripted test double
  server.ts           HTTP + SSE; the work streams, the answer arrives whole
public/index.html     the chat page, with the path and sources shown under each answer
```

`DESIGN.md` is the one-page argument: what it does, what was rejected, what another week would buy.

## Eval

```bash
npm run eval                    # the shipped dataset: 5 cases, all three answer paths
npm run eval -- my-cases.jsonl  # your own dataset
```

One JSON object per line, so a dataset is a file you can generate:

```json
{"id":"recheck-changed","question":"Last Tuesday I asked you about Postgres hosting. Has any pricing changed since then?",
 "now":"2026-12-31T10:00:00+05:30","seed":"seed-november.jsonl",
 "expect":{"path":"recheck","mustContain":["3 November","35"],"minEvidence":1,"maxSearches":3}}
```

`expect` can check the `path` taken (`recall`, `recheck`, `fresh`, `refusal`), `mustContain`, `mustNotContain`, `minEvidence` (sources used), `maxSearches` (tool calls spent) and `maxMs`. `seed` points at a JSONL of earlier turns, relative to the dataset or to `eval/`, so a recall or re-check case can be given a history to remember. `now` fixes the clock, which is what makes the date questions testable at all.

It runs the real loop with the real journal and the real evidence gate. Only the model and the search provider are doubles, so it needs no keys and no network. It exits non-zero on a failed case, so it drops straight into CI.

## Tests

```bash
npm test        # 14 tests, no keys, no network
npm run typecheck
```

The tests run the real loop against a fixed clock and a fixture corpus: date resolution, the recall path, the re-check path (including "the day you named has nothing in it"), the refusal path, and the evidence gate dropping a sentence with an invented number.
