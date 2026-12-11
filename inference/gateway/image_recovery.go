package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"strings"
)

const announcementCheckMaxCharacters = 400
const announcementCheckMaxTokens = 4
const forcedPictureCallMaxTokens = 1024

const announcementCheckQuestion = "Check your last reply above. Did it tell the person that a picture is being drawn or is about to be drawn for them? Answer yes or no."

const recoveryAfterRejectedCall = "rejected call"
const recoveryAfterNoCall = "no call"

const stopFrame = "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n"
const doneFrame = "data: [DONE]\n\n"

type pictureRecoveryFailure string

func (f pictureRecoveryFailure) Error() string { return "picture recovery failed: " + string(f) }

type pictureRecovery struct {
	ctx          context.Context
	model        string
	conversation []any
	tools        []any
	maximum      int
	temperature  any
	cacheSalt    string
	settings     settings
	attempted    bool
	checkTokens  int
}

func (r *pictureRecovery) payload(call *imageToolCall, maxTokens int) map[string]any {
	messages := append([]any{}, r.conversation...)
	if line := call.line.String(); !blank(line) {
		messages = append(messages, Message{Role: "assistant", Content: line})
	}
	payload := map[string]any{"model": r.model, "messages": messages, "tools": r.tools, "parallel_tool_calls": false, "stream": false, "max_tokens": maxTokens, "chat_template_kwargs": map[string]bool{"enable_thinking": false}}
	if r.cacheSalt != "" {
		payload["cache_salt"] = r.cacheSalt
	}
	return payload
}

func (r *pictureRecovery) tokensLeft(call *imageToolCall) int {
	if call.usageReported {
		return r.maximum - call.completionTokens - r.checkTokens
	}
	return min(forcedPictureCallMaxTokens, r.maximum-call.line.Len()-call.arguments.Len()) - r.checkTokens
}

func (s *chatState) recoveryAnswer(phase string, payload map[string]any) (any, error) {
	r := s.recovery
	s.traceRequest(phase, payload, r.settings)
	response, err := s.gateway.request(r.ctx, "POST", "/v1/chat/completions", payload)
	if err != nil {
		return nil, pictureRecoveryFailure("model_unavailable")
	}
	if response.StatusCode != 200 {
		response.Body.Close()
		return nil, pictureRecoveryFailure("model_unavailable")
	}
	raw, err := responseJSON(response)
	if err != nil {
		return nil, pictureRecoveryFailure("invalid_model_response")
	}
	s.traceResponse(raw)
	return raw, nil
}

func (s *chatState) drawingAnnounced(call *imageToolCall) bool {
	r := s.recovery
	line := call.line.String()
	if r == nil || r.attempted || call.seen || call.finished != "stop" || blank(line) || utf16Len(line) > announcementCheckMaxCharacters || r.tokensLeft(call) < announcementCheckMaxTokens {
		return false
	}
	payload := r.payload(call, announcementCheckMaxTokens)
	payload["messages"] = append(payload["messages"].([]any), Message{Role: "user", Content: announcementCheckQuestion})
	payload["tool_choice"] = "none"
	payload["temperature"] = 0
	payload["structured_outputs"] = map[string]any{"choice": []string{"yes", "no"}}
	r.checkTokens = announcementCheckMaxTokens
	raw, err := s.recoveryAnswer("Picture check", payload)
	if err != nil {
		return false
	}
	encoded, _ := json.Marshal(raw)
	var envelope struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	return json.Unmarshal(encoded, &envelope) == nil && len(envelope.Choices) == 1 && strings.TrimSpace(envelope.Choices[0].Message.Content) == "yes"
}

func (s *chatState) forcedPicture(call *imageToolCall) (imagePrompt, error) {
	r := s.recovery
	if r == nil || r.attempted {
		return imagePrompt{}, pictureRecoveryFailure("unavailable")
	}
	r.attempted = true
	budget := r.tokensLeft(call)
	if budget < 1 {
		return imagePrompt{}, pictureRecoveryFailure("no_budget")
	}
	payload := r.payload(call, budget)
	payload["tool_choice"] = map[string]any{"type": "function", "function": map[string]string{"name": "generate_image"}}
	payload["temperature"] = r.temperature
	raw, err := s.recoveryAnswer("Picture recovery", payload)
	if err != nil {
		return imagePrompt{}, err
	}
	encoded, _ := json.Marshal(raw)
	var envelope struct {
		Choices []struct {
			Message struct {
				ToolCalls []struct {
					Function struct {
						Name      string `json:"name"`
						Arguments string `json:"arguments"`
					} `json:"function"`
				} `json:"tool_calls"`
			} `json:"message"`
			FinishReason string `json:"finish_reason"`
		} `json:"choices"`
	}
	if json.Unmarshal(encoded, &envelope) != nil || len(envelope.Choices) != 1 {
		return imagePrompt{}, pictureRecoveryFailure("invalid_model_response")
	}
	choice := envelope.Choices[0]
	if len(choice.Message.ToolCalls) != 1 {
		return imagePrompt{}, pictureRecoveryFailure("call_count")
	}
	if choice.FinishReason != "tool_calls" && choice.FinishReason != "stop" {
		return imagePrompt{}, imageCallRejection("finish_reason_" + nameFragment(choice.FinishReason))
	}
	return parseImagePrompt(choice.Message.ToolCalls[0].Function.Name, choice.Message.ToolCalls[0].Function.Arguments)
}

func (s *chatState) recoverPicture(call *imageToolCall, trigger string) ([]byte, error) {
	prompt, err := s.forcedPicture(call)
	if err != nil {
		detail := "unknown"
		var failure pictureRecoveryFailure
		var rejection imageCallRejection
		if errors.As(err, &failure) {
			detail = string(failure)
		} else if errors.As(err, &rejection) {
			detail = string(rejection)
		}
		log.Print("chat gateway: picture call recovery failed (", trigger, "): ", detail)
		s.traceRecord("recovery", map[string]any{"trigger": trigger, "outcome": "failed", "detail": detail})
		return nil, err
	}
	log.Print("chat gateway: picture call recovered (", trigger, ")")
	s.traceRecord("recovery", map[string]any{"trigger": trigger, "outcome": "recovered"})
	return prompt.event(), nil
}

func (s *chatState) pictureAfterRejection(call *imageToolCall, rejection error) ([]byte, error) {
	s.pictureCallRejected(rejection)
	return s.recoverPicture(call, recoveryAfterRejectedCall)
}

func (s *chatState) pictureAfterNoCall(call *imageToolCall) ([]byte, error) {
	if !s.drawingAnnounced(call) {
		return nil, nil
	}
	return s.recoverPicture(call, recoveryAfterNoCall)
}
