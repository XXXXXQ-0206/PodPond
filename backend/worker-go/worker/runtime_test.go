package worker

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"iter"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"unicode/utf8"

	"github.com/Autumn-27/norma/llm"
	"github.com/Autumn-27/norma/permission"
	"github.com/Autumn-27/norma/tool"
)

type fakeReader struct {
	calls int
}

func (reader *fakeReader) Observe(_ context.Context, task Task, kind ObservationKind) (Observation, error) {
	reader.calls++
	if task.Namespace != AllowedNamespace || task.Target != "order-api" || kind != Readiness {
		return Observation{}, errors.New("scope violation")
	}
	return Observation{
		Output:      map[string]any{"ready": "2/2", "namespace": task.Namespace},
		ResourceRef: []string{"order-api-abc"},
	}, nil
}

type scriptedProvider struct {
	mu             sync.Mutex
	parentCalls    int
	parentTools    []llm.ToolSchema
	parentMessages [][]llm.Message
	parentSystems  [][]string
	childRoles     []string
	childTools     [][]llm.ToolSchema
}

type canceledProvider struct{}

func (canceledProvider) Stream(ctx context.Context, _ llm.CompletionRequest) iter.Seq2[llm.StreamEvent, error] {
	return func(yield func(llm.StreamEvent, error) bool) {
		<-ctx.Done()
		yield(llm.StreamEvent{}, ctx.Err())
	}
}

func (canceledProvider) Complete(context.Context, llm.CompletionRequest) (llm.Message, string, llm.Usage, error) {
	return llm.Message{}, "", llm.Usage{}, errors.New("unexpected non-streaming request")
}

func (provider *scriptedProvider) Stream(_ context.Context, request llm.CompletionRequest) iter.Seq2[llm.StreamEvent, error] {
	provider.mu.Lock()
	if len(request.Tools) == 0 {
		role := "recovery_reviewer"
		if strings.Contains(strings.ToLower(strings.Join(request.System, " ")), "diagnostician") {
			role = "diagnostician"
		}
		provider.childRoles = append(provider.childRoles, role)
		provider.childTools = append(provider.childTools, append([]llm.ToolSchema(nil), request.Tools...))
		provider.mu.Unlock()
		return stream(
			llm.StreamEvent{Type: llm.SETextDelta, Text: "子智能体报告 " + role + " 已复核分配证据。"},
			llm.StreamEvent{Type: llm.SEMessageDelta, StopReason: "end_turn", Usage: llm.Usage{InputTokens: 7, OutputTokens: 5}},
			llm.StreamEvent{Type: llm.SEMessageStop},
		)
	}
	provider.parentCalls++
	call := provider.parentCalls
	if call == 1 {
		provider.parentTools = append([]llm.ToolSchema(nil), request.Tools...)
		provider.parentMessages = append(provider.parentMessages, append([]llm.Message(nil), request.Messages...))
		provider.parentSystems = append(provider.parentSystems, append([]string(nil), request.System...))
	}
	provider.mu.Unlock()
	if call == 1 {
		return stream(
			llm.StreamEvent{Type: llm.SEToolUseStart, ToolID: "tool-1", ToolName: "observe_demo_app"},
			llm.StreamEvent{Type: llm.SEToolInputJSON, Text: `{"observation":"readiness"}`},
			llm.StreamEvent{Type: llm.SEMessageDelta, StopReason: "tool_use"},
			llm.StreamEvent{Type: llm.SEMessageStop},
		)
	}
	if call == 2 {
		return stream(
			llm.StreamEvent{Type: llm.SEToolUseStart, ToolID: "tool-2", ToolName: "delegate_sre_team"},
			llm.StreamEvent{Type: llm.SEToolInputJSON, Text: `{"delegations":[{"agent_type":"diagnostician","prompt":"检查异常证据并判断原因"},{"agent_type":"recovery_reviewer","prompt":"核对恢复状态与安全条件"}]}`},
			llm.StreamEvent{Type: llm.SEMessageDelta, StopReason: "tool_use"},
			llm.StreamEvent{Type: llm.SEMessageStop},
		)
	}
	return stream(
		llm.StreamEvent{Type: llm.SETextDelta, Text: "诊断与恢复复核均已完成。"},
		llm.StreamEvent{Type: llm.SEMessageDelta, StopReason: "end_turn", Usage: llm.Usage{InputTokens: 19, OutputTokens: 12}},
		llm.StreamEvent{Type: llm.SEMessageStop},
	)
}

func (*scriptedProvider) Complete(context.Context, llm.CompletionRequest) (llm.Message, string, llm.Usage, error) {
	return llm.Message{}, "", llm.Usage{}, errors.New("unexpected non-streaming request")
}

func stream(events ...llm.StreamEvent) iter.Seq2[llm.StreamEvent, error] {
	return func(yield func(llm.StreamEvent, error) bool) {
		for _, event := range events {
			if !yield(event, nil) {
				return
			}
		}
	}
}

func TestRunnerUsesOnlyTheInjectedReadOnlyToolAndAssignedScope(t *testing.T) {
	provider := &scriptedProvider{}
	reader := &fakeReader{}
	reporter := &recordingProgress{}
	runner := NewRunner(provider, reader, reporter)
	task := Task{
		ID: "T-thread-17", LeaseToken: "0123456789abcdef0123456789abcdef", Namespace: "demo-app", Target: "order-api",
		Objective: "核对 order-api 是否健康", Observation: Readiness,
	}

	result, err := runner.Run(context.Background(), task)
	if err != nil {
		t.Fatal(err)
	}
	if got := result.Summary; got != "诊断与恢复复核均已完成。" {
		t.Fatalf("unexpected summary: %s", got)
	}
	if result.TaskID != task.ID || reader.calls != 1 {
		t.Fatalf("task scope was not preserved: task=%q calls=%d", result.TaskID, reader.calls)
	}
	if result.Usage.InputTokens != 33 || result.Usage.OutputTokens != 22 {
		t.Fatalf("usage was not returned: %+v", result.Usage)
	}
	if len(result.Trace) != 3 || result.Trace[0].Kind != "tool_call" ||
		result.Trace[1].Kind != "observation" || result.Trace[2].Text != result.Summary {
		t.Fatalf("worker omitted the scoped tool and summary trace: %+v", result.Trace)
	}
	if len(result.AgentTeam) != 2 || result.AgentTeam[0].Role != Diagnostician ||
		result.AgentTeam[1].Role != RecoveryReviewer {
		t.Fatalf("worker omitted the required delegated reports: %+v", result.AgentTeam)
	}
	if len(provider.parentTools) != 2 || provider.parentTools[0].Name != "observe_demo_app" ||
		provider.parentTools[1].Name != "delegate_sre_team" {
		t.Fatalf("lead agent received unexpected tools: %+v", provider.parentTools)
	}
	if provider.parentTools[1].Description != "Run two fixed SRE review agents against the assigned observation. They have no cluster tools." {
		t.Fatalf("team tool description differs from the relay contract: %q", provider.parentTools[1].Description)
	}
	if len(provider.childRoles) != 2 || len(provider.childTools[0]) != 0 || len(provider.childTools[1]) != 0 {
		t.Fatalf("child agents were not isolated from tools: roles=%v tools=%v", provider.childRoles, provider.childTools)
	}
	if result.Usage.InputTokens != 33 || result.Usage.OutputTokens != 22 {
		t.Fatalf("parent and child usage was not aggregated: %+v", result.Usage)
	}
	if updates := reporter.snapshot(); len(updates) != 4 {
		t.Fatalf("expected running and completed progress for both roles: %+v", updates)
	}
	for _, schema := range provider.parentTools {
		if schema.Name == "Bash" || schema.Name == "Read" || schema.Name == "Write" || schema.Name == "Edit" {
			t.Fatalf("agent was given an unauthorized host capability: %s", schema.Name)
		}
	}
	for _, schema := range provider.childTools[0] {
		if schema.Name == "Bash" || schema.Name == "Read" || schema.Name == "Write" || schema.Name == "Edit" {
			t.Fatalf("child agent was given a host capability: %s", schema.Name)
		}
	}
}

