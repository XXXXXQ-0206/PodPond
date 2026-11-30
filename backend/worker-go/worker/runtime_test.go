package worker

import (
	"context"
	"encoding/json"
	"errors"
	"iter"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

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
