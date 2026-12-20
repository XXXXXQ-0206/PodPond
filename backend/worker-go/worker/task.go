package worker

import (
	"context"
	"errors"
	"os"
	"regexp"
	"strings"
	"unicode/utf8"
)

const AllowedNamespace = "demo-app"

var resourceName = regexp.MustCompile(`^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?(?:\.[a-z0-9](?:[-a-z0-9]*[a-z0-9])?)*$`)
var namespaceName = regexp.MustCompile(`^[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?$`)
var taskIDPattern = regexp.MustCompile(`^[A-Za-z0-9-]{1,64}$`)
var modelIDPattern = regexp.MustCompile(`^[A-Za-z0-9._:/-]{1,128}$`)
var mcpServerIDPattern = regexp.MustCompile(`^[a-zA-Z0-9_-]{4,64}$`)
var mcpToolNamePattern = regexp.MustCompile(`^[a-zA-Z0-9_.:/-]{1,128}$`)
var mcpSplitPattern = regexp.MustCompile(`[_.:/-]+`)
var camelBoundary1 = regexp.MustCompile(`([a-z0-9])([A-Z])`)
var camelBoundary2 = regexp.MustCompile(`([A-Z]+)([A-Z][a-z])`)

var mcpMutationWords = map[string]struct{}{
	"delete": {}, "remove": {}, "drop": {}, "destroy": {},
	"exec": {}, "execute": {}, "shell": {}, "apply": {},
	"patch": {}, "scale": {}, "restart": {}, "kill": {},
	"terminate": {}, "write": {}, "create": {}, "update": {},
	"set": {}, "put": {}, "post": {}, "modify": {},
	"mutate": {}, "rollback": {},
}

func isMCPMutationTool(name string) bool {
	splitCamel := camelBoundary2.ReplaceAllString(camelBoundary1.ReplaceAllString(name, "${1}_${2}"), "${1}_${2}")
	parts := mcpSplitPattern.Split(splitCamel, -1)
	tokens := make([]string, 0, len(parts))
	for _, part := range parts {
		if part != "" {
			tokens = append(tokens, strings.ToLower(part))
		}
	}
	for i, token := range tokens {
		if _, blocked := mcpMutationWords[token]; blocked {
			return true
		}
		if token == "run" && i+1 < len(tokens) && (tokens[i+1] == "command" || tokens[i+1] == "cmd") {
			return true
		}
	}
	return false
}

// EffectiveAllowedNamespace returns the configured worker namespace allowlist, defaulting to demo-app.
func EffectiveAllowedNamespace() string {
	if configured := strings.TrimSpace(os.Getenv("PODPOND_ALLOWED_NAMESPACE")); namespaceName.MatchString(configured) {
		return configured
	}
	return AllowedNamespace
}

type ObservationKind string

const (
	Readiness ObservationKind = "readiness"
	Events    ObservationKind = "events"
	Logs      ObservationKind = "logs"
	Rollout   ObservationKind = "rollout"
	Endpoints ObservationKind = "endpoints"
	Metrics   ObservationKind = "metrics"
)

type MCPTool struct {
	ServerID    string         `json:"serverId"`
	ServerName  string         `json:"serverName"`
	Name        string         `json:"name"`
	Description string         `json:"description,omitempty"`
	InputSchema map[string]any `json:"inputSchema,omitempty"`
}

type TaskAttachment struct {
	Name     string `json:"name"`
	Kind     string `json:"kind"`
	MimeType string `json:"mimeType,omitempty"`
	Size     int    `json:"size"`
	Content  string `json:"content"`
}

type Task struct {
	ID                  string            `json:"id"`
	LeaseToken          string            `json:"leaseToken"`
	Namespace           string            `json:"namespace"`
	Target              string            `json:"target"`
	Objective           string            `json:"objective"`
	Observation         ObservationKind   `json:"observation"`
	AllowedObservations []ObservationKind `json:"allowedObservations,omitempty"`
	ThinkingLevel       string            `json:"thinkingLevel,omitempty"`
	Model               string            `json:"model,omitempty"`
	Attachments         []TaskAttachment  `json:"attachments,omitempty"`
	MCPTools            []MCPTool         `json:"mcpTools,omitempty"`
}

