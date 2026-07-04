# Cursor Cost Estimator

A status-bar extension for [Cursor](https://cursor.com) that estimates what your
AI chat is costing you, entirely from Cursor's local state — **no login, API
key, or account required**.

The status bar shows:

- **A pre-send lower bound** — roughly what the next message will cost at
  minimum, e.g. `$(flame) ≥ $0.02`.
- **A running conversation total** — accumulated across turns, e.g.
  `$(flame) ≥ $0.02 · Σ $2.34`.

Hover the item for a full breakdown: the cached-vs-fresh token split, cache
warm/cold state, the model's per-million-token rates, the last turn's cost, and
(when Cursor records it locally) Cursor's own cost tally for the chat.

## How it works

Cursor stores rich per-conversation data in a local SQLite database
(`state.vscdb`). This extension opens that file **read-only** and, on a short
timer, reads:

- `promptContextUsageTree` — Cursor's own token breakdown of the prompt,
  including the normally hidden system prompt, tool definitions, MCP, rules, and
  conversation history. This is the basis for the token count, so we don't have
  to guess the invisible overhead.
- `modelConfig` — the selected model, max mode, and context size.
- the ordered `conversation` bubbles — to detect when a turn completes and to
  size the assistant's output.

Costs come from a local pricing table (`src/pricing/models.ts`) based on
[Cursor's published rates](https://cursor.com/docs/models-and-pricing). Prompt
caching is **modeled** from timing (Anthropic's 5-minute cache TTL, cache reads
at 0.1× and writes at 1.25× base input), because the cache read/write split is
not stored locally.

### What's exact vs. estimated

- Input/context tokens: read directly from Cursor (high fidelity).
- Output tokens: counted locally with a tokenizer (approximate for Claude/Gemini).
- Cache hits and multi-request agent turns: **modeled, not measured** — treat
  the totals as estimates. In particular, turns sent after a long pause are
  priced as a full cache rewrite, which can overestimate if Cursor kept the
  cache warm.

The pre-send number is a genuine **lower bound**: it prices a single request's
input only and ignores output and tool-call round-trips, so a real turn always
costs at least that much. All figures are **list-price** estimates; what you're
actually billed depends on your plan's included usage.

## Requirements

- Cursor (this reads Cursor-specific state; it does nothing in plain VS Code).
- Uses Cursor's bundled `@vscode/sqlite3`, so there are no native modules to build.

## Install

### From a VSIX

1. Download `cursor-cost-estimator.vsix` from the Releases page (or build it, below).
2. In Cursor: Command Palette → `Extensions: Install from VSIX...` → pick the file.
3. Reload. The estimate appears at the bottom-right of the status bar.

### Build it yourself

```bash
npm install
npm run compile        # typecheck + bundle
npm run package        # produces cursor-cost-estimator.vsix (needs Node 20+ for vsce)
```

## Development

```bash
npm install
npm run deploy    # typecheck + bundle + package + install into Cursor (one shot)
```

Then run `Developer: Reload Window` in Cursor to load the new build. Other scripts:

- `npm run watch` — rebuild on change.
- `npm run typecheck` — types only.
- `npm run package` — build the `.vsix` (works on Node 18+; a shim handles the
  `vsce` Node-20 requirement automatically).

### Releasing

CI attaches the `.vsix` to a GitHub release when you push a version tag:

```bash
npm version patch     # bumps package.json + creates a git tag
git push --follow-tags
```

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `cursorCostEstimator.pollIntervalMs` | `2000` | How often (ms) to poll Cursor's state. |
| `cursorCostEstimator.includeTeamsTokenRate` | `false` | Add the Teams `$0.25/M` Cursor Token Rate on top of API pricing. |

## Commands

- **Cost Estimator: Reset Active Conversation Total** — zero the running total for the current chat.
- **Cost Estimator: Show Cost Details** — open the log output channel.

## Limitations

- **The active chat follows interaction, not focus.** Cursor doesn't persist the
  currently-viewed chat tab to disk in real time, so the numbers update when you
  send in a chat — not the instant you switch tabs.
- **The conversation total counts only turns since the extension was installed**
  (it doesn't retro-price earlier history).
- Cache hits and agent-turn round-trips are modeled, so totals are approximate.
- Auto mode is not handled (no per-model attribution) and non-Anthropic cache
  behavior is approximated conservatively.
- Reads undocumented Cursor storage; a Cursor update may change the schema and
  temporarily break estimates.

## License

MIT