func TestDelegationRequiresBothFixedRolesAndCapsPrompts(t *testing.T) {
	state := &teamObservation{ready: true, value: Observation{Output: map[string]any{"ready": "1/1"}}}
	toolInstance := buildTeamAgentTool(&scriptedProvider{}, &recordingProgress{}, Task{
		ID: "T-team-test", LeaseToken: "0123456789abcdef0123456789abcdef", Namespace: AllowedNamespace,
		Target: "order-api", Objective: "inspect", Observation: Readiness,
	}, state)
	call := func(input string) tool.Result {
		result, err := toolInstance.Call(context.Background(), []byte(input), nil)
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	if result := call(`{"delegations":[{"agent_type":"diagnostician","prompt":"check"},{"agent_type":"diagnostician","prompt":"again"}]}`); !result.IsError {
		t.Fatal("duplicate agent role was accepted")
	}
	if result := call(`{"delegations":[{"agent_type":"diagnostician","prompt":"check"},{"agent_type":"recovery_reviewer","prompt":""}]}`); !result.IsError {
		t.Fatal("empty assigned prompt was accepted")
	}
	if result := call(`{"delegations":[{"agent_type":"diagnostician","prompt":"` + strings.Repeat("x", maxDelegationPromptRunes+1) +
		`"},{"agent_type":"recovery_reviewer","prompt":"review"}]}`); !result.IsError {
		t.Fatal("oversized delegated prompt was accepted")
	}
}

func TestDelegationCannotRunBeforeObservationAndOnlyRunsOnce(t *testing.T) {
	state := &teamObservation{}
	provider := &scriptedProvider{}
	reporter := &recordingProgress{}
	delegate := buildTeamAgentTool(provider, reporter, Task{
		ID: "T-team-order", LeaseToken: "1123456789abcdef0123456789abcdef", Namespace: AllowedNamespace,
		Target: "order-api", Objective: "inspect", Observation: Readiness,
	}, state)
	input := []byte(`{"delegations":[{"agent_type":"diagnostician","prompt":"check"},{"agent_type":"recovery_reviewer","prompt":"review"}]}`)
	if result, err := delegate.Call(context.Background(), input, nil); err != nil || !result.IsError {
		t.Fatalf("delegation without assigned observation should fail: result=%+v error=%v", result, err)
	}
	state.record(Observation{Output: map[string]any{"ready": "1/1"}})
	if result, err := delegate.Call(context.Background(), input, nil); err != nil || result.IsError {
		t.Fatalf("delegation with both fixed roles should succeed: result=%+v error=%v", result, err)
	}
	if result, err := delegate.Call(context.Background(), input, nil); err != nil || !result.IsError {
		t.Fatalf("delegation was allowed more than once: result=%+v error=%v", result, err)
	}
}

type recordingProgress struct {
	mu      sync.Mutex
	updates []AgentUpdate
}

func (recorder *recordingProgress) AgentProgress(_ context.Context, _ Task, update AgentUpdate) error {
	recorder.mu.Lock()
	defer recorder.mu.Unlock()
	recorder.updates = append(recorder.updates, update)
	return nil
}

func (recorder *recordingProgress) snapshot() []AgentUpdate {
	recorder.mu.Lock()
	defer recorder.mu.Unlock()
	return append([]AgentUpdate(nil), recorder.updates...)
}

func TestTaskRejectsCrossNamespaceAndUnknownObservation(t *testing.T) {
	task := Task{ID: "T-thread-1", LeaseToken: "1123456789abcdef0123456789abcdef", Namespace: "kube-system", Target: "api",
		Objective: "check", Observation: Readiness}
	if task.Validate() == nil {
		t.Fatal("cross-namespace task was accepted")
	}
	task.Namespace = "demo-app"
	task.Observation = "patch"
	if task.Validate() == nil {
		t.Fatal("unknown observation was accepted")
	}
}

func TestWorkerCancellationStopsBeforeAnyToolCall(t *testing.T) {
	reader := &fakeReader{}
	task := Task{ID: "T-canceled", LeaseToken: "4123456789abcdef0123456789abcdef", Namespace: AllowedNamespace,
		Target: "order-api", Objective: "inspect", Observation: Readiness}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err := NewRunner(canceledProvider{}, reader).Run(ctx, task)
	if err == nil || reader.calls != 0 {
		t.Fatalf("canceled worker called a tool: calls=%d, error=%v", reader.calls, err)
	}
}

func TestObservationToolIsReadOnlyScopedAndSingleUse(t *testing.T) {
	reader := &fakeReader{}
	task := Task{ID: "T-thread-3", LeaseToken: "3123456789abcdef0123456789abcdef", Namespace: AllowedNamespace, Target: "order-api",
		Objective: "inspect", Observation: Readiness}
	toolInstance := observationTool(task, reader)
	input := json.RawMessage(`{"observation":"readiness"}`)
	if !toolInstance.IsReadOnly(input) {
		t.Fatal("Kubernetes observation is not marked read-only")
	}
	if toolInstance.IsConcurrencySafe(input) {
		t.Fatal("one-shot task observation unexpectedly permits parallel execution")
	}
	ctx := context.Background()
	extra := json.RawMessage(`{"observation":"readiness","namespace":"kube-system"}`)
	if got := toolInstance.CheckPermissions(ctx, extra, permission.Context{Mode: permission.ModePlan}); got.Behavior != permission.Deny {
		t.Fatalf("model-controlled namespace was accepted: %+v", got)
	}
	if got := toolInstance.CheckPermissions(ctx, input, permission.Context{Mode: permission.ModePlan}); got.Behavior != permission.Allow {
		t.Fatalf("assigned read-only observation was not allowed: %+v", got)
	}
	if _, err := toolInstance.Call(ctx, input, nil); err != nil {
		t.Fatal(err)
	}
	second, err := toolInstance.Call(ctx, input, nil)
	if err != nil {
		t.Fatal(err)
	}
	if !second.IsError || reader.calls != 1 {
		t.Fatalf("observation ran more than once: isError=%v calls=%d", second.IsError, reader.calls)
	}
}

type drilldownReader struct {
	mu    sync.Mutex
	kinds []ObservationKind
}

func (reader *drilldownReader) Observe(_ context.Context, _ Task, kind ObservationKind) (Observation, error) {
	reader.mu.Lock()
	reader.kinds = append(reader.kinds, kind)
	reader.mu.Unlock()
	return Observation{
		Output:      map[string]any{"kind": string(kind), "ready": "0/1"},
		ResourceRef: []string{"order-api-" + string(kind)},
	}, nil
}

type drilldownProvider struct {
	mu          sync.Mutex
	parentCalls int
}

func (provider *drilldownProvider) Stream(_ context.Context, request llm.CompletionRequest) iter.Seq2[llm.StreamEvent, error] {
	if len(request.Tools) == 0 {
		return stream(
			llm.StreamEvent{Type: llm.SETextDelta, Text: "已完成多维度观测综合分析。"},
			llm.StreamEvent{Type: llm.SEMessageDelta, StopReason: "end_turn", Usage: llm.Usage{InputTokens: 9, OutputTokens: 6}},
			llm.StreamEvent{Type: llm.SEMessageStop},
		)
	}
	provider.mu.Lock()
	provider.parentCalls++
	call := provider.parentCalls
	provider.mu.Unlock()
	switch call {
	case 1:
		return stream(
			llm.StreamEvent{Type: llm.SEToolUseStart, ToolID: "obs-1", ToolName: "observe_demo_app"},
			llm.StreamEvent{Type: llm.SEToolInputJSON, Text: `{"observation":"readiness"}`},
			llm.StreamEvent{Type: llm.SEMessageDelta, StopReason: "tool_use"},
			llm.StreamEvent{Type: llm.SEMessageStop},
		)
	case 2:
		return stream(
			llm.StreamEvent{Type: llm.SEToolUseStart, ToolID: "obs-2", ToolName: "observe_demo_app"},
			llm.StreamEvent{Type: llm.SEToolInputJSON, Text: `{"observation":"logs"}`},
			llm.StreamEvent{Type: llm.SEMessageDelta, StopReason: "tool_use"},
			llm.StreamEvent{Type: llm.SEMessageStop},
		)
	case 3:
		return stream(
			llm.StreamEvent{Type: llm.SEToolUseStart, ToolID: "team-1", ToolName: "delegate_sre_team"},
			llm.StreamEvent{Type: llm.SEToolInputJSON, Text: `{"delegations":[{"agent_type":"diagnostician","prompt":"结合就绪与日志判断问题"},{"agent_type":"recovery_reviewer","prompt":"核对恢复方案"}]}`},
			llm.StreamEvent{Type: llm.SEMessageDelta, StopReason: "tool_use"},
			llm.StreamEvent{Type: llm.SEMessageStop},
		)
	default:
		return stream(
			llm.StreamEvent{Type: llm.SETextDelta, Text: "就绪与日志多步钻取已完成。"},
			llm.StreamEvent{Type: llm.SEMessageDelta, StopReason: "end_turn", Usage: llm.Usage{InputTokens: 20, OutputTokens: 10}},
			llm.StreamEvent{Type: llm.SEMessageStop},
		)
	}
}

func (*drilldownProvider) Complete(context.Context, llm.CompletionRequest) (llm.Message, string, llm.Usage, error) {
	return llm.Message{}, "", llm.Usage{}, errors.New("unexpected non-streaming request")
}

func TestRunnerAllowsBoundedDrilldownObservationsWhenAuthorized(t *testing.T) {
	reader := &drilldownReader{}
	provider := &drilldownProvider{}
	reporter := &recordingProgress{}
	runner := NewRunner(provider, reader, reporter)
	task := Task{
		ID:                  "T-drilldown-1",
		LeaseToken:          "4123456789abcdef0123456789abcdef",
		Namespace:           AllowedNamespace,
		Target:              "order-api",
		Objective:           "排查 order-api 异常",
		Observation:         Readiness,
		AllowedObservations: []ObservationKind{Readiness, Events, Logs},
	}

	result, err := runner.Run(context.Background(), task)
	if err != nil {
		t.Fatal(err)
	}
	if len(reader.kinds) != 2 || reader.kinds[0] != Readiness || reader.kinds[1] != Logs {
		t.Fatalf("unexpected drilldown sequence: %+v", reader.kinds)
	}
	if len(result.Trace) != 5 || len(result.ResourceRef) != 2 {
		t.Fatalf("unexpected drilldown trace or refs: trace=%d refs=%+v", len(result.Trace), result.ResourceRef)
	}
}

type emptyRefsReader struct{}

func (emptyRefsReader) Observe(context.Context, Task, ObservationKind) (Observation, error) {
	return Observation{
		Output:      map[string]any{"pods": []any{}},
		ResourceRef: []string{},
	}, nil
}

func TestRunnerPreservesEmptyObservationResourceRefsInSerializedTrace(t *testing.T) {
	runner := NewRunner(&scriptedProvider{}, emptyRefsReader{}, &recordingProgress{})
	task := Task{
		ID:          "T-empty-refs",
		LeaseToken:  "4123456789abcdef0123456789abcdef",
		Namespace:   AllowedNamespace,
		Target:      "redis-store",
		Objective:   "排查 redis-store 异常",
		Observation: Readiness,
	}

	result, err := runner.Run(context.Background(), task)
	if err != nil {
		t.Fatal(err)
	}
	encoded, err := json.Marshal(result)
	if err != nil {
		t.Fatal(err)
	}
	var decoded struct {
		Trace []map[string]any `json:"trace"`
	}
	if err := json.Unmarshal(encoded, &decoded); err != nil {
		t.Fatal(err)
	}
	if len(decoded.Trace) != 3 {
		t.Fatalf("expected 3 trace entries, got %d", len(decoded.Trace))
	}
	if _, exists := decoded.Trace[0]["resourceRefs"]; exists {
		t.Fatalf("tool_call trace unexpectedly carried resourceRefs: %s", encoded)
	}
	rawRefs, exists := decoded.Trace[1]["resourceRefs"]
	if !exists {
		t.Fatalf("observation trace omitted empty resourceRefs: %s", encoded)
	}
	refs, ok := rawRefs.([]any)
	if !ok || len(refs) != 0 {
		t.Fatalf("expected empty slice for observation resourceRefs, got %#v", rawRefs)
	}
	if _, exists := decoded.Trace[2]["resourceRefs"]; exists {
		t.Fatalf("summary trace unexpectedly carried resourceRefs: %s", encoded)
	}
}

func TestTaskRespectsCustomAllowedNamespaceAndDynamicSuggestions(t *testing.T) {
	t.Setenv("PODPOND_ALLOWED_NAMESPACE", "shop-prod")
	if EffectiveAllowedNamespace() != "shop-prod" {
		t.Fatalf("expected custom allowed namespace, got %q", EffectiveAllowedNamespace())
	}
	task := Task{
		ID: "T-shop-1", LeaseToken: "1123456789abcdef0123456789abcdef",
		Namespace: "shop-prod", Target: "checkout-api", Objective: "inspect checkout-api", Observation: Readiness,
	}
	if err := task.Validate(); err != nil {
		t.Fatalf("expected custom namespace task to validate, got: %v", err)
	}
	summary, suggestion := parseSummary(`{"summary":"结账服务需要扩容。","suggestion":{"kind":"scale","replicas":5}}`, "checkout-api")
	if suggestion == nil || suggestion.Kind != "scale" || suggestion.Replicas != 5 || summary == "" {
		t.Fatalf("expected dynamic workload scale suggestion, got summary=%q suggestion=%+v", summary, suggestion)
	}
}

type mcpFakeReader struct {
	fakeReader
	mcpCalls []string
}

func (r *mcpFakeReader) CallMCP(_ context.Context, _ Task, serverID, toolName string, arguments map[string]any) (map[string]any, error) {
	r.mcpCalls = append(r.mcpCalls, serverID+"/"+toolName)
	return map[string]any{
		"serverId": serverID, "toolName": toolName, "content": map[string]any{"arg": arguments["q"], "hits": 2},
	}, nil
}

type mcpScriptedProvider struct {
	mu          sync.Mutex
	parentCalls int
}

func (p *mcpScriptedProvider) Stream(_ context.Context, req llm.CompletionRequest) iter.Seq2[llm.StreamEvent, error] {
	if len(req.Tools) == 0 {
		return stream(
			llm.StreamEvent{Type: llm.SETextDelta, Text: "子智能体结合 MCP 证据完成核查。"},
			llm.StreamEvent{Type: llm.SEMessageDelta, StopReason: "end_turn", Usage: llm.Usage{InputTokens: 6, OutputTokens: 4}},
			llm.StreamEvent{Type: llm.SEMessageStop},
		)
	}
	p.mu.Lock()
	p.parentCalls++
	call := p.parentCalls
	p.mu.Unlock()
	switch call {
	case 1:
		return stream(
			llm.StreamEvent{Type: llm.SEToolUseStart, ToolID: "obs-1", ToolName: "observe_demo_app"},
			llm.StreamEvent{Type: llm.SEToolInputJSON, Text: `{"observation":"readiness"}`},
			llm.StreamEvent{Type: llm.SEMessageDelta, StopReason: "tool_use"},
			llm.StreamEvent{Type: llm.SEMessageStop},
		)
	case 2:
		return stream(
			llm.StreamEvent{Type: llm.SEToolUseStart, ToolID: "mcp-1", ToolName: "query_mcp_tool"},
			llm.StreamEvent{Type: llm.SEToolInputJSON, Text: `{"serverId":"mcp-1234","toolName":"query_promql","arguments":{"q":"up"}}`},
			llm.StreamEvent{Type: llm.SEMessageDelta, StopReason: "tool_use"},
			llm.StreamEvent{Type: llm.SEMessageStop},
		)
	case 3:
		return stream(
			llm.StreamEvent{Type: llm.SEToolUseStart, ToolID: "team-1", ToolName: "delegate_sre_team"},
			llm.StreamEvent{Type: llm.SEToolInputJSON, Text: `{"delegations":[{"agent_type":"diagnostician","prompt":"结合 MCP 核对异常"},{"agent_type":"recovery_reviewer","prompt":"复核安全性"}]}`},
			llm.StreamEvent{Type: llm.SEMessageDelta, StopReason: "tool_use"},
			llm.StreamEvent{Type: llm.SEMessageStop},
		)
	default:
		return stream(
			llm.StreamEvent{Type: llm.SETextDelta, Text: "结合只读 MCP 工具排查完成。"},
			llm.StreamEvent{Type: llm.SEMessageDelta, StopReason: "end_turn", Usage: llm.Usage{InputTokens: 12, OutputTokens: 8}},
			llm.StreamEvent{Type: llm.SEMessageStop},
		)
	}
}

func (*mcpScriptedProvider) Complete(context.Context, llm.CompletionRequest) (llm.Message, string, llm.Usage, error) {
	return llm.Message{}, "", llm.Usage{}, errors.New("unexpected non-streaming request")
}

func TestRunnerExecutesAuthorizedReadOnlyMCPToolWhenAdvertised(t *testing.T) {
	t.Setenv("PODPOND_ALLOWED_NAMESPACE", "demo-app")
	reader := &mcpFakeReader{}
	provider := &mcpScriptedProvider{}
	reporter := &recordingProgress{}
	runner := NewRunner(provider, reader, reporter)
	task := Task{
		ID: "T-mcp-1", LeaseToken: "0123456789abcdef0123456789abcdef",
		Namespace: "demo-app", Target: "order-api", Objective: "排查 order-api", Observation: Readiness,
		MCPTools: []MCPTool{{ServerID: "mcp-1234", ServerName: "prom", Name: "query_promql", Description: "Read PromQL"}},
	}
	res, err := runner.Run(context.Background(), task)
	if err != nil {
		t.Fatal(err)
	}
	if len(reader.mcpCalls) != 1 || reader.mcpCalls[0] != "mcp-1234/query_promql" {
		t.Fatalf("unexpected MCP calls: %+v", reader.mcpCalls)
	}
	if len(res.Trace) != 5 || res.Trace[2].Kind != "mcp_tool_call" || res.Trace[3].Kind != "mcp_tool_observation" {
		t.Fatalf("expected MCP entries in trace, got: %+v", res.Trace)
	}
}

func TestParseSummaryExtractsTrailingJSONCodeBlock(t *testing.T) {
	proseWithFence := "## 事件摘要\n\n**结论**：容器入口找不到 python。\n\n```json\n{\n  \"summary\": \"demo-app/order-api 将镜像误改为 redis:7.4-alpine 导致 StartError，须回滚镜像。\",\n  \"suggestion\": {\"kind\": \"rollback_image\"}\n}\n```"
	summary, suggestion := parseSummary(proseWithFence, "order-api")
	if summary != "demo-app/order-api 将镜像误改为 redis:7.4-alpine 导致 StartError，须回滚镜像。" {
		t.Fatalf("unexpected extracted summary: %q", summary)
	}
	if suggestion == nil || suggestion.Kind != "rollback_image" {
		t.Fatalf("expected rollback_image suggestion, got %+v", suggestion)
	}

	plainFence := "分析完成。\n```\n{\"summary\":\"内存超限触发 OOMKilled。\",\"suggestion\":{\"kind\":\"increase_memory_limit\",\"memoryMiB\":256}}\n```"
	summary2, suggestion2 := parseSummary(plainFence, "order-api")
	if summary2 != "内存超限触发 OOMKilled。" || suggestion2 == nil || suggestion2.Kind != "increase_memory_limit" || suggestion2.MemoryMiB != 256 {
		t.Fatalf("unexpected plain fence parse: %q %+v", summary2, suggestion2)
	}

	bareTrailingJSON := "分析完成，详见下列结构化输出：\n{\"summary\":\"需要人工确认镜像。\",\"suggestion\":{\"kind\":\"rollback_image\"}}"
	summary3, suggestion3 := parseSummary(bareTrailingJSON, "order-api")
	if summary3 != "需要人工确认镜像。" || suggestion3 == nil || suggestion3.Kind != "rollback_image" {
		t.Fatalf("unexpected bare trailing JSON parse: %q %+v", summary3, suggestion3)
	}
}

func TestRunnerAppliesThinkingLevelAndOperatorAttachments(t *testing.T) {
	t.Setenv("PODPOND_ALLOWED_NAMESPACE", "demo-app")
	provider := &scriptedProvider{}
	runner := NewRunner(provider, &fakeReader{}, &recordingProgress{})
	task := Task{
		ID: "T-think-ultra", LeaseToken: "0123456789abcdef0123456789abcdef",
		Namespace: "demo-app", Target: "order-api", Objective: "检查 order-api", Observation: Readiness,
		AllowedObservations: []ObservationKind{Readiness, Events},
		ThinkingLevel:       "ultra",
		Attachments: []TaskAttachment{
			{Name: "pod.yaml", Kind: "text", MimeType: "application/yaml", Size: 22, Content: "memory: 128Mi"},
		},
	}
	if _, err := runner.Run(context.Background(), task); err != nil {
		t.Fatalf("ultra task with attachment failed: %v", err)
	}
	encodedMsgs, _ := json.Marshal(provider.parentMessages)
	if !strings.Contains(string(encodedMsgs), "pod.yaml") {
		t.Fatalf("expected attachment content in parent prompt: %s", encodedMsgs)
	}
	if len(provider.parentSystems) == 0 || !strings.Contains(strings.Join(provider.parentSystems[0], "\n"), "ULTRA") {
		t.Fatalf("expected ULTRA thinking guidance in system prompt: %+v", provider.parentSystems)
	}
	if err := (Task{
		ID: "T-bad-think", LeaseToken: "0123456789abcdef0123456789abcdef",
		Namespace: "demo-app", Target: "order-api", Objective: "check", Observation: Readiness,
		ThinkingLevel: "invalid_tier",
	}).Validate(); err == nil {
		t.Fatal("expected invalid thinkingLevel to fail validation")
	}
}

type scriptedScopedProvider struct {
	*scriptedProvider
	requestedModels []string
}

func (p *scriptedScopedProvider) WithModel(model string) llm.Provider {
	p.requestedModels = append(p.requestedModels, model)
	return p.scriptedProvider
}

func TestRunnerRoutesExplicitTaskModelAndHeader(t *testing.T) {
	t.Setenv("PODPOND_ALLOWED_NAMESPACE", "demo-app")
	if err := (Task{
		ID: "T-bad-model", LeaseToken: "0123456789abcdef0123456789abcdef",
		Namespace: "demo-app", Target: "order-api", Objective: "check", Observation: Readiness,
		Model: "bad model!",
	}).Validate(); err == nil {
		t.Fatal("expected invalid task model to fail validation")
	}

	scoped := &scriptedScopedProvider{scriptedProvider: &scriptedProvider{}}
	runner := NewRunner(scoped, &fakeReader{}, &recordingProgress{})
	task := Task{
		ID: "T-model-v41", LeaseToken: "0123456789abcdef0123456789abcdef",
		Namespace: "demo-app", Target: "order-api", Objective: "检查 order-api", Observation: Readiness,
		Model: "deepseek-v4.1",
	}
	if _, err := runner.Run(context.Background(), task); err != nil {
		t.Fatalf("model-routed task failed: %v", err)
	}
	if len(scoped.requestedModels) != 1 || scoped.requestedModels[0] != "deepseek-v4.1" {
		t.Fatalf("expected WithModel(deepseek-v4.1), got %+v", scoped.requestedModels)
	}

	var gotHeader string
	var gotBodyModel string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotHeader = r.Header.Get("X-PodPond-Requested-Model")
		var payload map[string]any
		_ = json.NewDecoder(r.Body).Decode(&payload)
		if m, ok := payload["model"].(string); ok {
			gotBodyModel = m
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"id":"chat-1","choices":[{"finish_reason":"stop","message":{"role":"assistant","content":"ok"}}],"usage":{"prompt_tokens":1,"completion_tokens":1}}`))
	}))
	defer server.Close()

	baseProvider, err := NewRelayProvider(server.URL, "relay-secret-token", "deepseek-flash")
	if err != nil {
		t.Fatalf("NewRelayProvider failed: %v", err)
	}
	routed := baseProvider.(ModelScopedProvider).WithModel("deepseek-v4.1")
	_, _, _, err = routed.Complete(context.Background(), llm.CompletionRequest{
		Messages: []llm.Message{llm.UserText("hi")},
	})
	if err != nil {
		t.Fatalf("routed Complete failed: %v", err)
	}
	if gotHeader != "deepseek-v4.1" || gotBodyModel != "deepseek-v4.1" {
		t.Fatalf("expected X-PodPond-Requested-Model=deepseek-v4.1 and body model=deepseek-v4.1, got header=%q body=%q", gotHeader, gotBodyModel)
	}
}

func TestMCPToolDescriptionCappedAndOnlyRegisteredWhenAdvertised(t *testing.T) {
	t.Setenv("PODPOND_ALLOWED_NAMESPACE", "demo-app")

	// 1. When MCPTools is empty, even if reader implements MCPClient, only 2 tools are registered.
	providerNoMCP := &scriptedProvider{}
	readerNoMCP := &mcpFakeReader{}
	runnerNoMCP := NewRunner(providerNoMCP, readerNoMCP, &recordingProgress{})
	taskNoMCP := Task{
		ID: "T-no-mcp", LeaseToken: "0123456789abcdef0123456789abcdef",
		Namespace: "demo-app", Target: "order-api", Objective: "排查 order-api", Observation: Readiness,
	}
	if _, err := runnerNoMCP.Run(context.Background(), taskNoMCP); err != nil {
		t.Fatalf("task without MCP tools failed: %v", err)
	}
	if len(providerNoMCP.parentTools) != 2 {
		t.Fatalf("expected exactly 2 tools when MCPTools is empty, got %d: %+v", len(providerNoMCP.parentTools), providerNoMCP.parentTools)
	}

	// 2. When 8 MCP tools with long Chinese descriptions (500+ runes each) are advertised,
	//    query_mcp_tool description must be <= 900 UTF-8 runes and valid UTF-8.
	longDesc := strings.Repeat("只读监控查询工具描述", 55) // 550 runes, 1650 bytes
	mcpTools := make([]MCPTool, 8)
	for i := range mcpTools {
		mcpTools[i] = MCPTool{
			ServerID:    fmt.Sprintf("mcp-srv-%02d", i),
			ServerName:  fmt.Sprintf("监控服务%d", i),
			Name:        fmt.Sprintf("query_metric_%d", i),
			Description: longDesc,
		}
	}
	taskWithManyMCP := Task{
		ID: "T-many-mcp", LeaseToken: "0123456789abcdef0123456789abcdef",
		Namespace: "demo-app", Target: "order-api", Objective: "排查 order-api", Observation: Readiness,
		MCPTools: mcpTools,
	}
	if err := taskWithManyMCP.Validate(); err != nil {
		t.Fatalf("valid 8 MCP tools failed validation: %v", err)
	}
	toolInstance := mcpQueryTool(taskWithManyMCP, &mcpFakeReader{}, func() bool { return true })
	desc := toolInstance.Description()
	if !utf8.ValidString(desc) {
		t.Fatalf("MCP tool description is not valid UTF-8")
	}
	if runeCount := utf8.RuneCountInString(desc); runeCount > 900 {
		t.Fatalf("MCP tool description exceeded 900 runes: got %d runes (%d bytes)", runeCount, len(desc))
	}
}

type maxTraceFakeReader struct {
	obsCalls []ObservationKind
	mcpCalls []string
}

func (r *maxTraceFakeReader) Observe(_ context.Context, _ Task, kind ObservationKind) (Observation, error) {
	r.obsCalls = append(r.obsCalls, kind)
	return Observation{
		Output:      map[string]any{"kind": string(kind), "ready": "1/2"},
		ResourceRef: []string{"order-api-" + string(kind)},
	}, nil
}

func (r *maxTraceFakeReader) CallMCP(_ context.Context, _ Task, serverID, toolName string, arguments map[string]any) (map[string]any, error) {
	r.mcpCalls = append(r.mcpCalls, serverID+"/"+toolName)
	return map[string]any{"serverId": serverID, "toolName": toolName, "content": arguments}, nil
}

type sequenceProvider struct {
	mu              sync.Mutex
	parentTurn      int
	parentTurns     [][]llm.StreamEvent
	childTurns      [][]llm.StreamEvent
	childCallCount  int
	childTurnsByKey map[string][][]llm.StreamEvent
	childCallsByKey map[string]int
	parentTools     []llm.ToolSchema
	parentMessages  [][]llm.Message
	parentSystems   [][]string
	childPrompts    []string
}

func (p *sequenceProvider) Stream(_ context.Context, req llm.CompletionRequest) iter.Seq2[llm.StreamEvent, error] {
	p.mu.Lock()
	defer p.mu.Unlock()
	if len(req.Tools) == 0 {
		firstPrompt := ""
		if len(req.Messages) > 0 && len(req.Messages[0].Content) > 0 {
			firstPrompt = req.Messages[0].Content[0].Text
			p.childPrompts = append(p.childPrompts, firstPrompt)
		}
		if len(p.childTurnsByKey) > 0 {
			if p.childCallsByKey == nil {
				p.childCallsByKey = make(map[string]int)
			}
			for key, turns := range p.childTurnsByKey {
				if strings.Contains(firstPrompt, key) && len(turns) > 0 {
					idx := p.childCallsByKey[key]
					if idx >= len(turns) {
						idx = len(turns) - 1
					}
					p.childCallsByKey[key] = idx + 1
					return stream(turns[idx]...)
				}
			}
		}
		if len(p.childTurns) > 0 {
			idx := p.childCallCount
			if idx >= len(p.childTurns) {
				idx = len(p.childTurns) - 1
			}
			p.childCallCount++
			return stream(p.childTurns[idx]...)
		}
		return stream(
			llm.StreamEvent{Type: llm.SETextDelta, Text: "子智能体已完成只读核查。"},
			llm.StreamEvent{Type: llm.SEMessageDelta, StopReason: "end_turn", Usage: llm.Usage{InputTokens: 5, OutputTokens: 4}},
			llm.StreamEvent{Type: llm.SEMessageStop},
		)
	}
	if p.parentTurn == 0 {
		p.parentTools = append([]llm.ToolSchema(nil), req.Tools...)
		p.parentMessages = append(p.parentMessages, append([]llm.Message(nil), req.Messages...))
		p.parentSystems = append(p.parentSystems, append([]string(nil), req.System...))
	}
	idx := p.parentTurn
	p.parentTurn++
	if idx >= len(p.parentTurns) {
		return stream(
			llm.StreamEvent{Type: llm.SETextDelta, Text: "最终总结。"},
			llm.StreamEvent{Type: llm.SEMessageDelta, StopReason: "end_turn", Usage: llm.Usage{InputTokens: 10, OutputTokens: 8}},
			llm.StreamEvent{Type: llm.SEMessageStop},
		)
	}
	return stream(p.parentTurns[idx]...)
}

func (*sequenceProvider) Complete(context.Context, llm.CompletionRequest) (llm.Message, string, llm.Usage, error) {
	return llm.Message{}, "", llm.Usage{}, errors.New("unexpected non-streaming call")
}

func TestRunnerAllowsUpToElevenTraceEventsThreeObsTwoMCPAndSummary(t *testing.T) {
	t.Setenv("PODPOND_ALLOWED_NAMESPACE", "demo-app")
	reader := &maxTraceFakeReader{}
	provider := &sequenceProvider{
		parentTurns: [][]llm.StreamEvent{
			{
				{Type: llm.SEToolUseStart, ToolID: "obs-1", ToolName: "observe_demo_app"},
				{Type: llm.SEToolInputJSON, Text: `{"observation":"readiness"}`},
				{Type: llm.SEMessageDelta, StopReason: "tool_use"},
				{Type: llm.SEMessageStop},
			},
			{
				{Type: llm.SEToolUseStart, ToolID: "obs-2", ToolName: "observe_demo_app"},
				{Type: llm.SEToolInputJSON, Text: `{"observation":"events"}`},
				{Type: llm.SEMessageDelta, StopReason: "tool_use"},
				{Type: llm.SEMessageStop},
			},
			{
				{Type: llm.SEToolUseStart, ToolID: "obs-3", ToolName: "observe_demo_app"},
				{Type: llm.SEToolInputJSON, Text: `{"observation":"logs"}`},
				{Type: llm.SEMessageDelta, StopReason: "tool_use"},
				{Type: llm.SEMessageStop},
			},
			{
				{Type: llm.SEToolUseStart, ToolID: "mcp-1", ToolName: "query_mcp_tool"},
				{Type: llm.SEToolInputJSON, Text: `{"serverId":"mcp-1234","toolName":"query_promql","arguments":{"q":"up"}}`},
				{Type: llm.SEMessageDelta, StopReason: "tool_use"},
				{Type: llm.SEMessageStop},
			},
			{
				{Type: llm.SEToolUseStart, ToolID: "mcp-2", ToolName: "query_mcp_tool"},
				{Type: llm.SEToolInputJSON, Text: `{"serverId":"mcp-1234","toolName":"query_promql","arguments":{"q":"cpu"}}`},
				{Type: llm.SEMessageDelta, StopReason: "tool_use"},
				{Type: llm.SEMessageStop},
			},
			{
				{Type: llm.SEToolUseStart, ToolID: "team-1", ToolName: "delegate_sre_team"},
				{Type: llm.SEToolInputJSON, Text: `{"delegations":[{"agent_type":"diagnostician","prompt":"分析原因"},{"agent_type":"recovery_reviewer","prompt":"复核恢复"}]}`},
				{Type: llm.SEMessageDelta, StopReason: "tool_use"},
				{Type: llm.SEMessageStop},
			},
			{
				{Type: llm.SETextDelta, Text: "已完成 3 次观测和 2 次 MCP 查询的综合诊断。"},
				{Type: llm.SEMessageDelta, StopReason: "end_turn", Usage: llm.Usage{InputTokens: 30, OutputTokens: 20}},
				{Type: llm.SEMessageStop},
			},
		},
	}
	task := Task{
		ID: "T-trace-11", LeaseToken: "0123456789abcdef0123456789abcdef",
		Namespace: "demo-app", Target: "order-api", Objective: "全面排查 order-api", Observation: Readiness,
		AllowedObservations: []ObservationKind{Readiness, Events, Logs, Rollout},
		MCPTools:            []MCPTool{{ServerID: "mcp-1234", ServerName: "prom", Name: "query_promql", Description: "Read PromQL"}},
	}
	res, err := NewRunner(provider, reader, &recordingProgress{}).Run(context.Background(), task)
	if err != nil {
		t.Fatalf("expected 3 obs + 2 MCP + summary (11 trace events) to succeed, got: %v", err)
	}
	if len(res.Trace) != 11 {
		t.Fatalf("expected 11 trace events, got %d: %+v", len(res.Trace), res.Trace)
	}
}

type largeObservationReader struct {
	obs Observation
}

func (r *largeObservationReader) Observe(_ context.Context, _ Task, _ ObservationKind) (Observation, error) {
	return r.obs, nil
}

func TestRunnerHandlesLargeObservation30To64KiBAndCompactsChildEvidence(t *testing.T) {
	t.Setenv("PODPOND_ALLOWED_NAMESPACE", "demo-app")
	logLines := make([]string, 0, 55)
	for i := 0; i < 55; i++ {
		logLines = append(logLines, fmt.Sprintf("2026-12-20T04:00:%02dZ ERROR order-api 内存分配异常导致 OOMKilled 详情=%s", i%60, strings.Repeat("排查日志内容", 42)))
	}
	largeObs := Observation{
		Output: map[string]any{
			"status":       "CrashLoopBackOff",
			"ready":        "0/2",
			"oomKilled":    true,
			"restartCount": 7,
			"logs":         logLines,
		},
		ResourceRef: []string{"order-api-pod-1", "order-api-pod-2"},
		SpillRef:    "spill-large-1",
	}
	raw, err := json.Marshal(largeObs)
	if err != nil {
		t.Fatal(err)
	}
	if len(raw) <= 30_000 || len(raw) >= 64*1024 {
		t.Fatalf("test fixture must be in 30..64 KiB range, got %d bytes", len(raw))
	}

	provider := &sequenceProvider{
		parentTurns: [][]llm.StreamEvent{
			{
				{Type: llm.SEToolUseStart, ToolID: "obs-large", ToolName: "observe_demo_app"},
				{Type: llm.SEToolInputJSON, Text: `{"observation":"readiness"}`},
				{Type: llm.SEMessageDelta, StopReason: "tool_use"},
				{Type: llm.SEMessageStop},
			},
			{
				{Type: llm.SEToolUseStart, ToolID: "team-large", ToolName: "delegate_sre_team"},
				{Type: llm.SEToolInputJSON, Text: `{"delegations":[{"agent_type":"diagnostician","prompt":"定位根因"},{"agent_type":"recovery_reviewer","prompt":"检查恢复安全性"}]}`},
				{Type: llm.SEMessageDelta, StopReason: "tool_use"},
				{Type: llm.SEMessageStop},
			},
			{
				{Type: llm.SETextDelta, Text: "order-api 因 OOMKilled 进入 CrashLoopBackOff，建议调高内存限制。"},
				{Type: llm.SEMessageDelta, StopReason: "end_turn", Usage: llm.Usage{InputTokens: 40, OutputTokens: 25}},
				{Type: llm.SEMessageStop},
			},
		},
	}
	task := Task{
		ID: "T-large-obs", LeaseToken: "0123456789abcdef0123456789abcdef",
		Namespace: "demo-app", Target: "order-api", Objective: "分析 order-api 大日志观测", Observation: Readiness,
	}
	res, err := NewRunner(provider, &largeObservationReader{obs: largeObs}, &recordingProgress{}).Run(context.Background(), task)
	if err != nil {
		t.Fatalf("expected 30-64 KiB observation to succeed without Norma truncation or delegation limit failure, got: %v", err)
	}
	if res.SpillRef != "spill-large-1" || len(res.AgentTeam) != 2 {
		t.Fatalf("unexpected result for large observation: %+v", res)
	}
	if len(provider.childPrompts) != 2 {
		t.Fatalf("expected 2 child agent prompts, got %d", len(provider.childPrompts))
	}
	for i, childPrompt := range provider.childPrompts {
		if !utf8.ValidString(childPrompt) {
			t.Fatalf("child prompt %d contains invalid UTF-8", i)
		}
		idx := strings.Index(childPrompt, "\n{")
		if idx < 0 {
			t.Fatalf("child prompt %d missing JSON evidence block", i)
		}
		evidenceBlock := childPrompt[idx+1:]
		if len(evidenceBlock) > maxChildEvidenceBytes {
			t.Fatalf("child prompt %d evidence exceeded %d bytes: got %d", i, maxChildEvidenceBytes, len(evidenceBlock))
		}
		var parsed map[string]any
		if err := json.Unmarshal([]byte(evidenceBlock), &parsed); err != nil {
			t.Fatalf("child prompt %d evidence is not valid JSON: %v", i, err)
		}
		if truncated, _ := parsed["truncated"].(bool); !truncated {
			t.Fatalf("expected compacted child evidence to carry truncated=true marker, got keys=%v", parsed)
		}
		outMap, _ := parsed["output"].(map[string]any)
		if outMap["status"] != "CrashLoopBackOff" {
			t.Fatalf("expected compacted child evidence to preserve key status field, got %#v", outMap)
		}
	}
}

type flakyMCPReader struct {
	fakeReader
	attempts int
}

func (r *flakyMCPReader) CallMCP(_ context.Context, _ Task, serverID, toolName string, arguments map[string]any) (map[string]any, error) {
	r.attempts++
	if r.attempts == 1 {
		return nil, errors.New("temporary MCP backend timeout")
	}
	return map[string]any{
		"serverId": serverID, "toolName": toolName, "content": map[string]any{"q": arguments["q"], "ok": true},
	}, nil
}

func TestRunnerHandlesToolResultErrorGracefullyWithoutGhostTrace(t *testing.T) {
	t.Setenv("PODPOND_ALLOWED_NAMESPACE", "demo-app")
	reader := &flakyMCPReader{}
	provider := &sequenceProvider{
		parentTurns: [][]llm.StreamEvent{
			// 1. Primary observation succeeds.
			{
				{Type: llm.SEToolUseStart, ToolID: "obs-1", ToolName: "observe_demo_app"},
				{Type: llm.SEToolInputJSON, Text: `{"observation":"readiness"}`},
				{Type: llm.SEMessageDelta, StopReason: "tool_use"},
				{Type: llm.SEMessageStop},
			},
			// 2. First MCP call fails (tool.Errorf -> IsError=true); must NOT crash or add ghost trace.
			{
				{Type: llm.SEToolUseStart, ToolID: "mcp-fail", ToolName: "query_mcp_tool"},
				{Type: llm.SEToolInputJSON, Text: `{"serverId":"mcp-1234","toolName":"query_promql","arguments":{"q":"bad"}}`},
				{Type: llm.SEMessageDelta, StopReason: "tool_use"},
				{Type: llm.SEMessageStop},
			},
			// 3. Second MCP call succeeds.
			{
				{Type: llm.SEToolUseStart, ToolID: "mcp-ok", ToolName: "query_mcp_tool"},
				{Type: llm.SEToolInputJSON, Text: `{"serverId":"mcp-1234","toolName":"query_promql","arguments":{"q":"up"}}`},
				{Type: llm.SEMessageDelta, StopReason: "tool_use"},
				{Type: llm.SEMessageStop},
			},
			// 4. First delegate_sre_team has duplicate role (tool.Errorf -> IsError=true); must NOT crash or lock hasDelegation.
			{
				{Type: llm.SEToolUseStart, ToolID: "team-bad", ToolName: "delegate_sre_team"},
				{Type: llm.SEToolInputJSON, Text: `{"delegations":[{"agent_type":"diagnostician","prompt":"检查"},{"agent_type":"diagnostician","prompt":"重复"}]}`},
				{Type: llm.SEMessageDelta, StopReason: "tool_use"},
				{Type: llm.SEMessageStop},
			},
			// 5. Retried delegate_sre_team with both fixed roles succeeds.
			{
				{Type: llm.SEToolUseStart, ToolID: "team-ok", ToolName: "delegate_sre_team"},
				{Type: llm.SEToolInputJSON, Text: `{"delegations":[{"agent_type":"diagnostician","prompt":"检查异常"},{"agent_type":"recovery_reviewer","prompt":"复核安全"}]}`},
				{Type: llm.SEMessageDelta, StopReason: "tool_use"},
				{Type: llm.SEMessageStop},
			},
			// 6. Final summary.
			{
				{Type: llm.SETextDelta, Text: "已从可恢复工具错误中恢复并完成诊断。"},
				{Type: llm.SEMessageDelta, StopReason: "end_turn", Usage: llm.Usage{InputTokens: 25, OutputTokens: 15}},
				{Type: llm.SEMessageStop},
			},
		},
	}
	task := Task{
		ID: "T-tool-recover", LeaseToken: "0123456789abcdef0123456789abcdef",
		Namespace: "demo-app", Target: "order-api", Objective: "排查 order-api", Observation: Readiness,
		MCPTools: []MCPTool{{ServerID: "mcp-1234", ServerName: "prom", Name: "query_promql", Description: "Read PromQL"}},
	}
	res, err := NewRunner(provider, reader, &recordingProgress{}).Run(context.Background(), task)
	if err != nil {
		t.Fatalf("expected recoverable tool.Errorf errors to succeed on retry, got: %v", err)
	}
	// Expect exactly 1 observation pair (2) + 1 successful MCP pair (2) + 1 summary (1) = 5 trace items.
	if len(res.Trace) != 5 {
		t.Fatalf("expected 5 trace entries without ghost failed MCP call, got %d: %+v", len(res.Trace), res.Trace)
	}
	if res.Trace[2].Kind != "mcp_tool_call" || res.Trace[3].Kind != "mcp_tool_observation" {
		t.Fatalf("expected single successful MCP trace pair, got %+v", res.Trace)
	}
	argsMap, _ := res.Trace[2].Arguments["arguments"].(map[string]any)
	if argsMap["q"] != "up" {
		t.Fatalf("ghost failed MCP call leaked into trace: %+v", res.Trace[2])
	}
}

func TestRunnerAndChildAgentAggregateMultiTurnMaxTokensContinuations(t *testing.T) {
	t.Setenv("PODPOND_ALLOWED_NAMESPACE", "demo-app")
	provider := &sequenceProvider{
		parentTurns: [][]llm.StreamEvent{
			// Tool turn with narration text that must NOT bleed into final summary.
			{
				{Type: llm.SETextDelta, Text: "先收集主观测。"},
				{Type: llm.SEToolUseStart, ToolID: "obs-1", ToolName: "observe_demo_app"},
				{Type: llm.SEToolInputJSON, Text: `{"observation":"readiness"}`},
				{Type: llm.SEMessageDelta, StopReason: "tool_use"},
				{Type: llm.SEMessageStop},
			},
			{
				{Type: llm.SEToolUseStart, ToolID: "team-1", ToolName: "delegate_sre_team"},
				{Type: llm.SEToolInputJSON, Text: `{"delegations":[{"agent_type":"diagnostician","prompt":"检查"},{"agent_type":"recovery_reviewer","prompt":"复核"}]}`},
				{Type: llm.SEMessageDelta, StopReason: "tool_use"},
				{Type: llm.SEMessageStop},
			},
			// Final answer split across two turns via max_tokens (OpenAI finish_reason: "length").
			{
				{Type: llm.SETextDelta, Text: `{"summary":"第一段完整诊断：`},
				{Type: llm.SEMessageDelta, StopReason: "max_tokens", Usage: llm.Usage{InputTokens: 10, OutputTokens: 10}},
				{Type: llm.SEMessageStop},
			},
			{
				{Type: llm.SETextDelta, Text: `第二段续写完成。","suggestion":{"kind":"rollback_image"}}`},
				{Type: llm.SEMessageDelta, StopReason: "end_turn", Usage: llm.Usage{InputTokens: 12, OutputTokens: 11}},
				{Type: llm.SEMessageStop},
			},
		},
		childTurnsByKey: map[string][][]llm.StreamEvent{
			// Child 1 (diagnostician) split across two max_tokens turns.
			"检查": {
				{
					{Type: llm.SETextDelta, Text: "子智能体第一段、"},
					{Type: llm.SEMessageDelta, StopReason: "max_tokens", Usage: llm.Usage{InputTokens: 5, OutputTokens: 5}},
					{Type: llm.SEMessageStop},
				},
				{
					{Type: llm.SETextDelta, Text: "子智能体续写第二段。"},
					{Type: llm.SEMessageDelta, StopReason: "end_turn", Usage: llm.Usage{InputTokens: 6, OutputTokens: 4}},
					{Type: llm.SEMessageStop},
				},
			},
			// Child 2 (recovery_reviewer) single normal turn.
			"复核": {
				{
					{Type: llm.SETextDelta, Text: "恢复复核正常。"},
					{Type: llm.SEMessageDelta, StopReason: "end_turn", Usage: llm.Usage{InputTokens: 5, OutputTokens: 4}},
					{Type: llm.SEMessageStop},
				},
			},
		},
	}

	task := Task{
		ID: "T-max-tokens", LeaseToken: "0123456789abcdef0123456789abcdef",
		Namespace: "demo-app", Target: "order-api", Objective: "排查 order-api", Observation: Readiness,
	}
	res, err := NewRunner(provider, &fakeReader{}, &recordingProgress{}).Run(context.Background(), task)
	if err != nil {
		t.Fatalf("multi-turn max_tokens continuation failed: %v", err)
	}
	wantSummary := "第一段完整诊断：第二段续写完成。"
	if res.Summary != wantSummary {
		t.Fatalf("expected aggregated summary %q, got %q", wantSummary, res.Summary)
	}
	if res.Suggestion == nil || res.Suggestion.Kind != "rollback_image" {
		t.Fatalf("expected suggestion parsed from aggregated JSON across max_tokens turns, got %+v", res.Suggestion)
	}
	foundAggregatedChild := false
	for _, report := range res.AgentTeam {
		if report.Summary == "子智能体第一段、子智能体续写第二段。" {
			foundAggregatedChild = true
		}
		if strings.Count(report.Summary, "子智能体续写第二段。") > 1 {
			t.Fatalf("child summary duplicated trailing segment: %q", report.Summary)
		}
	}
	if !foundAggregatedChild {
		t.Fatalf("expected child agent to aggregate max_tokens continuation, got %+v", res.AgentTeam)
	}
}

