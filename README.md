# THARIN AI — Hybrid Web Search

THARIN AI is a static progressive web app backed by a single Cloudflare Worker. It includes a web search system:

- **On-demand web search** — in automatic mode, DeepSeek can choose to search when a normal text chat needs external information. Other chat routes use the existing automatic search policy.
- **Calculator** — DeepSeek can select a bounded arithmetic calculator in normal text chat. It supports `+`, `-`, `*`, `/`, `%`, `^`, and parentheses using JavaScript floating-point arithmetic; it does not execute code.
- **Source analysis** — retrieved sources are passed to the AI model as untrusted evidence. The model is instructed to analyse them, cite claims with `[n]`, and never invent a source.
- **DeepSeek-primary mode** — daily chat uses the configured DeepSeek key first, with Cloudflare Workers AI as the account-owned fallback. Set `WORKERS_AI_ONLY = "true"` to ignore all external chat keys.
- **Answer without DeepSeek** — Tavily can generate its own grounded answer from the search results. It is used when no chat model key is configured or every chat provider fails, so deleting `DEEPSEEK_API_KEY` does not break answers.
- **Grounded answers** — coding-agent and connector chat requests also include search evidence when their search policy selects it.
- **Visible sources** — answers show numbered citations and compact, expandable source chips with title, domain, and a clickable URL.
- **Generative UI architecture** — architecture requests produce a fenced `ui-architecture` JSON block that the chat UI renders as interactive, styled cards instead of raw JSON.
- **Dedicated programming assistant** — JavaScript, TypeScript, Python, HTML, CSS, React, SQL, Node.js, and Cloudflare Workers support, including complete runnable code, debugging, refactoring, reviews, security checks, unit tests, and deployment guidance. It never claims code ran without confirmation.
- **Human-style assistant brain** — a shared instruction layer covers reasoning, conversation memory, grounded knowledge, web search, mathematics, coding, natural Khmer, and silent self-evaluation before answering. Searches do not train the model; they only supply current evidence.
- **Message actions** — copy any assistant answer or edit and resend a previous question from the chat bubble.
- **Desktop website preview** — preview HTML and client-side React answers in a sandboxed browser frame at least 1280px wide.
- **Automatic structure diagrams** — roadmap, plan, workflow, breakdown, and similar structured answers become architecture cards automatically, even without an explicit diagram request.
- **Local chat memory** — chats and messages are stored on the user's device with IndexedDB and can be exported as a backup.
- **Autonomous agent workspace** — complex build requests create a structured, editable plan with verified task progress, an activity log, pause/resume controls, and persistent project state. An optional local bridge can execute approved workspace tools; anything not actually connected is marked blocked, and no execution or progress is simulated.
- **Image generation unchanged** — image creation prompts continue to use the existing image-generation service.

Web search does **not** train or modify the underlying AI model. Model integration remains separate from search orchestration.

For the separate opt-in Khmer fine-tuning pipeline, review gates, GPU setup, evaluation and first-run instructions, see [training/README.md](training/README.md).

## Repository layout

| Path | Purpose |
| --- | --- |
| `index.html`, `script.js`, `style.css`, `sw.js`, `manifest.json` | Static PWA and chat UI |
| `worker.js` | Cloudflare Worker: routing, chat/model calls, images, connectors, Telegram/PPTX, search integration |
| `calculator.js` | Bounded arithmetic expression parser for the Worker |
| `web-search/policy.js` | Search planning and query generation; preserves the original language |
| `web-search/adapters.js` | Configurable provider adapters (Tavily, Brave, Google Custom Search) |
| `web-search/evidence.js` | robots.txt checks, safe page excerpts, untrusted-content sanitation |
| `web-search/orchestrator.js` | Search flow, rate limiting, result limits, SSE events |
| `web-search/citations.js` | Browser-safe citation rendering |
| `ui-architecture.js` | Pure parser/renderer for Generative UI architecture diagrams |
| `code-preview.js`, `react-preview.js` | Sandboxed website preview and in-browser React bundling |
| `prompt-instructions.js` | Shared frontend/Worker system-prompt instructions for programming, architecture, and agent tasks |
| `agent-core.js` | Pure plan validation, verified progress calculation, task results, and completion reports |
| `agent-bridge-protocol.js` | Shared browser/bridge tool ids, approval rules, command policy, and result normalization |
| `agent-bridge-server.js` | Optional localhost-only execution bridge with path, command, and approval enforcement |
| `pages-dist/` | Clean static deployment folder for Cloudflare Pages |
| `tests/` | Node built-in tests |
| `migrations/0001_connectors.sql` | Existing connector tables |
| `package.json` | Test-only manifest (`npm test`); it does not affect the deployed Worker |

