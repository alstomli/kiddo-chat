package gateway

import (
	"encoding/json"
	"errors"
	"log"
	"strconv"
	"strings"
)

const imagePromptModel = "qwen-4bit"
const imagePromptVersion = 1
const maxImagePromptLength = 2000
const maxImageToolArguments = 8192

const imageToolResult = `{"status":"drawing"}`
const imageToolFailedStream = "data: {\"error\":{\"message\":\"The picture request could not be read. Please ask again.\"}}\n\ndata: [DONE]\n\n"

const imageInstructions = `

You can have a picture drawn with the generate_image tool. Call it only when the person asks you to draw, paint, illustrate, create or show a new picture or image; answer every other message, including questions about pictures, in ordinary text. When you call it, first write one short sentence telling the person what you are drawing, then call the tool once. The prompt argument goes to an image model that cannot see this conversation, so write it as a complete, standalone description in English: the subject, setting, colours, lighting, composition and style. Use the whole conversation, so a follow-up such as "now make it at night" keeps everything earlier turns asked for. If the person attached an image, describe what matters from it in words; the image model never receives the image. Choose the shape square, portrait (tall) or landscape (wide) to fit the request. Write the prompt the way the image model reads best. Use plain descriptive sentences, not a list of keywords. Start with the main subject and what it is doing, then the setting, then the lighting and the art style. Always name the art style or medium; when the person does not ask for one, use a children's picture-book illustration. Say how many of each thing there are and where they are in the picture. Describe only what should be in the picture: the image model cannot follow "no" or "without", so write "an empty beach" rather than "a beach with no people". Put any words that should appear in the picture inside double quotes, and keep them short. Leave out weights such as (word:1.3) and filler such as "masterpiece" or "4k". Keep the prompt to about 40 to 80 words. Do not ask for a plain white background; name a pale colour or a simple setting instead. An example of a good prompt: "A small orange kitten wearing a blue scarf sits on a snowy windowsill, looking out at falling snow. Warm yellow light glows from the room behind it. Children's picture-book illustration in soft watercolour, gentle colours, close-up view." When the person asks for a paper-cut look, include the exact words "jianzhi style" in the prompt; they give the image model its paper-cut style.`

const imageSystemPrompt = systemPrompt + imageInstructions

var imageShapes = map[string][2]int{"square": {1024, 1024}, "portrait": {832, 1216}, "landscape": {1216, 832}}

type imageCallRejection string

func (r imageCallRejection) Error() string { return "invalid image tool call: " + string(r) }

func nameFragment(value string) string {
	kept := strings.Map(func(r rune) rune {
		if r == ' ' || r == '-' || r == '_' || (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') {
			return r
		}
		return -1
	}, value)
	if len(kept) > 24 {
		kept = kept[:24]
	}
	return strings.TrimSpace(kept)
}

func (g *Gateway) imageGenerationReady() bool {
	return g.cfg.ImageGenerationEnabled && g.cfg.WebSearchParser != "" && g.cfg.Model == imagePromptModel
}

func imageTool() any {
	return map[string]any{"type": "function", "function": map[string]any{
		"name":        "generate_image",
		"description": "Have a picture drawn for the person. Use only when they ask for a new picture.",
		"parameters": map[string]any{
			"type": "object",
			"properties": map[string]any{
				"prompt": map[string]any{"type": "string", "description": "A complete, standalone description of the picture for an image model that cannot see the conversation."},
				"shape":  map[string]any{"type": "string", "enum": []string{"square", "portrait", "landscape"}},
			},
			"required":             []string{"prompt", "shape"},
			"additionalProperties": false,
		},
	}}
}

type imagePrompt struct {
	Prompt        string
	Width, Height int
}

func parseImagePrompt(name, arguments string) (imagePrompt, error) {
	if name != "generate_image" {
		return imagePrompt{}, imageCallRejection("tool_name")
	}
	if len(arguments) > maxImageToolArguments {
		return imagePrompt{}, imageCallRejection("arguments_too_long")
	}
	decoded, err := decodeJSON([]byte(arguments))
	if err != nil {
		return imagePrompt{}, imageCallRejection("arguments_not_json")
	}
	m, ok := decoded.(map[string]any)
	if !ok {
		return imagePrompt{}, imageCallRejection("arguments_not_object")
	}
	if len(m) != 2 {
		return imagePrompt{}, imageCallRejection("field_count_" + strconv.Itoa(len(m)))
	}
	prompt, ok := m["prompt"].(string)
	if !ok {
		return imagePrompt{}, imageCallRejection("prompt_not_string")
	}
	shape, ok := m["shape"].(string)
	if !ok {
		return imagePrompt{}, imageCallRejection("shape_not_string")
	}
	size, known := imageShapes[shape]
	if !known {
		return imagePrompt{}, imageCallRejection("shape_unknown:" + nameFragment(shape))
	}
	prompt = strings.TrimSpace(prompt)
	if blank(prompt) {
		return imagePrompt{}, imageCallRejection("prompt_blank")
	}
	if length := utf16Len(prompt); length > maxImagePromptLength {
		return imagePrompt{}, imageCallRejection("prompt_too_long_" + strconv.Itoa(length))
	}
	return imagePrompt{prompt, size[0], size[1]}, nil
}

func (p imagePrompt) event() []byte {
	raw, _ := json.Marshal(map[string]any{"version": imagePromptVersion, "prompt": p.Prompt, "width": p.Width, "height": p.Height})
	return []byte("event: image-prompt\ndata: " + string(raw) + "\n\n")
}