func TestTaskValidateUTF8AttachmentsAndMCPTools(t *testing.T) {
	t.Setenv("PODPOND_ALLOWED_NAMESPACE", "demo-app")
	baseTask := func() Task {
		return Task{
			ID: "T-validate-1", LeaseToken: "0123456789abcdef0123456789abcdef",
			Namespace: "demo-app", Target: "order-api", Objective: "检查", Observation: Readiness,
		}
	}

	// 60 Chinese runes = 180 bytes (> 120 bytes, <= 120 runes): MUST pass!
	taskChineseName := baseTask()
	taskChineseName.Attachments = []TaskAttachment{{
		Name:    strings.Repeat("汉", 60),
		Kind:    "text",
		Size:    10,
		Content: "ok",
	}}
	if err := taskChineseName.Validate(); err != nil {
		t.Fatalf("60-rune Chinese attachment name should be valid, got: %v", err)
	}

	// 121 Chinese runes: MUST fail!
	taskTooLongName := baseTask()
	taskTooLongName.Attachments = []TaskAttachment{{
		Name:    strings.Repeat("汉", 121),
		Kind:    "text",
		Size:    10,
		Content: "ok",
	}}
	if err := taskTooLongName.Validate(); err == nil {
		t.Fatal("121-rune Chinese attachment name should fail validation")
	}

	// MCPTools validation cases:
	// Too many (> 8)
	tooManyMCP := baseTask()
	for i := 0; i < 9; i++ {
		tooManyMCP.MCPTools = append(tooManyMCP.MCPTools, MCPTool{
			ServerID: fmt.Sprintf("srv-%02d", i), ServerName: "s", Name: fmt.Sprintf("read_%d", i),
		})
	}
	if tooManyMCP.Validate() == nil {
		t.Fatal("more than 8 MCP tools should fail validation")
	}

	// Invalid serverId
	badServerID := baseTask()
	badServerID.MCPTools = []MCPTool{{ServerID: "bad server!", ServerName: "s", Name: "query_metrics"}}
	if badServerID.Validate() == nil {
		t.Fatal("invalid MCP serverId should fail validation")
	}

	// Mutating tool name
	mutatingTool := baseTask()
	mutatingTool.MCPTools = []MCPTool{{ServerID: "mcp-1234", ServerName: "s", Name: "delete_pod"}}
	if mutatingTool.Validate() == nil {
		t.Fatal("mutating MCP tool name should fail validation")
	}

	// Duplicate serverId + name
	dupMCP := baseTask()
	dupMCP.MCPTools = []MCPTool{
		{ServerID: "mcp-1234", ServerName: "s", Name: "query_promql"},
		{ServerID: "mcp-1234", ServerName: "s", Name: "query_promql"},
	}
	if dupMCP.Validate() == nil {
		t.Fatal("duplicate MCP tool should fail validation")
	}

	// Description > 600 runes
	longMCPDesc := baseTask()
	longMCPDesc.MCPTools = []MCPTool{{
		ServerID: "mcp-1234", ServerName: "s", Name: "query_promql", Description: strings.Repeat("测", 601),
	}}
	if longMCPDesc.Validate() == nil {
		t.Fatal("oversized MCP tool description should fail validation")
	}
}