## Request contract

The chat endpoint is `POST /v1/chat/completions`.

```json
{
  "requestClass": "chat",
  "messages": [{ "role": "user", "content": "What is the news today?" }]
}
```

- `webSearch` accepts `auto`, `on`, `off`, or `always`; when omitted, `SEARCH_DEFAULT_MODE` is used (default `auto`).
- In `auto`, normal text chat offers DeepSeek web search and calculator tools when DeepSeek is the configured primary provider and Workers AI-only mode is disabled. At most one model-selected tool request is accepted per answer (the search pipeline may split a search into multiple queries). An answer without a tool is returned as one SSE text chunk; an answer after a tool streams after its result. With `webSearch: "off"`, only the calculator is offered.
- If tool selection fails, the Worker logs the failure and uses its existing rule-based search policy. Coding-agent, connector, named-provider, and attachment requests also use that policy rather than the DeepSeek search tool.
- `on` and `always` search every non-empty request; `off` disables search. `useWebSearch` and `forceWebSearch` do not control this mode.
- Empty questions do not trigger a search.

SSE responses may include these events before answer tokens:

```json
{"type":"web_search_status","status":"complete","sourceCount":3,"message":""}
{"type":"web_search_results","sources":[{"id":1,"title":"...","url":"https://...","domain":"...","snippet":"..."}]}
```

When search fails, a `web_search_status` event with `status: "error"` and a code such as `SEARCH_NOT_CONFIGURED`, `SEARCH_RATE_LIMITED`, `SEARCH_TIMEOUT`, or `SEARCH_FAILED` is sent with an empty source list. The UI shows a clear bilingual message.

## Generative UI architecture diagrams

When the user asks for an architecture, system design, flowchart, or component diagram, both the frontend and Worker system prompts ask the model to emit one fenced block tagged `ui-architecture`. The frontend parses the JSON, validates it, and renders interactive cards; invalid or unsafe payloads fall back to a normal code block.

```json
{
  "layers": [
    {
      "type": "card",
      "variant": "primary",
      "title": "System Name",
      "subtitle": "Tagline or description",
      "items": ["Feature 1", "Feature 2", "Feature 3"]
    },
    {
      "type": "grid",
      "columns": 2,
      "cards": [
        { "title": "Module A", "subtitle": "Short description" },
        { "title": "Module B", "subtitle": "Short description" }
      ]
    }
  ]
}
```

Supported card variants are `primary`, `muted`, `accent`, and `outline`. Grid `columns` accepts `1`–`4`. Cards can be clicked or focused to highlight them, and the diagram header has a **Copy JSON** button. Normal fenced code blocks keep their existing syntax coloring.

## Programming assistant

Both the browser chat prompt and the Worker prompt include the same programming-assistant instructions from `prompt-instructions.js`:

- Languages/platforms: JavaScript, TypeScript, Python, HTML, CSS, React, SQL, Node.js, and Cloudflare Workers.
- Capabilities: generate complete code, explain code, debug errors, refactor existing code, review source files, generate project structures, identify security problems, write unit tests, and explain deployment instructions.
- Coding workflow: understand requirements and clarify material ambiguity; plan multi-step work proportionally; inspect the workspace before editing; implement in focused steps; test the requested behavior; review relevant quality concerns; and report results, instructions, and limitations. Multi-step coding replies show a `Plan` checklist and a `Completed` checklist, while clearly identifying unfinished work and checks that were not run.
- Website creation starts with a short discovery conversation when the brief is incomplete: establish the purpose, audience, pages/features, and visual direction; research and compare relevant templates using supplied web evidence; and get the user's agreement before a substantial unspecified design choice. Avoid unnecessary questions and proceed once the brief or direction is clear.
- Code output uses complete runnable examples where possible, explicit `### File: path/filename.ext` headers, dependencies, configuration, and run commands.
- The assistant must never claim code was executed, tests passed, or a deployment succeeded unless an execution environment confirms it.