func (task Task) effectiveAllowed() []ObservationKind {
	if len(task.AllowedObservations) == 0 {
		return []ObservationKind{task.Observation}
	}
	seen := make(map[ObservationKind]bool, len(task.AllowedObservations))
	out := make([]ObservationKind, 0, len(task.AllowedObservations))
	for _, kind := range task.AllowedObservations {
		if !seen[kind] {
			seen[kind] = true
			out = append(out, kind)
		}
	}
	return out
}

func (task Task) isAllowed(kind ObservationKind) bool {
	for _, item := range task.effectiveAllowed() {
		if item == kind {
			return true
		}
	}
	return false
}

func (task Task) effectiveMaxObservations() int {
	allowed := task.effectiveAllowed()
	maxObs := 1
	if len(allowed) > 1 {
		maxObs = min(3, len(allowed))
	}
	switch task.ThinkingLevel {
	case "none":
		return 1
	case "low":
		return min(2, len(allowed))
	default:
		return maxObs
	}
}

func truncateUTF8Bytes(s string, maxBytes int) string {
	if maxBytes <= 0 {
		return ""
	}
	if len(s) <= maxBytes {
		return s
	}
	cut := maxBytes
	for cut > 0 && !utf8.RuneStart(s[cut]) {
		cut--
	}
	return s[:cut]
}

func truncateRunes(s string, maxRunes int) string {
	if maxRunes <= 0 {
		return ""
	}
	if utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	count := 0
	for idx := range s {
		if count == maxRunes {
			return s[:idx]
		}
		count++
	}
	return s
}

func truncateRunesWithEllipsis(s string, maxRunes int) string {
	if maxRunes <= 0 {
		return ""
	}
	if utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	if maxRunes <= 3 {
		return truncateRunes(s, maxRunes)
	}
	return truncateRunes(s, maxRunes-3) + "..."
}

type Observation struct {
	Output      map[string]any `json:"output"`
	ResourceRef []string       `json:"resourceRefs"`
	SpillRef    string         `json:"spillRef,omitempty"`
}

type Result struct {
	TaskID      string        `json:"taskId"`
	LeaseToken  string        `json:"leaseToken"`
	Summary     string        `json:"summary"`
	Usage       Usage         `json:"usage"`
	Trace       []TraceEvent  `json:"trace"`
	AgentTeam   []AgentReport `json:"agentTeam"`
	ResourceRef []string      `json:"resourceRefs"`
	SpillRef    string        `json:"spillRef,omitempty"`
	Suggestion  *Suggestion   `json:"suggestion,omitempty"`
}

type Suggestion struct {
	Kind      string `json:"kind"`
	Replicas  int    `json:"replicas,omitempty"`
	MemoryMiB int    `json:"memoryMiB,omitempty"`
}

type Usage struct {
	InputTokens  int `json:"inputTokens"`
	OutputTokens int `json:"outputTokens"`
}

type TraceEvent struct {
	Kind         string         `json:"kind"`
	Text         string         `json:"text,omitempty"`
	Tool         string         `json:"tool,omitempty"`
	AgentType    AgentRole      `json:"agent_type,omitempty"`
	AgentSummary string         `json:"agent_summary,omitempty"`
	Arguments    map[string]any `json:"arguments,omitempty"`
	Output       map[string]any `json:"output,omitempty"`
	ResourceRefs *[]string      `json:"resourceRefs,omitempty"`
}

type ReadClient interface {
	Observe(context.Context, Task, ObservationKind) (Observation, error)
}

type MCPClient interface {
	CallMCP(ctx context.Context, task Task, serverID, toolName string, arguments map[string]any) (map[string]any, error)
}