func TestRunnerTruncatesPromptWithAttachmentsOnUTF8RuneBoundary(t *testing.T) {
	t.Setenv("PODPOND_ALLOWED_NAMESPACE", "demo-app")
	// Test all 3 byte alignments so naive [:11_500] is guaranteed to split a 3-byte Chinese rune.
	for pad := 0; pad < 3; pad++ {
		provider := &scriptedProvider{}
		task := Task{
			ID: "T-utf8-cut", LeaseToken: "0123456789abcdef0123456789abcdef",
			Namespace: "demo-app", Target: "order-api",
			Objective:   strings.Repeat("a", pad) + "排查中文附件截断问题",
			Observation: Readiness,
			Attachments: []TaskAttachment{
				{Name: "a.log", Kind: "text", Size: 6000, Content: strings.Repeat("中", 2000)},
				{Name: "b.log", Kind: "text", Size: 6000, Content: strings.Repeat("文", 2000)},
			},
		}
		if _, err := NewRunner(provider, &fakeReader{}, &recordingProgress{}).Run(context.Background(), task); err != nil {
			t.Fatalf("pad=%d: runner with large Chinese attachments failed: %v", pad, err)
		}
		if len(provider.parentMessages) == 0 {
			t.Fatalf("pad=%d: expected parent messages to be recorded", pad)
		}
		foundUser := false
		for _, msg := range provider.parentMessages[0] {
			if msg.Role == llm.RoleUser {
				for _, block := range msg.Content {
					if strings.Contains(block.Text, "[Operator Attached Context]") {
						foundUser = true
						if !utf8.ValidString(block.Text) {
							t.Fatalf("pad=%d: truncated prompt input contains invalid UTF-8 bytes", pad)
						}
						if len(block.Text) > 11_500 {
							t.Fatalf("pad=%d: truncated prompt input exceeded 11500 bytes: got %d", pad, len(block.Text))
						}
					}
				}
			}
		}
		if !foundUser {
			t.Fatalf("pad=%d: did not find operator attachment user message", pad)
		}
	}
}

