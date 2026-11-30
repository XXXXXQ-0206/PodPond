package worker

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"strings"
	"sync"

	"github.com/Autumn-27/norma/permission"
	"github.com/Autumn-27/norma/tool"
)

type observeInput struct {
	Observation ObservationKind `json:"observation"`
}

func observationTool(task Task, reader ReadClient, callbacks ...func(ObservationKind, Observation)) tool.CoreTool {
	allowed := task.effectiveAllowed()
	allowedMap := make(map[ObservationKind]bool, len(allowed))
	allowedStrings := make([]string, len(allowed))
	for i, kind := range allowed {
		allowedMap[kind] = true
		allowedStrings[i] = string(kind)
	}
	maxCalls := 1
	if len(allowed) > 1 {
		maxCalls = min(3, len(allowed))
	}

	var mu sync.Mutex
	seen := make(map[ObservationKind]bool, maxCalls)
	callOrder := make([]ObservationKind, 0, maxCalls)
	claimCall := func(kind ObservationKind) (bool, string) {
		mu.Lock()
		defer mu.Unlock()
		if len(callOrder) >= maxCalls {
			return false, "The task has reached its read-only observation limit."
		}
		if len(callOrder) == 0 && kind != task.Observation {
			return false, "The first observation must match the assigned primary observation."
		}
		if seen[kind] {
			return false, "This observation kind has already been collected."
		}
		seen[kind] = true
		callOrder = append(callOrder, kind)
		return true, ""
	}
	return tool.Build(tool.Spec{
		Name:        "observe_demo_app",
		Description: "Read the assigned Kubernetes workload using bounded observations.",
		Prompt:      "The namespace and resource are fixed by the assigned transaction. Collect the primary observation first.",
		Schema: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"observation": map[string]any{
					"type": "string",
					"enum": allowedStrings,
				},
			},
			"required":             []string{"observation"},
			"additionalProperties": false,
		},
		ReadOnly:   func(json.RawMessage) bool { return true },
		Concurrent: func(json.RawMessage) bool { return false },
		Permissions: func(_ context.Context, input json.RawMessage, _ permission.Context) permission.Decision {
			parsed, err := decodeObservation(input)
			if err != nil || !allowedMap[parsed] {
				return permission.Denied("only allowed observations for this task are permitted")
			}
			mu.Lock()
			count := len(callOrder)
			alreadySeen := seen[parsed]
			mu.Unlock()
			if count >= maxCalls {
				return permission.Denied("observation call limit exceeded for this task")
			}
			if count == 0 && parsed != task.Observation {
				return permission.Denied("only the primary observation assigned to this task is allowed first")
			}
			if alreadySeen {
				return permission.Denied("duplicate observation is not allowed")
			}
			return permission.Allowed()
		},
		Run: func(ctx context.Context, input json.RawMessage, _ *tool.ToolContext) (tool.Result, error) {
			parsed, err := decodeObservation(input)
			if err != nil || !allowedMap[parsed] {
				return tool.Errorf("An allowed read-only observation is required."), nil
			}
			if ok, reason := claimCall(parsed); !ok {
				return tool.Errorf(reason), nil
			}
			result, err := reader.Observe(ctx, task, parsed)
			if err != nil {
				return tool.Errorf("The assigned observation is temporarily unavailable."), err
			}
			data, err := json.Marshal(result)
			if err != nil || len(data) > 64*1024 {
				return tool.Errorf("The observation response exceeded its size limit."), errors.New("observation exceeds response bound")
			}
			if len(callbacks) > 0 && callbacks[0] != nil {
				callbacks[0](parsed, result)
			}
			return tool.Text(string(data)), nil
		},
	})
}

func decodeObservation(raw json.RawMessage) (ObservationKind, error) {
	var input observeInput
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&input); err != nil {
		return "", err
	}
	var trailing any
	if decoder.Decode(&trailing) != io.EOF {
		return "", errors.New("unexpected trailing observation input")
	}
	switch input.Observation {
	case Readiness, Events, Logs, Rollout, Endpoints, Metrics:
		return input.Observation, nil
	default:
		return "", errors.New("unsupported observation")
	}
}