type TaskSource interface {
	Claim(context.Context) (*Task, error)
	Complete(context.Context, Result) error
	Retry(context.Context, Task) error
	Heartbeat(context.Context, Task) error
	AgentProgress(context.Context, Task, AgentUpdate) error
	Observe(context.Context, Task, ObservationKind) (Observation, error)
}

type AgentRole string

const (
	Diagnostician    AgentRole = "diagnostician"
	RecoveryReviewer AgentRole = "recovery_reviewer"
)

type AgentUpdate struct {
	Role        AgentRole `json:"role"`
	Status      string    `json:"status"`
	Summary     string    `json:"summary,omitempty"`
	TotalTokens int       `json:"totalTokens,omitempty"`
}

type AgentReport struct {
	Role    AgentRole `json:"role"`
	Summary string    `json:"summary"`
	Usage   Usage     `json:"usage"`
}

func (task Task) Validate() error {
	if task.Namespace != EffectiveAllowedNamespace() {
		return errors.New("task namespace is outside the worker allowlist")
	}
	if len(task.Target) > 253 || !resourceName.MatchString(task.Target) {
		return errors.New("invalid namespaced resource name")
	}
	if !taskIDPattern.MatchString(task.ID) {
		return errors.New("invalid task ID")
	}
	if len(task.LeaseToken) < 32 || len(task.LeaseToken) > 128 || !resourceName.MatchString(task.LeaseToken) {
		return errors.New("invalid task lease")
	}
	if len(strings.TrimSpace(task.Objective)) == 0 || utf8.RuneCountInString(task.Objective) > 8000 {
		return errors.New("invalid task objective")
	}
	switch task.Observation {
	case Readiness, Events, Logs, Rollout, Endpoints, Metrics:
	default:
		return errors.New("unsupported read-only observation")
	}
	if len(task.AllowedObservations) > 0 {
		if len(task.AllowedObservations) > 6 {
			return errors.New("too many allowed observations")
		}
		seen := make(map[ObservationKind]bool, len(task.AllowedObservations))
		hasPrimary := false
		for _, kind := range task.AllowedObservations {
			switch kind {
			case Readiness, Events, Logs, Rollout, Endpoints, Metrics:
			default:
				return errors.New("unsupported allowed observation")
			}
			if seen[kind] {
				return errors.New("duplicate allowed observation")
			}
			seen[kind] = true
			if kind == task.Observation {
				hasPrimary = true
			}
		}
		if !hasPrimary {
			return errors.New("primary observation must be included in allowed observations")
		}
	}
	switch task.ThinkingLevel {
	case "", "none", "low", "mid", "high", "max", "ultra":
	default:
		return errors.New("unsupported thinking level")
	}
	if task.Model != "" && !modelIDPattern.MatchString(task.Model) {
		return errors.New("invalid task model")
	}
	if len(task.Attachments) > 4 {
		return errors.New("too many attachments")
	}
	for _, item := range task.Attachments {
		if len(strings.TrimSpace(item.Name)) == 0 ||
			utf8.RuneCountInString(item.Name) > 120 ||
			utf8.RuneCountInString(item.Content) > 8000 {
			return errors.New("invalid task attachment")
		}
	}
	if len(task.MCPTools) > 8 {
		return errors.New("too many MCP tools")
	}
	seenMCP := make(map[string]bool, len(task.MCPTools))
	for _, entry := range task.MCPTools {
		if !mcpServerIDPattern.MatchString(entry.ServerID) ||
			!mcpToolNamePattern.MatchString(entry.Name) ||
			isMCPMutationTool(entry.Name) ||
			utf8.RuneCountInString(entry.ServerName) > 64 ||
			utf8.RuneCountInString(entry.Description) > 600 {
			return errors.New("invalid task MCP tool")
		}
		key := entry.ServerID + ":" + entry.Name
		if seenMCP[key] {
			return errors.New("duplicate task MCP tool")
		}
		seenMCP[key] = true
	}
	return nil
}
