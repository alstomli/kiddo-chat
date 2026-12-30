# Image prompts from the chat model

On the `4bit` profile the chat model decides when a message is an **image request**
and writes the **image prompt** itself, through a `generate_image` tool in the Go
gateway (ADR 0012). The gateway ends the reply with the chat model's short line and
one `image-prompt` SSE event. It never calls RunPod and keeps no image state; the
Chat app submits the image prompt to the **image model**.

## Switch

| Setting | Where | Meaning |
| --- | --- | --- |
| `CHAT_IMAGE_GENERATION_ENABLED` | Pod environment | `true` turns image generation on. Unset or `false` turns it off. The launcher refuses any other value. |
| `CHAT_WEB_SEARCH_TOOL_PARSER` | Pod environment | The tool-call parser, shared with web search. When nonempty the launcher starts vLLM with `--enable-auto-tool-choice --tool-call-parser <value>`. |

The launcher refuses `CHAT_IMAGE_GENERATION_ENABLED=true` without a parser, so tool
calling is on whenever image generation is on, whether or not web search is enabled.

The gateway offers `generate_image` only when all of these hold:

- `CHAT_IMAGE_GENERATION_ENABLED=true`;
- `CHAT_WEB_SEARCH_TOOL_PARSER` is nonempty;
- the served alias is `qwen-4bit`;
- the request is not in Runpod Docs mode.

The deploy step (`scripts/deploy-runpod.py`, run by the deploy workflow) sets
`CHAT_IMAGE_GENERATION_ENABLED=true` and `CHAT_WEB_SEARCH_TOOL_PARSER=qwen3_xml` on the
4-bit Pod when either is missing, keeps every other setting, and restores the previous
settings if the deploy fails.

## The tool

```json
{"type": "function", "function": {"name": "generate_image", "parameters": {
  "type": "object",
  "properties": {"prompt": {"type": "string"}, "shape": {"type": "string", "enum": ["square", "portrait", "landscape"]}},
  "required": ["prompt", "shape"], "additionalProperties": false}}}
```

The system prompt tells the model to call it only when the person asks for a new
picture; to write a complete, standalone image prompt from the whole conversation; to
describe any attached image in words, since the image model never receives it; to pick
the shape; and that the words "jianzhi style" give the paper-cut look.

It also carries writing rules for the image model, FLUX.1-dev, with one example prompt:

- plain descriptive sentences, not keyword lists;
- the main subject and its action first, then the setting, then lighting and art style;
- always a named art style or medium, a children's picture-book illustration when the
  person asks for none;
- how many of each thing and where each one is;
- only what should be in the picture, since FLUX.1-dev has no negative prompt and
  "no" or "without" tends to add the thing named;
- words to be drawn go inside double quotes and stay short;
- no weight syntax such as `(word:1.3)` and no filler such as "masterpiece" or "4k";
- about 40 to 80 words;
- no plain white background, which tends to come out blurry.

These rules are guidance to the chat model. The gateway does not check them.

