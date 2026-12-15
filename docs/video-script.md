# Video script: Code Mode vs MCP explained

A 5–5.5 minute explainer, about 800 spoken words at 150 words a minute, timed to the six animated scenes of the companion video (30 / 60 / 45 / 75 / 75 / 45 seconds). Every number comes from this repository's results; the fact check at the end maps each claim to its source.

## 1. Hook (0:00–0:30)

**On screen:** Two setups side by side. Setup A sends 51 packets to the API; Setup B sends 3.

> I gave the same AI agent the same job three different ways: reconcile a payroll ledger against an incentive plan for 46 sales reps. Same model, same API, same data. One way took 51 round trips through the model. Another took three. Same answer, under a third of the cost, and nearly four times faster.
>
> The difference wasn't the model. It was how the agent was connected to the API. In the next five minutes I'll show you the three architectures, what I measured, and when each one actually wins.

## 2. How agents call tools today: classic MCP (0:30–1:30)

**On screen:** Model on the left, MCP server with 60 tools on the right, a context bar filling up turn by turn.

> MCP, the Model Context Protocol, is now the standard way to plug an AI agent into business systems. The usual pattern is simple: every API endpoint becomes a tool. Get a payee. List deals. Get a calculation.
>
> Before the agent does anything, the description of every one of those tools is loaded into the model's context. Then the agent works in a loop: the model picks a tool, the server runs it, the full result comes back into the context, and the model decides what to do next. One call, one round trip.
>
> For a quick lookup, that's perfect. Ask for one rep's manager, and it's done in two calls. But enterprise APIs aren't small, and real questions aren't one lookup.

## 3. The two kinds of bloat (1:30–2:15)

**On screen:** Left, start-up tokens growing with API size. Right, blocks stacking up as turns accumulate.

> This creates two separate problems, and it's worth keeping them apart.
>
> The first is tool-definition bloat. It grows with the size of the API. In my test, going from 20 endpoints to 500 added about 66,000 tokens to every single conversation, before the agent did any work.
>
> The second is data bloat. It grows with the size of the task. If the agent has to add up credits for 40 reps, every one of those results flows through the model, one turn at a time, even though the model only needs the total. My reconciliation task took 51 turns that way.
>
> Most fixes you'll hear about solve the first problem. Very few solve the second.

## 4. Tool search and Code Mode (2:15–3:30)

**On screen:** Tool search loading two tools on demand. Then Code Mode: `search` and `execute`, a program typed into an editor, 46 API calls bursting inside a sandbox, one small result returning.

> Fix number one is tool search, which Claude Code has built in. Instead of loading every tool description up front, it loads them only when the model asks. Start-up cost drops a lot: it was the smallest of the three in my test. But once the agent starts working, every raw result still flows through the model.
>
> Fix number two is Code Mode, a pattern described by Cloudflare and by Anthropic. The agent gets just two tools. Search finds the API methods it needs, with typed signatures. Execute runs a small program the model writes, inside a sandbox.
>
> So instead of forty separate calls, the model writes one loop: fetch every rep, fetch their credits, add them up by region, return four numbers. The sandbox makes the forty calls. The model only sees the answer.
>
> The sandbox never holds credentials or data of its own. Every API call is passed back to the host, which validates it and runs the real handler. In my version it's a locked-down process with no file writes, no environment variables and a time limit.

## 5. The benchmark and results (3:30–4:45)

**On screen:** Test design tiles, the lookup chart, the data-heavy cost chart, then turns and data volumes.

> To test this fairly, I built a mock incentive-compensation API for a fictional company, with a real sales incentive plan behind it: quotas, splits, clawbacks, accelerators. Same API, same data, same prompts, same model for all three setups. Six tasks, three runs each, and every answer checked against a reference engine. All 54 runs got the right answer.
>
> On simple lookups, there was no winner. Plain tool calls were actually about 20% cheaper, because Code Mode spends a turn writing code it doesn't really need.
>
> On data-heavy work it was a different story. Aggregation, fan-out across 40 reps, payroll reconciliation, scanning every deal for bonus rules: Code Mode cost 2.6 to 3.5 times less than the cheapest alternative, and finished 2 to 3 times faster. The ranges didn't even overlap: Code Mode's worst run was cheaper than the other setups' best.
>
> The reason is the turn count. Three to six model turns instead of 14 to 51, and 9 to 16 kilobytes reaching the model instead of up to 168.

## 6. When to use which, and close (4:45–5:30)

**On screen:** The decision table, incentive-compensation use cases, then the repository URL.

> So here's the rule I'd take away. Don't ask how many endpoints your API has. Ask how many records the task has to read.
>
> One or two lookups: plain tool calls. A huge API with simple tasks: tool search or Code Mode both help. Anything that aggregates, reconciles or scans: Code Mode, by a wide margin. And for writes to a system of record, I'd still use typed tools with approval, which I didn't test here.
>
> In incentive compensation, that second group is most of the analysis work: reconciliations, at-risk lists, crediting audits, bonus eligibility. That's where this pattern pays off.
>
> Everything is open: the plan, the code, the raw results, and a one-command benchmark you can run on your own machine. The link is below. If you run it on another model, I'd love to see your numbers.

## Fact check

| Claim | Source |
| --- | --- |
| 51 turns vs 3 on reconciliation | T5 median turns: tool search 51, Code Mode 3 |
| Under a third of the cost, nearly 4× faster | T5: $0.072 vs $0.228–0.237; 8 s vs 27–30 s |
| +66,000 tokens from 20 to 500 endpoints | Sweep: 30,368 → 96,793 input tokens |
| 2.6–3.5× cheaper, 2–3× faster | T3–T6 medians, `results/summary.md` |
| About 20% cheaper on lookups | T1, T2: classic vs Code Mode |
| 54 of 54 correct | All graded runs in `results/runs-fy2027.jsonl` |
| 46 API calls in the sandbox | One ledger page + 45 Q3 calculations |