func TestRunnerThinkingLevelBoundsObservationToolAndPromptBeforeSetup(t *testing.T) {
	t.Setenv("PODPOND_ALLOWED_NAMESPACE", "demo-app")

	// ThinkingLevel = "none" with 3 allowed observations must restrict both tool and prompt to 1 observation.
	providerNone := &scriptedProvider{}
	taskNone := Task{
		ID: "T-think-none", LeaseToken: "0123456789abcdef0123456789abcdef",
		Namespace: "demo-app", Target: "order-api", Objective: "检查", Observation: Readiness,
		AllowedObservations: []ObservationKind{Readiness, Events, Logs},
		ThinkingLevel:       "none",
	}
	if _, err := NewRunner(providerNone, &fakeReader{}, &recordingProgress{}).Run(context.Background(), taskNone); err != nil {
		t.Fatalf("none thinking level failed: %v", err)
	}
	sysNone := strings.Join(providerNone.parentSystems[0], "\n")
	if !strings.Contains(sysNone, "Call observe_demo_app exactly once") {
		t.Fatalf("expected single-observation prompt for thinkingLevel=none, got: %s", sysNone)
	}
	noneTool := observationTool(taskNone, &drilldownReader{})
	if _, err := noneTool.Call(context.Background(), json.RawMessage(`{"observation":"readiness"}`), nil); err != nil {
		t.Fatal(err)
	}
	if dec := noneTool.CheckPermissions(context.Background(), json.RawMessage(`{"observation":"events"}`), permission.Context{Mode: permission.ModePlan}); dec.Behavior != permission.Deny {
		t.Fatalf("expected thinkingLevel=none observationTool to deny second observation, got %+v", dec)
	}

	// ThinkingLevel = "low" with 3 allowed observations must restrict both tool and prompt to 2 observations.
	providerLow := &scriptedProvider{}
	taskLow := Task{
		ID: "T-think-low", LeaseToken: "0123456789abcdef0123456789abcdef",
		Namespace: "demo-app", Target: "order-api", Objective: "检查", Observation: Readiness,
		AllowedObservations: []ObservationKind{Readiness, Events, Logs},
		ThinkingLevel:       "low",
	}
	if _, err := NewRunner(providerLow, &fakeReader{}, &recordingProgress{}).Run(context.Background(), taskLow); err != nil {
		t.Fatalf("low thinking level failed: %v", err)
	}
	sysLow := strings.Join(providerLow.parentSystems[0], "\n")
	if !strings.Contains(sysLow, "maximum 2 total observations") {
		t.Fatalf("expected maximum 2 total observations in prompt for thinkingLevel=low, got: %s", sysLow)
	}
	lowTool := observationTool(taskLow, &drilldownReader{})
	if _, err := lowTool.Call(context.Background(), json.RawMessage(`{"observation":"readiness"}`), nil); err != nil {
		t.Fatal(err)
	}
	if _, err := lowTool.Call(context.Background(), json.RawMessage(`{"observation":"events"}`), nil); err != nil {
		t.Fatal(err)
	}
	if dec := lowTool.CheckPermissions(context.Background(), json.RawMessage(`{"observation":"logs"}`), permission.Context{Mode: permission.ModePlan}); dec.Behavior != permission.Deny {
		t.Fatalf("expected thinkingLevel=low observationTool to deny third observation, got %+v", dec)
	}
}

