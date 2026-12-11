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

The gateway accepts a call only when all of these hold, and otherwise ends the turn with
an error and no `image-prompt` event:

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

An invalid call in ordinary chat ends the reply with:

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
`finish_reason_<reason>`, `finish_without_call`, or a malformed-frame code. What the
Chat app receives is unchanged.