type imageToolCall struct {
	seen, usageReported, finishForwarded bool
	name, finished                       string
	arguments, line                      strings.Builder
	completionTokens                     int
}

func (c *imageToolCall) observe(frame, data []byte) ([]byte, error) {
	decoded, err := decodeJSON(data)
	if err != nil {
		return nil, imageCallRejection("frame_not_json")
	}
	item, ok := decoded.(map[string]any)
	if !ok {
		return nil, imageCallRejection("frame_not_object")
	}
	if usage, ok := item["usage"].(map[string]any); ok {
		if spent, ok := asInt(usage["completion_tokens"]); ok && spent >= 0 {
			c.completionTokens, c.usageReported = spent, true
		}
	}
	choices, _ := item["choices"].([]any)
	if len(choices) == 0 {
		return frame, nil
	}
	choice, ok := choices[0].(map[string]any)
	if len(choices) != 1 || !ok {
		return nil, imageCallRejection("frame_choices")
	}
	delta, _ := choice["delta"].(map[string]any)
	changed := false
	if calls, exists := delta["tool_calls"]; exists {
		if err := c.collect(calls); err != nil {
			return nil, err
		}
		delete(delta, "tool_calls")
		changed = true
	}
	reason, _ := choice["finish_reason"].(string)
	if reason != "" {
		c.finished = reason
	}
	if reason == "tool_calls" {
		if !c.seen {
			return nil, imageCallRejection("finish_without_call")
		}
		choice["finish_reason"] = "stop"
		changed = true
	}
	text, _ := delta["content"].(string)
	c.line.WriteString(text)
	c.finishForwarded = c.finishForwarded || reason != ""
	if !changed {
		return frame, nil
	}
	if text == "" && choice["finish_reason"] == nil {
		return nil, nil
	}
	raw, _ := json.Marshal(item)
	return frameOf(raw), nil
}

func (c *imageToolCall) collect(calls any) error {
	list, ok := calls.([]any)
	if !ok {
		return imageCallRejection("calls_not_list")
	}
	for _, entry := range list {
		call, ok := entry.(map[string]any)
		if !ok {
			return imageCallRejection("call_not_object")
		}
		if index, present := call["index"]; present {
			if n, ok := asInt(index); !ok || n != 0 {
				return imageCallRejection("call_index")
			}
		}
		function, _ := call["function"].(map[string]any)
		if name, ok := function["name"].(string); ok && name != "" {
			if c.name != "" && c.name != name {
				return imageCallRejection("call_name_changed")
			}
			c.name = name
		}
		if fragment, ok := function["arguments"].(string); ok {
			c.arguments.WriteString(fragment)
			if c.arguments.Len() > maxImageToolArguments {
				return imageCallRejection("arguments_too_long")
			}
		}
		c.seen = true
	}
	return nil
}

func (c *imageToolCall) finish() ([]byte, error) {
	if !c.seen {
		return nil, nil
	}
	if c.finished != "tool_calls" && c.finished != "stop" {
		return nil, imageCallRejection("finish_reason_" + nameFragment(c.finished))
	}
	prompt, err := parseImagePrompt(c.name, c.arguments.String())
	if err != nil {
		return nil, err
	}
	return prompt.event(), nil
}

func frameOf(data []byte) []byte {
	return append(append([]byte("data: "), data...), '\n', '\n')
}

func parseHistoryPicture(value any) (imagePrompt, error) {
	bad := errors.New("invalid history picture")
	m, ok := value.(map[string]any)
	if !ok || len(m) != 3 {
		return imagePrompt{}, bad
	}
	prompt, ok := m["prompt"].(string)
	width, widthOK := asInt(m["width"])
	height, heightOK := asInt(m["height"])
	if !ok || !widthOK || !heightOK || prompt != strings.TrimSpace(prompt) || blank(prompt) || utf16Len(prompt) > maxImagePromptLength {
		return imagePrompt{}, bad
	}
	if imageShape(width, height) == "" {
		return imagePrompt{}, bad
	}
	return imagePrompt{prompt, width, height}, nil
}

func imageShape(width, height int) string {
	for shape, size := range imageShapes {
		if size == [2]int{width, height} {
			return shape
		}
	}
	return ""
}

func modelMessages(messages []Message, withTool bool) []Message {
	result := make([]Message, 0, len(messages))
	for i, m := range messages {
		if m.picture == nil || !withTool {
			result = append(result, Message{Role: m.Role, Content: m.Content})
			continue
		}
		id := "call_picture_" + strconv.Itoa(i)
		arguments, _ := json.Marshal(map[string]string{"prompt": m.picture.Prompt, "shape": imageShape(m.picture.Width, m.picture.Height)})
		result = append(result,
			Message{Role: m.Role, Content: m.Content, ToolCalls: []any{map[string]any{"id": id, "type": "function", "function": map[string]string{"name": "generate_image", "arguments": string(arguments)}}}},
			Message{Role: "tool", Content: imageToolResult, ToolCallID: id})
	}
	return result
}

func (s *chatState) pictureCallRejected(err error) {
	detail := "unknown"
	var rejection imageCallRejection
	if errors.As(err, &rejection) {
		detail = string(rejection)
	}
	log.Print("chat gateway: picture call rejected: ", detail)
	s.traceRecord("failure", map[string]any{"reason": "invalid_image_tool_call", "detail": detail})
}
