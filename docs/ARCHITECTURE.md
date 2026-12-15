# Architecture: classic MCP, tool search and Code Mode

This document explains, for engineers who want to dig in, how the three agent-to-API architectures differ, how this repository implements each one, why the measured differences appear, and what to change before using the pattern in production.

- Results and how to run the benchmark: [README](../README.md)
- The incentive plan behind the mock API: [incentive-plan.md](incentive-plan.md)

## Contents

1. [The question](#1-the-question)
2. [Three architectures](#2-three-architectures)
3. [Where the tokens go: a cost model](#3-where-the-tokens-go-a-cost-model)
4. [How this repository implements them](#4-how-this-repository-implements-them)
5. [The Code Mode sandbox and its threat model](#5-the-code-mode-sandbox-and-its-threat-model)
6. [What the measurements show, mapped to the model](#6-what-the-measurements-show-mapped-to-the-model)
7. [Trade-offs and failure modes](#7-trade-offs-and-failure-modes)
8. [Taking the pattern to production](#8-taking-the-pattern-to-production)
9. [Applying it to a real ICM platform](#9-applying-it-to-a-real-icm-platform)
10. [Extending the benchmark](#10-extending-the-benchmark)
11. [References](#11-references)

---

## 1. The question

An agent (a model running in a loop with tools) needs to use an enterprise API. The Model Context Protocol (MCP) standardises how a client discovers and calls a server's tools. It does **not** dictate how an API's surface is mapped onto tools, and that mapping turns out to decide most of the cost.

We hold everything else constant (API, data, model, client, prompts, grader) and vary only the mapping.

## 2. Three architectures

### 2.1 Classic MCP: one tool per endpoint

Every endpoint is an MCP tool with a name, a description and a JSON Schema for its input. The client sends every tool definition to the model with the conversation. The model calls one tool per step; the full result is appended to the conversation; the loop repeats.

```mermaid
sequenceDiagram
  autonumber
  participant M as Model
  participant C as MCP client (Claude Code)
  participant S as MCP server (classic)
  participant A as API handlers
  C->>M: system prompt + ALL tool definitions + task
  loop one round trip per API call
    M->>C: tool_use payouts_list {quarter: "Q3", page: 1}
    C->>S: tools/call
    S->>A: invoke(payouts.list)
    A-->>S: 50 ledger rows (JSON)
    S-->>C: result text
    C->>M: conversation so far + full result
  end
  M->>C: final answer
```

Properties:

- **Definitions:** O(N) in endpoints, paid on every model request.
- **Data:** every intermediate result enters the context, even rows the model only needs to sum.
- **Control flow:** expressed as model turns. A loop over 40 payees is 40 tool calls, batched into as many turns as the model chooses to parallelise.

### 2.2 Classic MCP with client-side tool search

Same server, same tools. The client withholds tool definitions and gives the model a search tool over them; definitions are loaded on demand. In Claude Code this is built in and controlled by the `ENABLE_TOOL_SEARCH` environment variable (the benchmark sets it explicitly for each arm and verifies the effect in `npm run preflight`).

```mermaid
sequenceDiagram
  autonumber
  participant M as Model
  participant C as MCP client (tool search on)
  participant S as MCP server (classic)
  C->>M: system prompt + tool-search tool + task
  M->>C: search "recorded payouts"
  C->>M: definitions of 1–3 matching tools
  loop one round trip per API call (unchanged)
    M->>C: tool_use payouts_list …
    C->>S: tools/call
    S-->>C: full result
    C->>M: conversation + full result
  end
```

Properties:

- **Definitions:** close to O(1); only the tools actually used are loaded. Claude Code also defers its own built-in tools in this mode, which is why this arm had the smallest start-up footprint of all three.
- **Data and control flow:** unchanged from classic.

### 2.3 Code Mode: search + execute

The server exposes two tools. `search` returns TypeScript signatures for matching API methods. `execute` takes JavaScript, runs it in a sandbox where `api.<namespace>.<method>(args)` is available, and returns only what the program returns.

```mermaid
sequenceDiagram
  autonumber
  participant M as Model
  participant C as MCP client
  participant S as MCP server (codemode)
  participant X as Sandbox process
  participant A as API handlers
  C->>M: system prompt + 2 tool definitions + task
  M->>C: search "payouts recorded calculation"
  C->>S: tools/call search
  S-->>C: typed signatures + type declarations
  C->>M: signatures
  M->>C: execute { code: "for (const l of ledger) …" }
  C->>S: tools/call execute
  S->>X: run(code)
  loop inside the sandbox, no model involved
    X->>S: call payouts.list / calculations.get
    S->>A: validate + invoke
    A-->>S: result
    S-->>X: result
  end
  X-->>S: return value (4 discrepancies)
  S-->>C: small JSON result
  C->>M: conversation + small result
  M->>C: final answer
```

Properties:

- **Definitions:** O(1). Two tools, about 1.5 KB, whatever the API size.
- **Data:** intermediate results stay in the sandbox. The model sees signatures plus the program's return value.
- **Control flow:** expressed as code. Loops, filters, joins and pagination cost no model turns.

The reconciliation task (T5) solved in Code Mode looks like this. It is the kind of program the model writes:

```js
const ledger = [];
for (let page = 1; ; page++) {
  const r = await api.payouts.list({ quarter: 'Q3', page, page_size: 100 });
  ledger.push(...r.data);
  if (!r.has_more) break;
}
const out = [];
for (const l of ledger) {
  const c = await api.calculations.get({ payee_id: l.payee_id, quarter: 'Q3' });
  const d = Math.round((l.amount - c.total_payout) * 100) / 100;
  if (Math.abs(d) > 1) out.push({ payee_id: l.payee_id, recorded: l.amount, calculated: c.total_payout, difference: d });
}
return { discrepancies: out };
```

46 API calls (one ledger page, then 45 calculations), one model turn, a few hundred bytes back.

## 3. Where the tokens go: a cost model

For a run with turns t = 1…T, the model processes on each turn:

```
input_t = S + D + H_t
```

- `S`: the client's system prompt (constant for a client and mode)
- `D`: tool definitions in context
- `H_t`: conversation history before turn t, including every tool result so far

Total input over a run is `Σ_t (S + D + H_t) = T·(S + D) + Σ_t H_t`.

| Term | Classic | Tool search | Code Mode |
| --- | --- | --- | --- |
| `D` | grows with endpoints N (≈ 300 B per endpoint here) | small; grows with tools actually used | constant (~1.5 KB) |
| `T` | ≈ number of API calls ÷ parallelism | same as classic | ≈ number of `execute` calls (1–3) + search |
| `H_t` growth per turn | full API results | full API results | signatures + program results |

Two consequences:

1. **`D` multiplies by `T`.** Tool-definition bloat is paid on every turn, so it hurts most on long tasks. Tool search attacks `D`.
2. **`Σ H_t` grows roughly quadratically in T** when each turn appends a result, because every later turn re-reads every earlier result. Only reducing `T` and the size of each result attacks it. Code Mode does both.

Prompt caching changes the price of re-reading (cache reads are much cheaper than fresh input or cache writes) but not the shape. That is why the benchmark reports **cost** as the headline number rather than raw token totals, which mix cheap cache reads with expensive writes.

## 4. How this repository implements them

```mermaid
flowchart TB
  subgraph Bench["bench/"]
    R["run.ts"] --> CL["claude.ts<br/>claude -p, per-arm env"]
    R --> T["tasks.ts<br/>prompts, oracle, graders"]
    REP["report.ts"] --> OUT[("results/")]
  end
  subgraph Server["src/mcp/server.ts (stdio JSON-RPC)"]
    CLS["classic: tools = endpoints"]
    CMD["codemode: search + execute"]
  end
  subgraph CodeMode["src/codemode/"]
    SR["search.ts + typegen.ts"]
    SB["sandbox.ts ⇄ sandbox-child.ts"]
  end
  subgraph API["src/api/"]
    REG["registry.ts<br/>buildSurface(N), invoke()"]
    CORE["core.ts: 20 FY2027 endpoints"]
    PAD["padding.ts: 512 enterprise endpoints"]
    VAL["validate.ts"]
  end
  subgraph Plan["src/plan/"]
    ENG["engine.ts"] --- CFG["config.ts / curves.ts / periods.ts"]
  end
  CL -- "spawns via --mcp-config" --> Server
  CLS --> REG
  CMD --> SR --> REG
  CMD --> SB --> REG
  REG --> CORE --> ENG
  REG --> PAD
  REG --> VAL
  ENG --> D[("data/fy2027.json")]
  T --> ENG
```

### 4.1 One API surface for every arm

`src/api/registry.ts` builds the surface for a given size: all 20 core endpoints, then padding endpoints in a fixed tier order (`list` and `get` for every family first, then `create`, `update`, …) until N is reached. Both server modes are built from the same `Endpoint[]`, and every call goes through `invoke()`, which validates arguments against the endpoint's JSON Schema and turns errors into values. So any difference between arms comes from the interface, not the handlers.

Padding endpoints model the rest of an enterprise ICM API (audit, users, workflows, integrations, FY2028 planning). They are callable and return deterministic data or a read-only rejection, but none of them can answer a benchmark task.

### 4.2 The MCP server

`src/mcp/server.ts` is a dependency-free implementation of the MCP stdio transport: newline-delimited JSON-RPC 2.0 with `initialize`, `notifications/initialized`, `ping`, `tools/list` and `tools/call`. It negotiates the protocol version the client asks for when it knows it. With `BENCH_LOG` set, it appends one line per tool call (tool, bytes in, bytes out, duration, API calls made inside `execute`), which is how the report knows how much data reached the model.

Classic results are returned as compact JSON, not pretty-printed, so classic is not penalised by formatting.

### 4.3 Code Mode `search`

`src/codemode/search.ts` ranks endpoints by keyword overlap with the method name, namespace, summary and parameter names. `src/codemode/typegen.ts` turns each match's JSON Schema into a TypeScript signature with doc comments, and appends the declarations of every named type the return types reference (resolved transitively). A search result therefore carries everything needed to write a correct call.

Cloudflare's server-side variant goes further: the model writes code against the API specification itself to find methods. Keyword search is simpler and was sufficient here; it is the main thing to upgrade for very large or poorly named APIs.

### 4.4 Code Mode `execute`

`src/codemode/sandbox.ts` spawns a fresh child process per execution and speaks a line-based protocol with it:

```
parent → child  {type:'run', code, maxCalls, methods}
child  → parent {type:'call', id, method, args}        (one per api.* call)
parent → child  {type:'result', id, ok, value|error}
child  → parent {type:'done', ok, value|error, logs, calls}
```

The child (`sandbox-child.ts`) builds an `api` object containing only the methods on the current surface. Each method serialises its arguments to plain JSON and posts a `call`; the parent validates and invokes the real handler, then replies. The model's code runs in a new `vm` context whose only globals are `api` and `console`. The code may be an `async () => {…}` expression or a bare function body.

Limits: 30 s wall clock (enforced by killing the process), 1,000 API calls per execution, 128 MB heap, 24 KB result (longer results are truncated with a hint to return less), 8 KB of console output.

## 5. The Code Mode sandbox and its threat model

The model's code is untrusted input. The design goal is the same as Cloudflare's bindings: **the sandbox holds no data, credentials or capabilities of its own; it can only ask the host to perform validated API calls.**

| Layer | What it does | What it does not do |
| --- | --- | --- |
| Separate process | Crash, memory or CPU abuse cannot take down the server; killed on timeout | — |
| Node permission model (`--permission`, read access to the sandbox folder only) | Blocks file writes, child processes, worker threads and native add-ons | Does not block outbound network in Node 22 |
| Empty environment (and cleared at start-up, since Windows always copies a few system variables) | No secrets or tokens reachable | — |
| `vm` context with only `api` and `console`; string code generation disabled | Keeps the program away from Node's globals by default | `vm` is **not** a security boundary: a determined program can reach the child's `process` through prototype tricks. The permission model and empty environment are what contain it, and the tests attack exactly this. |
| Host-side validation in `invoke()` | Every argument is schema-checked; unknown keys rejected | — |
| Read-only surface | Mutating endpoints return `read_only_environment` | — |

`test/api.test.ts` escapes the `vm` on purpose and asserts that file writes and child processes are still blocked and that no environment variables are visible.

**Not production grade.** For production, replace the process and `vm` with a real isolation boundary and add network egress control (see §8).

## 6. What the measurements show, mapped to the model

All figures: Claude Code 2.1.347 with Sonnet, medians of 3 runs, 60 endpoints unless stated. Full tables: [README](../README.md#results) and [results/summary.md](../results/summary.md).

**`D` (start-up cost).** Input tokens for a no-tool prompt:

| Endpoints | Classic | Tool search | Code Mode |
| ---: | ---: | ---: | ---: |
| 20 | 30,368 | 14,458 | 27,402 |
| 500 | 96,793 | 20,959 | 27,535 |

Classic's `D` grows by about 66k tokens over 480 endpoints (≈ 138 tokens each, consistent with ≈ 300 bytes per definition). Code Mode's grows by 133. Tool search is smallest because it also removes Claude Code's built-in tool definitions from `S`.

**`T` and `H_t` (data-heavy tasks).**

| Task | Turns (C / TS / CM) | KB to model (C / TS / CM) | Cost $ (C / TS / CM) |
| --- | :---: | :---: | :---: |
| T3 Aggregation | 42 / 43 / 4 | 56 / 56 / 9 | 0.264 / 0.279 / 0.090 |
| T4 Fan-out | 41 / 42 / 3 | 43 / 43 / 11 | 0.196 / 0.216 / 0.075 |
| T5 Reconciliation | 49 / 51 / 3 | 50 / 50 / 9 | 0.228 / 0.237 / 0.072 |
| T6 Deal scan + rules | 14 / 18 / 6 | 128 / 168 / 16 | 0.396 / 0.513 / 0.115 |

Tool search does not change `T` or `H_t`, so on these tasks it costs the same as classic or slightly more (its search step adds turns). Code Mode cuts `T` by an order of magnitude and the data reaching the model by 4–10×, which is where the 2.6–3.5× cost reduction and 2–3× speed-up come from.

**Small tasks.** On T1 and T2 (2–4 API calls), `T` is already small, so Code Mode's extra search and code-writing turn is pure overhead: about 1.2× the cost of classic.

## 7. Trade-offs and failure modes

| Concern | Classic / tool search | Code Mode |
| --- | --- | --- |
| Model skill required | Pick a tool, fill JSON | Write correct async JavaScript against typed signatures |
| Error recovery | Model sees each error immediately | An error ends the program; the model must read it and re-run (partial work is lost unless the program handles errors) |
| Observability | Every call is visible in the transcript | Calls happen inside the sandbox; log the program and its API calls on the host (this repo's `BENCH_LOG` records counts) |
| Latency per step | One model turn per call | Process start (about 55 ms here) + API latency; far fewer model turns |
| Result size | Unbounded unless the API paginates | Bounded by the program; enforce a cap (24 KB here) |
| Writes | Natural fit for per-action approval | Risky: a loop can issue many writes. Keep writes as typed, approved tools |
| Security surface | Server validates each call | Server validates each call **and** must contain arbitrary code |

Failure modes seen or to expect:

- **Wrong field names.** Mitigated by returning type declarations with `search`.
- **Oversized returns.** A program that returns every row defeats the purpose; the result cap and the truncation hint push the model to aggregate.
- **Pagination bugs.** Off-by-one loops are the most common logic error; `has_more` in every page makes the stop condition explicit.

In this benchmark, all 54 graded runs were correct in all three setups, so these risks did not cost accuracy at this task complexity.

## 8. Taking the pattern to production

1. **Isolation.** Run model code in a real boundary: V8 isolates (Cloudflare Workers / workerd, `isolated-vm`), Deno with permissions, or a micro-VM or container (Firecracker, gVisor). Deny network egress from the sandbox entirely; the only way out is the binding back to the host.
2. **Bindings, not credentials.** The sandbox gets an `api` object whose methods call the host. Auth tokens, row-level security and rate limits live on the host, under the end user's identity, never in the sandbox.
3. **Read-only by default.** Expose reads through Code Mode. Expose writes as separate typed tools that require approval, or as a host-side "proposed changes" queue the program can fill but not commit.
4. **Limits.** Wall-clock timeout, CPU and memory caps, maximum API calls per execution, maximum result size, maximum log size.
5. **Audit.** Store every program, every API call it made and the returned value. This is also the best debugging tool.
6. **Data protection.** Apply the same field-level access rules as the human user, and redact sensitive fields before they reach the model even inside results.
7. **Discovery at scale.** For thousands of methods, upgrade `search` (embedding search, or Cloudflare's code-over-spec approach) and keep signatures compact.

## 9. Applying it to a real ICM platform

Most ICM platforms publish a REST API, often with an OpenAPI document. The path from this repository to a real system:

1. Generate the endpoint registry from the OpenAPI document (`operationId` → method name, schemas → JSON Schema and TypeScript types). Cloudflare's `@cloudflare/codemode` package offers `openApiMcpServer` for exactly this if a Workers deployment is acceptable.
2. Start with read-only analysis endpoints: payees and hierarchy, credits, calculation results, payouts, plan metadata.
3. Put the host behind the organisation's API gateway so the agent inherits existing authentication, authorisation and logging.
4. Measure on real analyst tasks (reconciliations, at-risk lists, crediting audits) against the current tool-calling setup, using the same harness: oracle answers, cost, turns and time.

## 10. Extending the benchmark

- **Add a task:** append to `TASKS` in `bench/tasks.ts` with a prompt, an `oracle(ds, calc)` computed by the engine, and a `grade(got, want)`. Add a solvability test in `test/api.test.ts`.
- **Add an arm:** add a value to `Arm` in `bench/claude.ts` and decide its server mode and environment.
- **Try another model:** `node bench/run.ts --model opus` (any model name Claude Code accepts).
- **Change the API size:** `--tools 20,60,200,500` (20 to 532).
- **Change the plan:** edit `src/plan/`, update `docs/incentive-plan.md` and the tests, run `npm run gen`.

## 11. References

- Cloudflare, "Code Mode: the better way to use MCP" (Sept 2025) and "Code Mode: give agents an entire API in 1,000 tokens" (Feb 2026): https://blog.cloudflare.com/code-mode/ , https://blog.cloudflare.com/code-mode-mcp/
- Cloudflare Agents docs, Code Mode: https://developers.cloudflare.com/agents/tools/codemode/
- Anthropic, "Code execution with MCP": https://www.anthropic.com/engineering/code-execution-with-mcp
- Model Context Protocol specification: https://modelcontextprotocol.io