## Autonomous agent workspace

Complex build, implement, migrate, debug, and deploy requests can produce a fenced `agent-plan` JSON block. The chat UI hides that block from normal reading, stores a normalized plan in IndexedDB, and shows an **Agent workspace** from the topbar button.

The workspace shows:

- verified completion percentage calculated only from tasks with real tool evidence
- project overview, phases, task checklist, and acceptance criteria
- current task, pending/failed/blocked counts, and recent activity
- files and tests actually reported by connected tools
- a completion report that only says complete when every task is verified
- pause, resume, stop, single-step, and auto-run controls

Browser tools include `chat`, `webSearch`, `readDocument`, and `exportBackup`. Previews open only when the user clicks **Preview website**; agent preview tasks are blocked and are not automatically completed by that click. The deployed Pages/Worker build stays browser-only and honestly marks file/terminal tasks as blocked. Uploaded document text is included in chat messages; it is not a separate DeepSeek tool call.

### Local agent bridge

Phase 2 adds an opt-in bridge that really executes workspace tools on your computer:

```bash
cd "D:\TharinAi Source"
npm run bridge -- --root "D:\TharinAi Source"
```

The bridge prints a token and listens only on `http://127.0.0.1:8787`. Open that address in the same browser, go to **Settings → Local Agent Bridge**, enter the printed token, and connect. The bridge also serves `pages-dist/`, so opening its URL gives you the local app with full execution access. The token is stored only in that browser's `localStorage` and is never sent to Cloudflare.

Connected bridge tools are `readFile`, `writeFile`, `listDirectory`, `runCommand`, `installDependency`, `runTests`, and `git`. The bridge:

- confines all paths to the `--root` directory and rejects `..` traversal
- rejects shell chaining, redirects, command substitution, and destructive patterns
- blocks remote git operations and force/reset/clean commands
- asks for confirmation for every bridge action, including reads and tests; results can be sent to the configured AI provider
- requires a separate, single-use approval token for writes, commands, installs, and git
- verifies writes by reading the file back and records only real tool output as evidence
- kills running commands when the agent is stopped or the browser disconnects

Database changes, spending, production deploys, and other irreversible external actions remain disconnected and blocked by design. A plan cannot mark them complete.

For a fixed token across restarts, set `THARIN_BRIDGE_TOKEN` in your shell or pass `--token`. Do not put the token in `wrangler.toml`, source files, or the deployed site.

Project state is stored in the IndexedDB `agentProjects` store (`DB_VERSION = 3`). Backups are version 3 and still import version 1 and 2 backups. The service worker cache is `lambda-v37` and pre-caches the agent modules.

## Chat actions and local memory

