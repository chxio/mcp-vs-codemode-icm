# Classic MCP vs Code Mode: a benchmark on a real incentive plan

Same API, same data, same model, same prompts. The only difference is how the agent reaches the API:

- **Classic MCP**: one MCP tool per API endpoint. Every tool definition sits in the model's context, and every result flows back through it.
- **Code Mode**: two tools, `search` and `execute`. The model finds typed methods, writes a short JavaScript program, and only the program's final answer comes back. This is the pattern [Cloudflare calls Code Mode](https://blog.cloudflare.com/code-mode-mcp/) and Anthropic describes in [Code execution with MCP](https://www.anthropic.com/engineering/code-execution-with-mcp).

The API is a mock **incentive compensation (ICM)** platform for a fictional company, Helix Payments, running a medium-complexity FY2027 sales incentive plan: quota seasonality, proration, split credit, 90-day clawbacks, accelerators and caps, manager rollups, MBO and a capped SPIFF. Every rule is implemented in a tested reference engine, which also produces the answer key.

> Status: harness complete and tested. Live results: see [Results](#results) once the runs are done.

## Architecture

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

### Live runs (Claude Code + Sonnet)

_To be filled from `results/summary.md` after `npm run bench`._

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

## Repository map

```
src/plan/       plan constants, curves, periods, rounding, calculation engine
src/data/       seeded generator → data/fy2027.json (committed, reproducible)
src/api/        endpoint registry: 20 core + 512 enterprise endpoints, validation
src/codemode/   search, TypeScript signature generation, sandbox
src/mcp/        zero-dependency stdio MCP server (both modes)
bench/          tasks + oracle, Claude Code runner, preflight, report, offline overhead
test/           node:test suites
docs/           incentive plan summary
```

## The incentive plan

Full specification: [docs/incentive-plan.md](docs/incentive-plan.md). Short version: AEs earn on New ARR (70%), Renewal ARR (20%) and MBO (10%); managers on Team New ARR (80%) and MBO (20%). Quotas are seasonal (20/25/25/30%); payouts are quarterly on cumulative YTD attainment with a true-up; New ARR pays nothing below 50%, accelerates 1.5× above 100% and 2× above 130%, capped at 250%.

## License

MIT. Helix Payments and all people and customers in the data are fictional.
