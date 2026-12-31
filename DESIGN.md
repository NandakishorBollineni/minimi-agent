# DESIGN.md

A chat agent with exactly one tool: web search.

## The read of the task

The three sample questions in the brief are not search questions. "On Monday we shortlisted 5 CRM tools, has any of them changed pricing since?" and "What did I ask you on 3 November? Is your answer still correct today?" are questions about **time and staleness**. Answering them needs a record of what was said, a way to turn "Monday" and "3 November" into real dates, and the discipline to re-check an old answer instead of repeating it. Search is the only tool available, so everything else has to be architecture.

That is the whole design: **memory and time are code, search is the tool, and the model only writes sentences it can source.**

## How it works

One turn goes through four steps.

**1. Route, deterministically.** Before the model is called, the text decides the path. A recall question ("what did I ask you on 3 November") goes to memory. A staleness question ("has any pricing changed since then") goes to memory *and* the web. Anything else goes to the web. The model is never asked whether it should search; on freshness questions models under-search, which is exactly the case being tested.

**2. Resolve time in code.** `src/memory/temporal.ts` turns "3 November", "last Tuesday", "yesterday", "last week" into absolute instant ranges in the user's time zone. A bare "5 January" said in December means this coming January, so it is read as the previous one. "Monday" said on a Monday means the Monday before. The model never sees the raw phrase, so it can never quietly decide a date.

**3. Answer from the right place.**
- **Recall.** The journal is queried for that day and the original question and answer are quoted back, with the date the answer was given. No search is spent: recall is a store lookup, not a tool call.
- **Re-check.** The earlier turn is found by the day named, or by topic if that day is empty, and the entities in it ("Postgres hosting") become the queries. The new results are put next to the earlier answer, and the draft has to say what changed and what did not, with both dates. **The change itself is computed, not described:** `numericDiff` pairs the figures in the earlier evidence with the figures in the new evidence, strips dates and years out first, and states what moved ("was 25, now 35"). A model asked to summarise a diff can invent one; a comparison cannot. If the day the user named has nothing in it, the answer says so instead of quoting a different day back as if it were the one they meant.
- **Fresh.** The model proposes up to three queries, they run in parallel, and the answer is written from what came back.

**4. Pass the evidence gate.** `src/agent/verify.ts` splits the draft into sentences and checks each one against the snippets actually fetched. A sentence survives only if it shares enough of its content words with one snippet, or if every number it states appears in one snippet. Numbers are strict on purpose: a price, a version or a date that is not in the retrieved text is the confident wrong answer this agent exists not to give. Unsupported sentences are dropped and the drop is shown. If nothing survives, the answer becomes "I could not verify that", plus what was searched. **The model never gets the last word; the sources do.**

## What I rejected

- **A memory tool or a vector store as a second tool.** Breaks the one-tool rule, and makes recall probabilistic when the question ("what did I ask on 3 November") has an exact answer. Memory is a store the loop reads, not something the model may choose to call.
- **Embeddings-only RAG over the conversation.** It cannot answer "on 3 November" reliably, and it has no concept of an answer going stale. Similarity is the wrong distance for a date.
- **Letting the model decide when to search.** It under-searches exactly on the freshness questions, and the failure is silent.
- **A rolling summary as memory.** Lossy, and it cannot quote what was actually said, which is the whole point of the recall path.
- **A critic or multi-agent loop.** Doubles latency for a gain the deterministic verifier already gets for a fraction of it.
- **Page fetching as a second tool.** The honest reading of "one tool" is snippets from a search API. A fetch tool would make the agent better at deep pages and would also be a second tool, so it is out and the trade is written down rather than hidden.
- **Letting the model describe what changed.** It is the one part of a re-check that must be arithmetic, so it is arithmetic: the diff is computed from the two evidence sets and appended to the answer as a fact, not written as prose.
- **Streaming the answer token by token.** An answer must not exist before it passes the gate, so there is nothing honest to stream. The *work* streams instead (memory, searching, reading, drafting, checking) and the verified answer arrives whole.

## How it is checked

`npm test` covers the units and the loop: date resolution, each answer path, the refusal, and the gate dropping a sentence with an invented number. `npm run eval` runs a JSONL dataset through the real loop with a fixed clock, checking the path taken, what the answer must and must not contain, how many sources were used and how many searches were spent. The shipped dataset is five cases across all three paths; a reviewer's dataset is a file, not a code change.

Only the model and the search provider are doubles in the eval, which is why it needs no keys and no network and can run in CI. The scripted model quotes evidence rather than reasoning, so the eval measures the architecture (routing, memory, the gate, the budget) and not a model's prose. That is the honest limit of an offline eval, and it is why the demo and the review should still run against a real model.

## Speed and cost

Four searches per turn maximum, issued in parallel, results cached by query and day so a re-check does not pay twice for the same query. Recall costs zero searches and no model call. The whole loop is one model call for planning and one for drafting; the scripted test double answers a re-check in under 10 ms, and with a hosted model the latency is dominated by that model, not by this code.

## Limits, stated plainly

- Memory is a JSONL journal. It is portable, has no native build step, and survives a restart; it is not a database. The `Journal` interface is what a SQLite or Postgres implementation would replace, and nothing above it changes.
- The verifier is lexical, not entailment. It will drop a true sentence phrased with words the source did not use. That is the intended direction of error: quieter, not wronger.
- The scripted model adapter exists for tests and for running with no keys. It is a test double that quotes evidence, not a language model, and it is labelled as such.
- One user's journal, one time zone per process. Multi-user isolation and per-user time zones are next, not done.

## With another week

1. **A harness that runs against a real model too.** `npm run eval` is in the repo and runs offline; the next step is the same dataset against the hosted model with a cost and latency column per case, so the doubles can be checked against the real thing.
2. **Entailment instead of overlap** for the gate, as a second check that runs only on sentences the lexical pass kept, so recall improves without loosening the number rule.
3. **A diff view for stale answers**: old snippet, new snippet, side by side. The comparison already exists in `numericDiff`; what is missing is showing it rather than stating it.
4. **SQLite behind the journal interface**, with a per-session index on (ts, entities), and a compaction step for long journals.
5. **A cheaper planning call**: the query plan is currently a full model call; a small fine-tuned or rule-based planner would cut a round trip from every fresh question.