- The sidebar stays visible on desktop. On mobile, use the menu button to open or close it.
- Hover an assistant answer and use **Copy answer** to copy the exact response text. On touch devices the action is always visible.
- On desktop, completed answers containing HTML or JSX/TSX have a **Preview website** button, including when ZIP downloads are disabled. The preview uses files from that answer only. React builds support one HTML module entry or conventional `src/main.jsx`, `src/main.tsx`, `src/index.jsx`, `src/index.tsx`, `App.jsx`, or `App.tsx` files, local JavaScript/TypeScript and CSS imports, and the React and React DOM packages only. Other packages, missing files, external assets, API requests, and server-side features are not supported; build errors are displayed in the preview.
- React builds download the pinned esbuild-wasm tool from unpkg and React packages from esm.sh. These services receive the package/version requests, not the project source. The tool is integrity checked, and generated code runs in an isolated sandbox without access to the app's origin. An internet connection is required for React builds.
- Hover a user question and use **Edit question** to change it. Saving truncates that question's old response and regenerates from the edited text.
- Roadmap/plan/structure answers are detected from the prompt and answer headings; `ui-architecture.js` builds diagram layers automatically when the model does not emit an explicit `ui-architecture` block.
- Chat history is persisted in IndexedDB on the current device. The Settings panel shows **Chat Memory — On device**, and **Export backup** exports the local data.
- Uploaded documents are read in the browser. PDF, DOCX, RTF, and text/code files are supported up to 25 MB, with up to 250,000 extracted characters per document.
- Type math symbols and formulas directly in the composer. Assistant formulas written in LaTeX delimiters render with KaTeX; when the library is unavailable, the original formula text remains visible.
- PDF extraction reads up to 100 pages of selectable text, not scanned images. PDF.js and KaTeX are loaded from cdnjs and require a network connection.
- Extracted document text is stored once in a local `documents` library and referenced by chat messages, so the same file is not duplicated in every answer.
- Settings include a storage meter, **Free old image storage**, Smart Storage, and a Save Generated Images switch. If browser storage fills, Smart Storage removes old generated images first while keeping chat text and prompts.

## Setup

### 1. Install Wrangler

The Worker now uses ES module imports from `web-search/`, so deploy with Wrangler rather than pasting `worker.js` into the Dashboard editor.

```bash
npm install -g wrangler
wrangler login
cp wrangler.example.toml wrangler.toml
```

Edit `wrangler.toml` with your Worker name and account details, then deploy the Worker:

```bash
wrangler deploy
```

### 2. Deploy the frontend to Cloudflare Pages

The browser UI is a separate static deployment. `pages-dist/` contains only the public files needed by the PWA: HTML, CSS, frontend JavaScript, `web-search/` browser modules, images, manifest, service worker, and `_headers`.

```bash
npx wrangler pages deploy pages-dist --project-name tharinai
```

This publishes to `https://tharinai.pages.dev`. The frontend continues to call the Worker URL configured in `script.js` (`WORKER_BASE_URL`), so update that constant if your Worker URL changes.

### 3. Configure secrets

Set provider keys as Worker secrets, never in frontend code. The Worker accepts both underscore names and the hyphenated names currently used in the Cloudflare Dashboard (`BRAVE-API-KEY` → `BRAVE_API_KEY`, `SEARCH-TIMEOUT-MS` → `SEARCH_TIMEOUT_MS`, etc.). Both spellings work without changing any secret values.

```bash
wrangler secret put BRAVE_API_KEY
# or, for Google Custom Search:
wrangler secret put GOOGLE_CSE_API_KEY
wrangler secret put GOOGLE_CSE_CX
```

Chat model selection:
- `PRIMARY_CHAT_PROVIDER = "deepseek"` makes `DEEPSEEK_API_KEY` the first provider for daily chat, coding help, Telegram chat, and presentation planning.
- `WORKERS_AI_ONLY = "false"` keeps the fallback chain enabled. If DeepSeek fails, the Worker uses Workers AI, then OpenAI/Groq/Gemini/GitHub Models if configured, then Tavily's grounded search answer.
- Workers AI uses the `[ai] binding = "AI"` block in `wrangler.toml`; no separate AI API key is needed. Models tried in order are `@cf/meta/llama-4-scout-17b-16e-instruct`, `@cf/meta/llama-3.3-70b-instruct-fp8-fast`, and `@cf/meta/llama-3.1-8b-instruct-fast`. Override the preferred model with `WORKERS_AI_MODEL`.
- Connector chat requires Cloudflare Access authentication and an explicitly connected account. With DeepSeek as the primary provider, it uses DeepSeek's read-only connector tool loop; Workers AI remains the fallback. Configure `APP_ORIGIN` for credentialed cross-origin browser requests.
- To return to no-external-key mode, set `WORKERS_AI_ONLY = "true"`. DeepSeek and all other external chat keys will then be ignored.
- Image prompts use OpenAI/Gemini/Pollinations when available; `PEXELS_API_KEY` provides a stock-photo fallback.
- `TELEGRAM_TOKEN` continues to power the Telegram bot.
- `DESMOS_API_KEY` and `YOUTUBE_API_KEY` are accepted by the normalization layer but are not used by the current chat flow.