func TestTaskValidateMCPMutationParityAndObjectiveRunes(t *testing.T) {
	t.Setenv("PODPOND_ALLOWED_NAMESPACE", "demo-app")
	base := func() Task {
		return Task{
			ID: "T-validate-1", LeaseToken: "0123456789abcdef0123456789abcdef",
			Namespace: "demo-app", Target: "order-api", Objective: "检查 order-api", Observation: Readiness,
		}
	}

	// Whitespace-only objective must fail; 3000 CJK runes (9000 bytes <= 8000 runes) must pass; 8001 runes must fail.
	blank := base()
	blank.Objective = "   \t\n  "
	if err := blank.Validate(); err == nil {
		t.Fatal("expected whitespace-only objective to fail validation")
	}
	cjkOK := base()
	cjkOK.Objective = strings.Repeat("排", 3000)
	if err := cjkOK.Validate(); err != nil {
		t.Fatalf("expected 3000 CJK runes objective to pass, got %v", err)
	}
	tooLong := base()
	tooLong.Objective = strings.Repeat("排", 8001)
	if err := tooLong.Validate(); err == nil {
		t.Fatal("expected 8001-rune objective to fail validation")
	}

	// Mutation tool blocking must match Python/TS across delimiters, camelCase, execute, and run_cmd.
	blockedNames := []string{
		"k8s.delete", "pods:patch", "cluster/exec", "deletePod", "executeCommand",
		"runCommand", "run_cmd", "K8SResetScale", "pod/WriteConfig", "rollbackRelease",
	}
	for _, name := range blockedNames {
		task := base()
		task.MCPTools = []MCPTool{{ServerID: "mcp-srv1", ServerName: "srv", Name: name}}
		if err := task.Validate(); err == nil {
			t.Fatalf("expected mutating MCP tool %q to be rejected", name)
		}
	}

	// Legitimate read-only names containing substrings of blocked words must remain allowed.
	allowedNames := []string{
		"get_dataset", "query.promql", "k8s:listPods", "metrics/describe_offset", "read_execution_history",
	}
	for _, name := range allowedNames {
		task := base()
		task.MCPTools = []MCPTool{{ServerID: "mcp-srv1", ServerName: "srv", Name: name}}
		if err := task.Validate(); err != nil {
			t.Fatalf("expected read-only MCP tool %q to pass, got %v", name, err)
		}
	}
}