type mcpQueryInput struct {
	ServerID  string         `json:"serverId"`
	ToolName  string         `json:"toolName"`
	Arguments map[string]any `json:"arguments,omitempty"`
}

func decodeMCPQuery(raw json.RawMessage) (mcpQueryInput, error) {
	var input mcpQueryInput
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&input); err != nil {
		return mcpQueryInput{}, err
	}
	var trailing any
	if decoder.Decode(&trailing) != io.EOF {
		return mcpQueryInput{}, errors.New("unexpected trailing MCP query input")
	}
	return input, nil
}

func mcpQueryTool(task Task, client MCPClient, canRun func() bool) tool.CoreTool {
	allowed := make(map[string]MCPTool, len(task.MCPTools))
	descriptions := make([]string, 0, len(task.MCPTools))
	for _, entry := range task.MCPTools {
		key := entry.ServerID + ":" + entry.Name
		allowed[key] = entry
		descriptions = append(descriptions, fmt.Sprintf("%s/%s (%s): %s", entry.ServerID, entry.Name, entry.ServerName, entry.Description))
	}
	const maxMCPCalls = 2
	var mu sync.Mutex
	calls := 0
	return tool.Build(tool.Spec{
		Name:        "query_mcp_tool",
		Description: "Query an authorized read-only desktop MCP tool after collecting primary Kubernetes observations. Available: " + strings.Join(descriptions, "; "),
		Prompt:      "Only call read-only MCP tools listed in this task if Kubernetes evidence needs external context. Never pass secrets.",
		Schema: map[string]any{
			"type": "object",
			"properties": map[string]any{
				"serverId":  map[string]any{"type": "string"},
				"toolName":  map[string]any{"type": "string"},
				"arguments": map[string]any{"type": "object"},
			},
			"required":             []string{"serverId", "toolName"},
			"additionalProperties": false,
		},
		ReadOnly:   func(json.RawMessage) bool { return true },
		Concurrent: func(json.RawMessage) bool { return false },
		Permissions: func(_ context.Context, raw json.RawMessage, _ permission.Context) permission.Decision {
			if canRun != nil && !canRun() {
				return permission.Denied("primary Kubernetes observation must run before MCP tools")
			}
			parsed, err := decodeMCPQuery(raw)
			if err != nil {
				return permission.Denied("invalid MCP query input")
			}
			if _, ok := allowed[parsed.ServerID+":"+parsed.ToolName]; !ok {
				return permission.Denied("only read-only MCP tools advertised on this task are permitted")
			}
			mu.Lock()
			used := calls
			mu.Unlock()
			if used >= maxMCPCalls {
				return permission.Denied("MCP query limit exceeded for this task")
			}
			return permission.Allowed()
		},
		Run: func(ctx context.Context, raw json.RawMessage, _ *tool.ToolContext) (tool.Result, error) {
			if canRun != nil && !canRun() {
				return tool.Errorf("Collect the primary Kubernetes observation first."), nil
			}
			parsed, err := decodeMCPQuery(raw)
			if err != nil {
				return tool.Errorf("Invalid read-only MCP arguments."), nil
			}
			if _, ok := allowed[parsed.ServerID+":"+parsed.ToolName]; !ok {
				return tool.Errorf("Requested MCP tool is not authorized for this task."), nil
			}
			mu.Lock()
			if calls >= maxMCPCalls {
				mu.Unlock()
				return tool.Errorf("The task has reached its read-only MCP query limit."), nil
			}
			calls++
			mu.Unlock()
			result, err := client.CallMCP(ctx, task, parsed.ServerID, parsed.ToolName, parsed.Arguments)
			if err != nil {
				return tool.Errorf("Read-only MCP tool call failed: " + err.Error()), nil
			}
			data, err := json.Marshal(result)
			if err != nil || len(data) > 48*1024 {
				return tool.Errorf("MCP tool response exceeded its size limit."), nil
			}
			return tool.Text(string(data)), nil
		},
	})
}
