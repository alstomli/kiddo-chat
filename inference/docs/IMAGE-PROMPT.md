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
It refuses to do so on a Pod with `JUPYTER_ENABLED=true`, because Runpod never reports
`JUPYTER_PASSWORD` and the change would remove it; turn the switch on in the Runpod
console for such a Pod.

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

The planner is offered `search_web`, `read_page` and `generate_image`. When it calls
`generate_image`, tool use ends, a final call without tools writes the short line, and
the reply ends:

```text
…the short line's content frames…

event: web-complete
data: {"outcome":"completed","runId":"…","sequence":2,"version":1}

event: image-prompt
data: {"height":1024,"prompt":"…","version":1,"width":1024}

data: [DONE]
```

`image-prompt` has no `runId` or `sequence`; it is not a web event. In `required` mode
the first call must still be `search_web`.

### Errors

An invalid call in ordinary chat ends the reply with:

```text
data: {"error":{"message":"The picture request could not be read. Please ask again."}}

data: [DONE]
```

With web search it ends like any failed web run, with
`event: web-complete` `{"outcome":"failed","reason":"invalid_image_tool_call",…}` followed
by the interrupted-response error and `data: [DONE]`.

## Diagnostics

Image prompts stay out of diagnostics (ADR 0007). Request traces keep tool-call
`arguments` only for `search_web` and `read_page`, in model requests, responses and
streamed frames, and the `generate_image` tool record carries only the call's ID, type
and name. The image prompt reaches the Chat app only in the `image-prompt` event.
