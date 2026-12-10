package gateway

import (
	"encoding/json"
	"errors"
	"strconv"
	"strings"
)

const imagePromptModel = "qwen-4bit"
const imagePromptVersion = 1
const maxImagePromptLength = 2000
const maxImageToolArguments = 8192

// imageToolResult is what the model is told after it calls generate_image.
const imageToolResult = `{"status":"drawing"}`
const imageToolFailedStream = "data: {\"error\":{\"message\":\"The picture request could not be read. Please ask again.\"}}\n\ndata: [DONE]\n\n"

const imageInstructions = `

You can have a picture drawn with the generate_image tool. Call it only when the person asks you to draw, paint, illustrate, create or show a new picture or image; answer every other message, including questions about pictures, in ordinary text. When you call it, first write one short sentence telling the person what you are drawing, then call the tool once. The prompt argument goes to an image model that cannot see this conversation, so write it as a complete, standalone description in English: the subject, setting, colours, lighting, composition and style. Use the whole conversation, so a follow-up such as "now make it at night" keeps everything earlier turns asked for. If the person attached an image, describe what matters from it in words; the image model never receives the image. Choose the shape square, portrait (tall) or landscape (wide) to fit the request. When the person asks for a paper-cut look, include the exact words "jianzhi style" in the prompt; they give the image model its paper-cut style.`

const imageSystemPrompt = systemPrompt + imageInstructions

var imageShapes = map[string][2]int{"square": {1024, 1024}, "portrait": {832, 1216}, "landscape": {1216, 832}}

var errImageToolCall = errors.New("invalid image tool call")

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
	if name != "generate_image" || len(arguments) > maxImageToolArguments {
		return imagePrompt{}, errImageToolCall
	}
	decoded, err := decodeJSON([]byte(arguments))
	if err != nil {
		return imagePrompt{}, errImageToolCall
	}
	m, ok := decoded.(map[string]any)
	if !ok || len(m) != 2 {
		return imagePrompt{}, errImageToolCall
	}
	prompt, ok := m["prompt"].(string)
	shape, _ := m["shape"].(string)
	size, known := imageShapes[shape]
	prompt = strings.TrimSpace(prompt)
	if !ok || !known || blank(prompt) || utf16Len(prompt) > maxImagePromptLength {
		return imagePrompt{}, errImageToolCall
	}
	return imagePrompt{prompt, size[0], size[1]}, nil
}

func (p imagePrompt) event() []byte {
	raw, _ := json.Marshal(map[string]any{"version": imagePromptVersion, "prompt": p.Prompt, "width": p.Width, "height": p.Height})
	return []byte("event: image-prompt\ndata: " + string(raw) + "\n\n")
}

type imageToolCall struct {
	seen           bool
	name, finished string
	arguments      strings.Builder
}

func (c *imageToolCall) observe(frame, data []byte) ([]byte, error) {
	decoded, err := decodeJSON(data)
	if err != nil {
		return nil, errImageToolCall
	}
	item, ok := decoded.(map[string]any)
	if !ok {
		return nil, errImageToolCall
	}
	choices, _ := item["choices"].([]any)
	if len(choices) == 0 {
		return frame, nil
	}
	choice, ok := choices[0].(map[string]any)
	if len(choices) != 1 || !ok {
		return nil, errImageToolCall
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
			return nil, errImageToolCall
		}
		choice["finish_reason"] = "stop"
		changed = true
	}
	if !changed {
		return frame, nil
	}
	text, _ := delta["content"].(string)
	if text == "" && choice["finish_reason"] == nil {
		return nil, nil
	}
	raw, _ := json.Marshal(item)
	return frameOf(raw), nil
}

func (c *imageToolCall) collect(calls any) error {
	list, ok := calls.([]any)
	if !ok {
		return errImageToolCall
	}
	for _, entry := range list {
		call, ok := entry.(map[string]any)
		if !ok {
			return errImageToolCall
		}
		if index, present := call["index"]; present {
			if n, ok := asInt(index); !ok || n != 0 {
				return errImageToolCall
			}
		}
		function, _ := call["function"].(map[string]any)
		if name, ok := function["name"].(string); ok && name != "" {
			if c.name != "" && c.name != name {
				return errImageToolCall
			}
			c.name = name
		}
		if fragment, ok := function["arguments"].(string); ok {
			c.arguments.WriteString(fragment)
			if c.arguments.Len() > maxImageToolArguments {
				return errImageToolCall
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
		return nil, errImageToolCall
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

// parseHistoryPicture reads the picture the browser saved on an earlier
// assistant reply: its image prompt and size. It accepts exactly what a fresh
// generate_image call could have produced.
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

// modelMessages is the conversation as the model should see it. An earlier
// reply that drew a picture becomes what really happened: the reply text with
// its generate_image call, then the call's result. Without the tool on offer
// the reply stays plain text. Each call and its result come from one history
// message, so trimming whole user/assistant pairs never separates them.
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