type oversizedMCPReader struct{}

func (r *oversizedMCPReader) Observe(_ context.Context, _ Task, _ ObservationKind) (Observation, error) {
	return Observation{Output: map[string]any{"ok": true}, ResourceRef: []string{"order-api-1"}}, nil
}

func (r *oversizedMCPReader) CallMCP(_ context.Context, _ Task, _, _ string, _ map[string]any) (map[string]any, error) {
	return map[string]any{"blob": strings.Repeat("x", 50*1024)}, nil
}

func TestMCPToolOversizedResponseReturnsFatalError(t *testing.T) {
	task := Task{
		ID: "T-mcp-big", LeaseToken: "0123456789abcdef0123456789abcdef",
		Namespace: "demo-app", Target: "order-api", Objective: "检查", Observation: Readiness,
		MCPTools: []MCPTool{{ServerID: "mcp-srv1", ServerName: "srv", Name: "query_promql"}},
	}
	toolInstance := mcpQueryTool(task, &oversizedMCPReader{}, func() bool { return true })
	_, err := toolInstance.Call(context.Background(), json.RawMessage(`{"serverId":"mcp-srv1","toolName":"query_promql","arguments":{}}`), nil)
	if err == nil {
		t.Fatal("expected oversized MCP response to return a real Go error to avoid trace/server cursor mismatch")
	}
}
