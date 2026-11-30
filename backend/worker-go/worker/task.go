package worker

import (
	"context"
	"errors"
	"os"
	"regexp"
	"strings"
)

const AllowedNamespace = "demo-app"

var resourceName = regexp.MustCompile(`^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?(?:\.[a-z0-9](?:[-a-z0-9]*[a-z0-9])?)*$`)
var namespaceName = regexp.MustCompile(`^[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?$`)
var taskIDPattern = regexp.MustCompile(`^[A-Za-z0-9-]{1,64}$`)
var modelIDPattern = regexp.MustCompile(`^[A-Za-z0-9._:/-]{1,128}$`)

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
	if len(task.Objective) == 0 || len(task.Objective) > 8000 {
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
		if len(strings.TrimSpace(item.Name)) == 0 || len(item.Name) > 120 || len(item.Content) > 8000 {
			return errors.New("invalid task attachment")
		}
	}
	return nil
}