### 4. Environment variables

| Name | Default | Purpose |
| --- | --- | --- |
| `SEARCH_PROVIDER` | `tavily` | `tavily`, `brave`, or `google-cse` (explicit value wins) |
| `SEARCH_DEFAULT_MODE` | `auto` | Search mode when the request does not set `webSearch` |
| `TAVILY_API_KEY` | — | Tavily API key (secret); free tier includes 1,000 credits/month |
| `SEARCH_ANSWER_MODE` | `basic` | Tavily answer mode: `off`, `basic`, or `advanced` |
| `SEARCH_TAVILY_DEPTH` | `basic` | Tavily search depth: `basic` (1 credit), `fast`, `ultra-fast`, `advanced` (2 credits) |
| `BRAVE_API_KEY` | — | Brave Search API key (secret) |
| `GOOGLE_CSE_API_KEY` / `GOOGLE_CSE_CX` | — | Google Custom Search credentials (secret/key + engine ID) |
| `AI` binding | — | Cloudflare Workers AI binding; no separate secret required |
| `WORKERS_AI_ONLY` | `false` | When true, external AI-company chat keys are ignored |
| `PRIMARY_CHAT_PROVIDER` | `deepseek` | Primary chat provider for daily conversation |
| `WORKERS_AI_MODEL` | `@cf/meta/llama-4-scout-17b-16e-instruct` | Preferred Workers AI chat model id |
| `GROQ_API_KEY` / `GROQ_MODEL` | — | Free-tier chat fallback; default model `llama-3.3-70b-versatile` (secret) |
| `GEMINI_API_KEY` / `GEMINI_MODEL` | — | Free-tier chat fallback; default model `gemini-2.0-flash` (secret) |
| `SEARCH_MAX_RESULTS` | `5` | Maximum sources per answer (1–10) |
| `SEARCH_MAX_QUERIES` | `3` | Maximum queries per request (1–5) |
| `SEARCH_TIMEOUT_MS` | `6000` | Provider timeout (1000–12000) |
| `SEARCH_PAGE_FETCHES` | `2` | Maximum pages to fetch for excerpts (0 disables) |
| `SEARCH_EXCERPT_CHARS` | `900` | Characters kept per page excerpt |
| `SEARCH_RATE_LIMIT` | `12` | Requests per client per window |
| `SEARCH_RATE_WINDOW_MS` | `60000` | Rate-limit window (10s–1h) |
| `SEARCH_RATE_KV` | — | Optional KV namespace binding for shared rate limits |
| `APP_ORIGIN` | — | Existing CORS origin setting |

Rate limiting uses `SEARCH_RATE_KV` when bound; otherwise it uses a best-effort per-isolate memory bucket. For production, bind a KV namespace.

Workers AI includes a daily free neuron allocation on the Workers Free plan; heavier usage requires the Workers Paid plan. It is still a hosted inference service, but it does not require a separate AI-company API key.

## Safety and compliance

- Provider results are filtered to public HTTPS URLs; private/local addresses are discarded.
- Page excerpts are fetched only after checking `robots.txt`, page content type, and `X-Robots-Tag`. Only short excerpts are used, not full article copies.
- All retrieved text is sanitized and labelled as untrusted data. Prompt-injection-like phrases are neutralized before being shown to the model.
- Citations are rendered only for source IDs actually returned by the backend. Unknown `[n]` markers remain plain text.
- The frontend never receives provider API keys.

## Tests

```bash
npm test
```

Coverage includes model-selected search, search modes, hyphenated Cloudflare key normalization, provider fallbacks, language-preserving queries, citation rendering, rate limits, worker SSE events, agent planning, and local bridge execution. Some older search tests still assume the previous always-on default.

## Existing functionality

The existing chat providers, image generation, connector OAuth flow, Telegram webhook, and PowerPoint generation code remain in `worker.js`. The service-worker cache is `lambda-v37` so returning users receive the updated UI.
