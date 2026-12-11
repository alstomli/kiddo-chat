# Bounded web search agent (disabled by default)

The Go chat gateway owns a request-local tool loop. It asks the selected model
whether to call `search_web({query})` or `read_page({sourceId})`, executes those
tools through a replaceable `WebProvider`, and streams a separate final answer.
The first provider is Tavily. No database, page cache, raw page logging, or
production provisioning is added. Search queries and selected page URLs are
sent to Tavily; snippets and extracted text are sent to the private model.

## Capability gate and compatibility status

The 4-bit model, alias `qwen-4bit` with the `qwen3_xml` parser, was verified against
the Pod's private vLLM API and has web search enabled on the live Pod; see its
[runtime snapshot](../deployments/qwen-4bit/CURRENT.md). **Any other model, chat
template or tool parser is untested: keep web search disabled for it until
controlled serving verification succeeds.** Local HTTP fixtures verify the OpenAI
wire contract, not model quality or actual parser compatibility.

Enable only after verifying the exact served alias with:

- `CHAT_WEB_SEARCH_ENABLED=true` (default false)
- `TAVILY_API_KEY` on the gateway server only
- `CHAT_WEB_SEARCH_MODEL_VERIFIED=true` (default false)
- `CHAT_WEB_SEARCH_VERIFIED_MODEL` equal to the exact selected served alias
- `CHAT_WEB_SEARCH_TOOL_PARSER` equal to the parser verified with that alias
- `CHAT_GATEWAY_IMPLEMENTATION=go` (the existing default)

The launcher adds `--enable-auto-tool-choice` and the explicitly selected
`--tool-call-parser` when `CHAT_WEB_SEARCH_TOOL_PARSER` is nonempty. This permits
private parser/API verification with `CHAT_WEB_SEARCH_ENABLED=false` and
`CHAT_WEB_SEARCH_MODEL_VERIFIED=false`; gateway health still reports disabled
and chat cannot execute search. Only enable the gateway and set verification
flags after the exact alias passes the checks below. Keep the provider key on
the server. If applying configuration resets the container, allow for model
reload rather than advertising readiness before verification is complete.
The launcher never guesses a parser from a Qwen model name. The gateway gates
the served alias on its own verification match. Image generation reuses the same
parser setting and offers `generate_image` in the final answer call, never to the planner; see
[IMAGE-PROMPT.md](IMAGE-PROMPT.md).

The existing manual deployment workflow has explicit `web_search_action`
choices: `keep` (default, preserves all current web settings), `stage`,
`enable-base`, and `disable`. Web actions target only the
4-bit Pod with its single `qwen-4bit` alias and Go gateway. Store
`TAVILY_API_KEY` as an encrypted secret in the GitHub production deployment
environment, never a frontend variable. Staging merges the key and allowlisted
`qwen3_xml` parser into the complete existing Pod environment, keeping gateway
search and verification false. Verify the exact private API before selecting an
enable action and supplying its matching `verified_model_alias` assertion.
Only that alias becomes available. Disable clears enablement/verification while
retaining the private parser and server key. All actions retain ordinary-chat
smoke checks and restore both prior image and complete environment on failure.
No action starts a stopped Pod or changes account quotas, model, ports or disks.

Compatibility verification must cover non-streaming automatic tool selection,
a named forced `search_web` call, `read_page` with an assistant/tool round trip,
`parallel_tool_calls:false`, exact tokenizer support for messages **and tools**,
`/tokenize` prompt counting, and final SSE content with tools omitted. Non-stream
responses must expose `usage.completion_tokens` including all generated tokens
(including reasoning, if serving semantics include it). Planning rejects missing
or impossible usage. Every call explicitly keeps the existing gateway's
`enable_thinking:false` setting; reasoning-mode changes need separate validation.

Use the exact vLLM image, tokenizer/template revision and model intended
for rollout. Verify malformed calls, provider failure, empty results, context
exhaustion, output caps, stop/disconnect and queue cancellation. Record evidence
before setting verification flags. Verification is an operator assertion, not a
runtime proof: health does not make paid search or production generation probes.

The deployed Qwen template accepts a system message only at the start. Final
synthesis therefore updates that initial system instruction and preserves all
assistant/tool turns. Verification against vLLM 0.32.0 confirmed that exact
gateway tool schemas increase tokenizer counts, JSON-string function arguments
are normalized for the assistant/tool template, and later system messages fail.
Its named function choice returns a complete structured tool call with finish
reason `stop`; the gateway accepts either `stop` or `tool_calls` only with one
well-formed, allowlisted structured call and strictly valid arguments. A `length`
finish, multiple calls, malformed arguments or raw text never authorize a tool.

## API version 1

An authenticated `GET /health` adds `webSearchVersion:1`,
`webSearchAvailable:boolean`, and `webSearch:{provider:"tavily",reason,limits}`.
Reasons are `disabled`, `missing_key`, `unverified_model`, or `ready`.
The health capability describes the served alias. `webSearch.models` contains one
entry, `{model,available,reason}`, for that alias.

