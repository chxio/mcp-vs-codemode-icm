# Classic MCP vs Code Mode: a benchmark on a fictional incentive plan

Same API, same data, same model, same prompts. The only difference is how the agent reaches the API:

- **Classic MCP**: one MCP tool per API endpoint. Every tool definition sits in the model's context, and every result flows back through it.
- **Code Mode**: two tools, `search` and `execute`. The model finds typed methods, writes a short JavaScript program, and only the program's final answer comes back. This is the pattern [Cloudflare calls Code Mode](https://blog.cloudflare.com/code-mode-mcp/) and Anthropic describes in [Code execution with MCP](https://www.anthropic.com/engineering/code-execution-with-mcp).

The API is a mock **incentive compensation (ICM)** platform for a fictional company, Helix Payments, running a medium-complexity FY2027 sales incentive plan: quota seasonality, proration, split credit, 90-day clawbacks, accelerators and caps, manager rollups, MBO and a capped SPIFF. Every rule is implemented in a tested reference engine, which also produces the answer key.

> **Headline:** on data-heavy tasks, Code Mode cost **2.6–3.5× less** than the cheapest alternative and finished **2.1–3.4× faster**, with **54 of 54** graded runs correct across all setups. On one- or two-call lookups it was about 1.2× dearer. Claude Code's tool search had the smallest start-up footprint but no edge on data-heavy work.

## Architecture

Deep dive for specialists, with sequence diagrams, a token cost model, the sandbox threat model and production guidance: **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.

```mermaid
flowchart LR
  subgraph Agent["Claude Code (claude -p)"]
    M[Model]
  end
  subgraph Classic["MCP server --mode classic"]
    T1["payees_get"] & T2["deals_list"] & T3["…60–500 tools"]
  end
  subgraph Code["MCP server --mode codemode"]
    S["search"] --> X["execute"]
    X --> SB["Sandbox process<br/>vm + Node permission model<br/>no fs writes, no env"]
  end
  M -- "every definition + every result" --> Classic
  M -- "2 definitions + final answer only" --> Code
  Classic --> API
  SB -- "api.* calls proxied (bindings)" --> API
  API["Shared API registry<br/>20 core + 512 enterprise endpoints"] --> ENG["Plan engine<br/>(reference calculation)"] --> DATA[("FY2027 dataset<br/>46 payees · 1,437 deals")]
```