The gateway accepts a call only when all of these hold. A call that breaks one of them
is rejected and the gateway tries once to recover (see [Recovery](#recovery)):

- exactly one call, named `generate_image`, that finished with `tool_calls` or `stop`
  (a call cut off by the token limit is refused);
- arguments are a JSON object with exactly `prompt` and `shape`, at most 8,192 bytes;
- `prompt` is text that is not blank after trimming and is at most 2,000 UTF-16 code
  units after trimming;
- `shape` is `square`, `portrait` or `landscape`.

| `shape` | `width` | `height` |
| --- | --- | --- |
| `square` | 1024 | 1024 |
| `portrait` | 832 | 1216 |
| `landscape` | 1216 | 832 |

## Recovery

The gateway does not treat the model's first attempt as final (issue #142). At most once
per turn, on the plain path and in the web search final answer call alike, it makes one
more model call with `generate_image` forced:

- **Rejected call.** The streamed call broke a rule above. The gateway stops forwarding
  that stream and makes the forced call; no check comes first, because the model already
  chose to draw.
- **No call.** The reply ended with `finish_reason: "stop"`, without a tool call, in a
  call that offered `generate_image`, and its text is at most 400 UTF-16 code units. The
  gateway first asks the model one question at the end of the same conversation: did
  that reply tell the person a picture is being drawn? The answer is constrained to
  `yes` or `no` (`structured_outputs: {"choice": ["yes", "no"]}`, `temperature: 0`,
  `max_tokens: 4`, `tool_choice: "none"`). Only `yes` leads to the forced call. Any other
  answer, or a failed check, leaves the reply as it was.

The forced call is not streamed. It carries the same conversation and tool as the call
it follows, plus the text already streamed as an assistant turn when there is any,
with `tool_choice: {"type": "function", "function": {"name": "generate_image"}}` and
`parallel_tool_calls: false`. Its call must pass the same rules. The text already sent
stays as the reply; the reply then ends with the forced call's `image-prompt` event as in
the reply contract below. When the first stream was stopped before its finish frame, the
gateway sends `data: {"choices":[{"delta":{},"finish_reason":"stop"}]}` in its place.
Nothing else from the rejected stream is forwarded.

If the forced call fails, makes no call, or makes an invalid one, the turn ends as under
[Errors](#errors). Long replies, replies with a valid call, text replies cut off by the token
limit, and calls that did not offer `generate_image` trigger neither the check nor the
forced call. A short ordinary reply costs one check and reaches the person unchanged.

The extra calls run inside the turn: the same deadline, the same admission slot, and the
turn's output token budget. The budget is the `max_tokens` of the call being recovered
(`outputTokens` on the plain path, the final answer reserve with web search). The forced
call gets what is left of it:

- when the stream reported usage (it does when diagnostics are requested), the budget
  minus the reported completion tokens;
- otherwise the budget minus one token per byte of the text and call arguments already
  streamed, which never undercounts, and at most 1,024;
- minus 4 when the check ran.

The check runs only when at least 4 tokens are left. With nothing left for the forced
call, recovery fails without calling the model.

## Reply contract (version 1)

The event, exactly:

```text
event: image-prompt
data: {"height":1216,"prompt":"A cozy log cabin at dusk in deep snow, warm window light","version":1,"width":832}

```

| Field | Type | Value |
| --- | --- | --- |
| `version` | integer | `1`. A change to the fields or their meaning gets a new version. |
| `prompt` | string | The image prompt, trimmed, 1 to 2,000 UTF-16 code units. |
| `width` | integer | From the shape table. |
| `height` | integer | From the shape table. |

There are no other fields. Key order is not part of the contract. A reply carries at
most one `image-prompt` event, and it always comes after all of the short line's content
frames and immediately before the final `data: [DONE]`, except that diagnostic events
(`chat-trace-end`, `chat-timing`) may come between them when diagnostics are requested.

### Ordinary chat (web search off or not requested)

```text
data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"Here is your cabin."},"finish_reason":null}]}

data: {"choices":[{"delta":{},"finish_reason":"stop","index":0}]}

event: image-prompt
data: {"height":1216,"prompt":"…","version":1,"width":832}

data: [DONE]
```

The model's tool-call frames are never forwarded. Content in the same frame as a tool
call is forwarded without the call, and the model's `finish_reason: "tool_calls"` is
sent as `"stop"`, so the Chat app sees only content frames it already understands.
Replies without a tool call pass through unchanged.

### With web search (`webSearch` mode `auto` or `required`)

Web search does not decide about pictures. The planner is offered only `search_web` and
`read_page` and never sees the image instructions; for an image request it answers
`READY` like any other request that needs no search. The final answer call is offered
`generate_image` and carries the image instructions, so the model writes the short line
and calls the tool in that one streamed reply, as in ordinary chat. A turn can search
first and then draw. No call carries the image instructions without offering the tool:
a call that could only announce a picture used to end some replies with "I'm drawing…"
and no picture (issue #141). The reply ends:

```text
…the short line's content frames…

event: web-complete
data: {"outcome":"completed","runId":"…","sequence":2,"version":1}

event: image-prompt
data: {"height":1024,"prompt":"…","version":1,"width":1024}

data: [DONE]
```

`image-prompt` has no `runId` or `sequence`; it is not a web event. In `required` mode
the first call must still be `search_web`. A `generate_image` call from the planner is
an invalid tool call and fails the run.

### Errors

A rejected call that recovery could not replace ends the reply in ordinary chat with:

```text
data: {"error":{"message":"The picture request could not be read. Please ask again."}}

data: [DONE]
```

With web search it ends like any failed web run, with
`event: web-complete` `{"outcome":"failed","reason":"invalid_image_tool_call",…}` followed
by the interrupted-response error and `data: [DONE]`.

## Earlier pictures in the history (version 1)

`/health` reports `imageHistoryVersion: 1`. An assistant message in a chat request may
then carry the picture it drew:

```json
{"role": "assistant", "content": "I'm drawing a manga poster.",
 "picture": {"prompt": "A vibrant manga poster…", "width": 832, "height": 1216}}
```

`picture` has exactly these three fields, with the same rules as a `generate_image` call:
a trimmed prompt of 1 to 2,000 UTF-16 code units and a size from the shape table. Any
other `picture`, or one on a user message, makes the request invalid (400).

In a call that offers `generate_image`, the gateway shows the model that turn as it happened:
the reply text with one `generate_image` call (the saved prompt and its shape), then the
call's tool result `{"status":"drawing"}`. In a call without the tool, which includes
every web search planner call, the turn stays plain text. The model then sees that every earlier "I'm drawing…" came with a call; without
this it sometimes wrote the sentence on a follow-up and stopped without calling the tool
(issue #139). Trimming removes whole user and assistant pairs, so a call is never kept
without its result. The Chat app's server sends `picture` only to a gateway that reports
`imageHistoryVersion: 1`.

## Diagnostics

Image prompts stay out of diagnostics (ADR 0007). Request traces keep tool-call
`arguments` only for `search_web` and `read_page`, in model requests, responses and
streamed frames. The image prompt reaches the Chat app only in the `image-prompt` event.

When a `generate_image` call is rejected, the gateway writes one log line,
`chat gateway: picture call rejected: <detail>`, and adds the same detail to the request
trace's failure record. The detail names the rule the call broke, never the prompt:
`shape_unknown:<shape>` (the shape reduced to letters, digits, spaces, `-` and `_`, at
most 24 characters), `field_count_<n>`, `prompt_blank`, `prompt_too_long_<length>`,
`prompt_not_string`, `shape_not_string`, `arguments_not_json`, `arguments_not_object`,
`arguments_too_long`, `tool_name`, `call_index`, `call_name_changed`,
`finish_reason_<reason>`, `finish_without_call`, or a malformed-frame code.

Recovery adds one more log line, naming what set it off (`rejected call` or `no call`):
`chat gateway: picture call recovered (<trigger>)` or
`chat gateway: picture call recovery failed (<trigger>): <detail>`. The failure detail is
a rule from the list above, or `model_unavailable`, `invalid_model_response`,
`call_count` (the forced reply held no call or more than one) or `no_budget`. A check
answered `no` is not logged. In a request trace the check and the forced call appear as
the phases `Picture check` and `Picture recovery`, each with its request and response and
with `generate_image` arguments removed like everywhere else, followed by a `recovery`
record: `{"trigger": …, "outcome": "recovered"}` or
`{"trigger": …, "outcome": "failed", "detail": …}`.
