# Changelog

## Unreleased

- Stats: `GET /api/stats` reports requests, tokens, cost and savings against an always-Opus baseline, by tier and model. Counts come from the models' own `usage` data, nothing about prompts is stored, and `POST /api/stats/reset` clears them (local callers only).
- Security: the server's own `OPENROUTER_API_KEY` is now used only for callers on the same computer. With `--host 0.0.0.0`, other computers must send their own key, or the owner sets `SMART_ROUTER_SHARE_KEY=on`. `serve` warns when it listens on a non-local address.
- Fallback: if the router picked Opus and it answers 429 or 5xx before streaming starts, the request is retried on Sonnet (`X-Smart-Router-Fallback` shows it). `SMART_ROUTER_FALLBACK=off` turns it off.
- Override: `X-Smart-Router-Force: opus|sonnet|haiku|<tier>|auto` forces a tier for one request. Unknown values are a 400.
- Rate limits: `retry-after`, `request-id` and `anthropic-ratelimit-*` / `x-ratelimit-*` headers from the model are passed back to the client.
- Routing: keyword ties now go to the more capable tier, and greeting words ("thanks", "hi") only count when nothing else matched. "thanks, now debug the error" is a coding task, not chit-chat.
- Routing: new reasoner hint words for design, migration, deadlocks, idempotency, consistency, root cause, statistics and similar analysis vocabulary.
- Fix: a hint word at the end of a sentence ("explain the statistics.") never matched, because the full stop stayed attached to it.
- Eval: 20 held-out prompts (`"set": "holdout"`, run with `--set holdout`) that were written before tuning, to catch over-fitting.
- Eval: `npm run eval` runs 100 labelled prompts through the router and reports tier spread, accuracy, under/over-routing and cost against an always-Opus baseline, with a threshold sweep (see `evals/README.md`). Works for the keyword engine and Laya.
- API: `router.classify(prompt)` returns the raw engine pick before escalation, and `escalateTier` takes optional limits so thresholds can be tuned.
- Routing: a pick now moves up a tier when the prompt looks harder than its keywords say. Long or code-heavy "chit-chat" goes from `micro` to `general`; very complex prompts go to `reasoner`; low confidence (below 60%, when the engine really saw something) moves up one tier. `SMART_ROUTER_ESCALATE=off` turns this off.
- Routing: the keyword engine knows more architecture, security and web-development words, and pasted code blocks raise the complexity score.
- Fix: tools with no session id no longer share one memory just because they run on the same computer. The fallback session is now address + login (hashed) + tool name.
- Fix: closing the client (Ctrl+C, closed editor, closed dashboard tab) now cancels the request to the model, so it stops generating and billing for an answer nobody reads. Unfinished answers are not saved to memory.
- Security: updated `body-parser` and `qs` to clear two `npm audit` findings (denial of service).
- New proxy endpoints for coding tools: `POST /v1/chat/completions` (OpenAI), `POST /v1/messages` (Anthropic / Claude Code), `GET /v1/models`.
- Claude Code uses its own login by default: only the model changes (Haiku / Sonnet / Opus per tier). No extra key.
- OpenAI-format requests are routed to a tier, then forwarded to OpenRouter with streaming.
- Conversation memory, on by default with no setup: when Smart Router switches models mid-conversation, the new model is handed the earlier turns. Long conversations are kept within `SMART_ROUTER_MEMORY_TOKENS` (default 2000) by a running summary that the micro-tier model writes in the background. `SMART_ROUTER_MEMORY=off` turns it off; `OMNIROUTE_URL` optionally stores it in an OmniRoute server.
- Fix: Claude Code prompts routed to Haiku failed with `max_tokens: 128000 > 64000` when Claude Code was set to Opus. Requests are now adjusted to fit Haiku (output cap, thinking, effort, system messages), and long conversations skip Haiku.
- Fix: short Claude Code prompts like "hey" went to Sonnet instead of Haiku. Claude Code's `<system-reminder>` context is no longer routed as part of the prompt, and pasted images and thinking signatures no longer make a chat look too long for Haiku.
- Laya is no longer installed with the package. Install size drops from ~300 MB to ~5 MB. `smart-router download` installs it on demand.

## 1.0.0

- New `smart-router` command: `route`, `run`, `serve`, `models`, `download`, `doctor`, `version`.
- Install with npm, npx, pnpm, yarn, bun, pipx, pip or uv.
- Two routing engines: Laya (AI model) and keyword (offline, no download).
- The Laya model (~1.7 GB) is downloaded only when you ask for it, once per computer.
- Detects your installed Ollama models.
- Removed EverOS and Floci.