Both modes call the **same handlers**. The sandbox never holds data or credentials: each `api.*` call is a message to the host, which validates it and runs the real handler (the same idea as Cloudflare's bindings).

## What is measured

| Task | Shape | What makes it hard |
| --- | --- | --- |
| T0 | "Reply OK" | Pure context overhead: tool definitions before any work |
| T1 | Single lookup | 2 calls; the honest control where classic should do fine |
| T2 | Chain | Name → id → plan calculation |
| T3 | Large aggregation | All Q3 New ARR credits for 40 AEs, grouped by region, with clawbacks |
| T4 | Fan-out | 40 payees × 2 calculations, filter at a 75% threshold |
| T5 | Reconciliation | Payroll ledger vs plan calculation for 46 payees; 4 planted errors and 1 sub-$1 decoy |
| T6 | Paginated scan + rules | Scan Q2 deals, apply SPIFF eligibility and cap |

Per run: tokens (input including cache, plus output), turns, tool calls, API calls, bytes returned to the model, wall time, API-equivalent cost, and **correctness** graded against the oracle. Each task is also run at **20 / 60 / 200 / 500 endpoints** to show how cost grows with API size.

### Arms

- `classic`: plain MCP. Claude Code's tool search is switched **off**, so every definition is loaded.
- `classic-toolsearch`: classic plus Claude Code's built-in deferred tool loading, a client-side mitigation (optional arm).
- `codemode`: `search` + `execute`.

## Results

### Tool-definition overhead (deterministic, no model calls)

`npm run overhead` measures the bytes of `tools/list` each mode sends:

| API endpoints | Classic MCP bytes | Code Mode bytes | Classic ≈ tokens | Code Mode ≈ tokens | Classic ÷ Code Mode |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 20 | 7,354 | 1,167 | 1,839 | 292 | 6.3× |
| 60 | 23,014 | 1,496 | 5,754 | 374 | 15.4× |
| 100 | 33,744 | 1,497 | 8,436 | 374 | 22.5× |
| 200 | 69,123 | 1,497 | 17,281 | 374 | 46.2× |
| 300 | 102,127 | 1,497 | 25,532 | 374 | 68.2× |
| 500 | 157,927 | 1,497 | 39,482 | 374 | 105.5× |

Token columns are bytes ÷ 4 estimates. Code Mode's footprint stays flat as the API grows. Classic MCP pays this on **every turn** of every conversation.

### Start-up cost as the API grows (measured)

Input tokens for a "reply OK" prompt with no tool use, median of 2–4 runs (Claude Code 2.1.347 + Sonnet). This is what each setup pays before doing any work, on every conversation.

| API endpoints | Classic MCP | Classic + tool search | Code Mode |
| ---: | ---: | ---: | ---: |
| 20 | 30,368 | 14,458 | 27,402 |
| 60 | 37,305 | 14,965 | 27,519 |
| 200 | 57,508 | 16,798 | 27,530 |
| 500 | 96,793 | 20,959 | 27,535 |

Classic MCP grows by about 66k tokens from 20 to 500 endpoints; Code Mode grows by 133. Tool search is smallest because it also defers Claude Code's own built-in tools, but it does not reduce data movement (next table).

![Start-up input tokens by API size](results/charts/overhead-sweep.svg)

### Live runs (Claude Code 2.1.347 + Sonnet, 60 endpoints)

6 tasks × 3 setups × 3 samples = 54 graded runs, all correct. Medians below; cost is the API-equivalent figure Claude Code reports (a Pro plan is not billed per run).

| Task | Classic $ | Tool search $ | **Code Mode $** | Code Mode vs cheapest other | Turns (C / TS / CM) | Seconds (C / TS / CM) | KB returned to model (C / TS / CM) |
| --- | ---: | ---: | ---: | ---: | :---: | :---: | :---: |
| T1 Lookup | 0.049 | 0.056 | 0.059 | 1.2× dearer | 3 / 4 / 3 | 3 / 6 / 3 | 1 / 1 / 7 |
| T2 Chain | 0.053 | 0.078 | 0.066 | 1.2× dearer | 4 / 6 / 3 | 4 / 9 / 6 | 1 / 2 / 8 |
| T3 Aggregation | 0.264 | 0.279 | **0.090** | **2.9× cheaper** | 42 / 43 / 4 | 40 / 43 / 15 | 56 / 56 / 9 |
| T4 Fan-out | 0.196 | 0.216 | **0.075** | **2.6× cheaper** | 41 / 42 / 3 | 21 / 27 / 8 | 43 / 43 / 11 |
| T5 Reconciliation | 0.228 | 0.237 | **0.072** | **3.2× cheaper** | 49 / 51 / 3 | 27 / 30 / 8 | 50 / 50 / 9 |
| T6 Deal scan + rules | 0.396 | 0.513 | **0.115** | **3.5× cheaper** | 14 / 18 / 6 | 37 / 39 / 18 | 128 / 168 / 16 |

![Median cost per task by setup](results/charts/cost-by-task-60.svg)

**The ranges do not overlap.** On every data-heavy task (T3–T6), Code Mode's most expensive run was cheaper than the cheapest run of either other setup. Raw per-run data: [`results/runs-fy2027.jsonl`](results/runs-fy2027.jsonl); summary: [`results/summary.md`](results/summary.md).

**What it means**

1. **Simple lookups: no winner.** Code Mode spends a search and a turn writing code; on a one- or two-call task that never pays back.
2. **Tool search fixes tool-definition bloat, not data bloat.** It had the smallest start-up footprint (it defers even Claude Code's own tools), but on data-heavy tasks it cost the same as classic MCP or more, because every raw result still flows through the model.
3. **Code Mode fixes both.** Rows are filtered inside the sandbox (49–82 API calls per task in one or two executions), so the model sees 9–16 KB instead of 43–168 KB and needs 3–6 turns instead of 14–51.

**Why did Code Mode sometimes take more than 3 turns?** On the deal-scan task (T6) its three runs took 4, 6 and 8 turns. The session transcripts show **no failed executions** in any of them: the extra turns were the model verifying its own result (re-checking cancelled deals, re-scanning the full year, and in one run cross-checking SPIFF payouts against the payroll ledger, where it found one of the discrepancies planted for T5). Step-by-step breakdown: [`results/transcripts-codemode-T6.json`](results/transcripts-codemode-T6.json), produced by `npm run inspect -- --task T6`.

Note that token totals mix cheap cache reads with expensive cache writes and output, so cost is the fairest single number; `results/summary.md` has the token columns too.

## Run it yourself

Requirements: Node **22.18+** (runs TypeScript natively, no build step), Git, and [Claude Code](https://docs.claude.com/en/docs/claude-code/overview) signed in. A Claude Pro or Max subscription works; no API key needed.

```bash
git clone https://github.com/chxio/mcp-vs-codemode-icm
cd mcp-vs-codemode-icm
npm test                 # 35 tests: plan engine, API, MCP protocol, sandbox, task solvability
npm run overhead         # deterministic overhead table (free)
npm run preflight        # checks Claude Code + 4 tiny model calls proving the arms differ
npm run pilot            # every task once per arm (~14 runs)
npm run report           # results/summary.md + results/charts/*.svg
npm run bench            # 3 repeats per task and arm
npm run sweep            # T0 at 20/60/200/500 endpoints
```

Useful options: `node bench/run.ts --tasks T3,T5 --arms classic,codemode,classic-toolsearch --tools 60,200 --repeats 3 --model sonnet`. Add `--dry-run` to see the plan without spending usage.

### Usage budget (Pro plan)

The data-heavy classic runs (T3–T6) are the expensive ones. Run the pilot first and check `/usage` in Claude Code before the full benchmark. Prefer off-peak hours.

## Fairness and limits

- **Same everything except the interface**: one registry, one dataset, one model, identical prompts that never mention the mode, the same grader.
- **Built-in tools are off** (`--disallowedTools`), so the model cannot compute with Bash or read files; only the MCP server can do the work.
- **Claude Code adds a fixed system prompt** to every run. It inflates both arms equally, so read the differences, not just the ratios.
- **Classic results are returned as compact JSON**, not pretty-printed, so classic is not penalised by formatting.
- **Padding endpoints** model the rest of an enterprise ICM API (admin, audit, workflow, FY2028 planning…). They are callable but cannot answer any task. Real ICM platforms expose hundreds of endpoints.
- **The sandbox is for a local benchmark.** It combines `node:vm` with Node's permission model (no file writes, no child processes, empty environment). Production Code Mode should use a real isolate boundary such as V8 isolates (workerd), Deno, or a container, and should restrict network access too.
- **Search here is keyword-based.** Cloudflare's server-side variant lets the model run code against the API spec itself.

## Media

- LinkedIn post: [Code Mode vs MCP benchmark](https://www.linkedin.com/feed/update/urn:li:activity:7538473283634020352/)
- LinkedIn carousel (6 pages, PDF): [docs/media/Code-Mode-vs-MCP-carousel.pdf](docs/media/Code-Mode-vs-MCP-carousel.pdf)
- Architecture deep dive: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)

## Repository map

```
src/plan/        plan constants, payout curves, periods, rounding, calculation engine
src/data/        seeded generator → data/fy2027.json (committed, reproducible)
src/api/         endpoint registry: 20 core + 512 enterprise endpoints, validation
src/codemode/    search, TypeScript signature generation, sandboxed execute
src/mcp/         zero-dependency stdio MCP server (classic and codemode modes)
bench/           tasks + oracle, Claude Code runner, preflight, report, offline overhead
test/            node:test suites (35 tests)
results/         runs-fy2027.jsonl (all runs), summary.md/.json, charts/, archive/ (pilot)
docs/            ARCHITECTURE.md, incentive-plan.md, media/ (carousel PDF)
```

New runs append to `results/runs.jsonl`. To rebuild the published summary and charts from the committed data: `RUNS_FILE=results/runs-fy2027.jsonl npm run report` (PowerShell: `$env:RUNS_FILE="results/runs-fy2027.jsonl"; npm run report`).

## The incentive plan

Full specification: [docs/incentive-plan.md](docs/incentive-plan.md). Short version: AEs earn on New ARR (70%), Renewal ARR (20%) and MBO (10%); managers on Team New ARR (80%) and MBO (20%). Quotas are seasonal (20/25/25/30%); payouts are quarterly on cumulative YTD attainment with a true-up; New ARR pays nothing below 50%, accelerates 1.5× above 100% and 2× above 130%, capped at 250%.

## License

MIT. Helix Payments and all people and customers in the data are fictional.