Requests may include `webSearch:{version:1,mode:"off"|"auto"|"required"}`.
The companion chat frontend now automatically submits `auto` for eligible text;
there is no semantic router or search toggle. The native model decides from the
request and conversation whether to search, answer directly, or clarify. The
system policy honors explicit browse/do-not-browse instructions, searches for
current facts and external verification, and keeps stable knowledge and
supplied-text tasks direct. A request-scoped UTC date stays in both planner and
final system messages. Planners receive a short READY handoff instruction;
final synthesis removes that phase instruction while retaining policy and date.
When image generation is ready, the final call also carries the image instructions
and offers `generate_image`; its directive then says only the web tools are finished.
A rejected `generate_image` call, or a short final answer that announces a drawing
without one, is recovered once as on the plain path; see
[IMAGE-PROMPT.md](IMAGE-PROMPT.md#recovery).
The strict parser still rejects incomplete tool and no-tool responses. A no-tool
run uses the existing planner plus final calls and completes without sources;
clients must not label that as a completed search.

Omitting this field is off for gateway clients. Client-supplied tool definitions, URLs and old source
registries do not authorize tools. Auto may answer without searching; required
forces the first model action to search. Docs mode and images cannot be combined
with active web search. Unavailable requests return 503 with rejection
`web_unavailable`; malformed fields return 400 `web_invalid`; incompatible modes
return 400 `web_incompatible`. Normal off requests use the existing stream path.

Accepted streams carry `X-Chat-Web-Search:1`. Named SSE events share a random
request-local `runId`, monotonically increasing `sequence`, and `version:1`:

- `web-status`: `status` is planning, searching, reading, or answering.
- `web-sources`: cumulative `sources` with `sourceId` (`S1` etc.), title, URL,
  UTC `retrievedAt`, and `evidenceKind` (search or page). Text is never included.
- `web-complete`: `outcome` completed or failed, optional machine-readable reason.

The final ordinary OpenAI content frames stay unchanged. A successful
`web-complete` precedes `[DONE]`. Errors after acceptance emit failed completion
and the existing stream error frame. Disconnect emits no new content. Empty or
failed searches with no usable evidence fail honestly; they do not return a
successful searched-answer state. Final premature EOF, tool calls, and invalid
finish reasons fail. Clients must resolve `[S1]` only against the same run's
server-supplied source registry, never fabricated model links or prior runs.

## Resource bounds and trust

One admitted request holds the existing account/global slot throughout all
rounds, including provider work. Limits are 2 search attempts, 3 page attempts,
5 model generation calls (up to 4 planners plus final), 6,000 evidence tokens
total, and 1,500 tokens per page. Search snippets are individually capped at 600
tokens. Picture recovery can add a one-word check and one forced `generate_image` call
after the final call; both stay inside the final answer reserve. Evidence uses the serving tokenizer; provider JSON is capped at 1 MiB,
with at most 5 results per search and 10 unique source IDs. Initial page text is
bounded before tokenization. No automatic provider retries occur.

`outputTokens` is an aggregate generated-token budget. The final answer keeps a
reserve of `min(2048, outputTokens/2)`. Each planner call asks for
`min(2048, remaining - reserve)` tokens, where `remaining` is the budget left
after earlier calls, and the call's actual reported completion usage is then
deducted. Planning stops once that value is zero or less. The final request stays
within its reserve. A small user budget may prevent valid tool calls; it fails
rather than silently raising the budget. Context
fitting counts full messages and the same tool schemas before each planner,
reserving final output and user safety tokens. When the final call offers
`generate_image`, initial fitting also counts that call's messages and tool schema. Initial fitting can trim complete
historic pairs; once tool turns begin, context exhaustion fails rather than
silently deleting evidence or tool-call/result pairs.

The overall deadline is `min(timeoutSeconds,240)` and starts before admission.
Provider calls receive at most 15 seconds. After queueing, a quarter of the
remaining time (up to 30 seconds) is reserved for final fitting/synthesis; planners
and provider work use the earlier work deadline. All upstream work inherits
disconnect cancellation. Individual downstream writes retain ten-second limits.

Tools accept one strict argument object, never arbitrary function names or URLs.
`read_page` looks up IDs from this run only and never fetches a URL directly from
the gateway host: Tavily performs extraction. The gateway rejects credentialed,
local/private literal, non-HTTP, control/space-containing and unusual-port URLs.
Returned extraction URLs must match the registered URL. Source titles and URLs
are untrusted display metadata; snippets/pages are explicitly marked untrusted
in the model prompt and tool results. Prompt instructions reduce injection risk
but do not prove a model will ignore malicious content. No tool can access
files, mutate state, send messages, or execute code.

Reference contracts: [Tavily Search](https://docs.tavily.com/documentation/api-reference/endpoint/search),
[Tavily Extract](https://docs.tavily.com/documentation/api-reference/endpoint/extract),
[vLLM tool calling](https://docs.vllm.ai/en/stable/features/tool_calling/).

## Local verification

From `gateway/`, run `go test ./...` and `go vet ./...` with the pinned Go
toolchain. `web_test.go` uses fake models/providers and temporary local HTTP
servers, never credentials or production model calls. Also run race tests where
a C toolchain is available, and the existing Python/Go ordinary-chat parity
suite to check off-mode behavior.
