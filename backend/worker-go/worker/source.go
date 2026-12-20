package worker

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	maxResponseBytes = 128 * 1024
	maxDrainBytes    = 8 * 1024
)

type HTTPStatusError struct {
	Prefix     string
	StatusCode int
	Detail     string
}

func (e *HTTPStatusError) Error() string {
	if e.Detail == "" {
		return fmt.Sprintf("%s (%d)", e.Prefix, e.StatusCode)
	}
	return fmt.Sprintf("%s (%d): %s", e.Prefix, e.StatusCode, e.Detail)
}

func isLeaseConflict(err error) bool {
	var statusErr *HTTPStatusError
	return errors.As(err, &statusErr) && statusErr.StatusCode == http.StatusConflict
}

func drainAndClose(body io.ReadCloser) {
	if body == nil {
		return
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(body, maxDrainBytes))
	_ = body.Close()
}

type HTTPSource struct {
	baseURL string
	token   string
	worker  string
	client  *http.Client
}

func NewHTTPSource(baseURL, token string, client *http.Client) (*HTTPSource, error) {
	if token == "" || len(token) > 4096 || strings.TrimSpace(token) != token || strings.ContainsAny(token, "\r\n") {
		return nil, errors.New("worker token must be configured")
	}
	parsed, err := url.Parse(baseURL)
	if err != nil || parsed.Hostname() == "" || parsed.User != nil || parsed.RawQuery != "" ||
		parsed.Fragment != "" || parsed.Opaque != "" || hasDotPathSegment(parsed.Path) ||
		(parsed.Scheme != "https" && !(parsed.Scheme == "http" && parsed.Hostname() == "127.0.0.1")) {
		return nil, errors.New("worker API URL must use HTTPS or loopback HTTP")
	}
	if client == nil {
		client = &http.Client{
			Transport: newDirectTransport(),
			Timeout:   20 * time.Second,
		}
	}
	guarded := *client
	guarded.CheckRedirect = refuseRedirect
	var identity [8]byte
	if _, err := rand.Read(identity[:]); err != nil {
		return nil, errors.New("failed to generate worker identity")
	}
	return &HTTPSource{
		baseURL: strings.TrimRight(baseURL, "/"), token: token, client: &guarded,
		worker: "Norma-" + hex.EncodeToString(identity[:]),
	}, nil
}

func refuseRedirect(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }

func hasDotPathSegment(path string) bool {
	for _, segment := range strings.Split(path, "/") {
		if segment == "." || segment == ".." {
			return true
		}
	}
	return false
}

func (source *HTTPSource) Claim(ctx context.Context) (*Task, error) {
	response, err := source.request(ctx, http.MethodPost, "/api/v1/internal/worker/claim", nil)
	if err != nil {
		return nil, err
	}
	if response.StatusCode == http.StatusNoContent {
		drainAndClose(response.Body)
		return nil, nil
	}
	if response.StatusCode != http.StatusOK {
		err := statusError("worker claim rejected", response)
		drainAndClose(response.Body)
		return nil, err
	}
	var task Task
	err = decodeLimited(response.Body, &task)
	drainAndClose(response.Body)
	if err != nil {
		return nil, err
	}
	if err := task.Validate(); err != nil {
		if taskIDPattern.MatchString(task.ID) && len(task.LeaseToken) >= 32 && len(task.LeaseToken) <= 128 {
			releaseCtx, releaseCancel := context.WithTimeout(context.Background(), cleanupTimeout)
			_ = source.Retry(releaseCtx, task)
			releaseCancel()
		}
		return nil, err
	}
	return &task, nil
}

type leasedTaskBody struct {
	TaskID     string `json:"taskId"`
	LeaseToken string `json:"leaseToken"`
}

func (source *HTTPSource) postStatus(ctx context.Context, path string, body any, errPrefix string, okStatuses ...int) error {
	response, err := source.request(ctx, http.MethodPost, path, body)
	if err != nil {
		return err
	}
	defer drainAndClose(response.Body)
	for _, code := range okStatuses {
		if response.StatusCode == code {
			return nil
		}
	}
	return statusError(errPrefix, response)
}

func (source *HTTPSource) Complete(ctx context.Context, result Result) error {
	return source.postStatus(ctx, "/api/v1/internal/worker/complete", result, "worker result rejected", http.StatusAccepted, http.StatusOK)
}

func (source *HTTPSource) Retry(ctx context.Context, task Task) error {
	return source.postStatus(ctx, "/api/v1/internal/worker/retry", leasedTaskBody{TaskID: task.ID, LeaseToken: task.LeaseToken}, "worker retry rejected", http.StatusAccepted, http.StatusOK)
}

func (source *HTTPSource) Heartbeat(ctx context.Context, task Task) error {
	return source.postStatus(ctx, "/api/v1/internal/worker/heartbeat", leasedTaskBody{TaskID: task.ID, LeaseToken: task.LeaseToken}, "worker heartbeat rejected", http.StatusNoContent)
}

func (source *HTTPSource) AgentProgress(ctx context.Context, task Task, update AgentUpdate) error {
	body := struct {
		TaskID      string    `json:"taskId"`
		LeaseToken  string    `json:"leaseToken"`
		Role        AgentRole `json:"role"`
		Status      string    `json:"status"`
		Summary     string    `json:"summary,omitempty"`
		TotalTokens int       `json:"totalTokens,omitempty"`
	}{TaskID: task.ID, LeaseToken: task.LeaseToken, Role: update.Role, Status: update.Status,
		Summary: update.Summary, TotalTokens: update.TotalTokens}
	return source.postStatus(ctx, "/api/v1/internal/worker/progress", body, "worker progress rejected", http.StatusNoContent)
}

func (source *HTTPSource) Observe(ctx context.Context, task Task, kind ObservationKind) (Observation, error) {
	body := struct {
		TaskID      string          `json:"taskId"`
		LeaseToken  string          `json:"leaseToken"`
		Namespace   string          `json:"namespace"`
		Target      string          `json:"target"`
		Observation ObservationKind `json:"observation"`
	}{task.ID, task.LeaseToken, task.Namespace, task.Target, kind}
	response, err := source.request(ctx, http.MethodPost, "/api/v1/internal/worker/observe", body)
	if err != nil {
		return Observation{}, err
	}
	defer drainAndClose(response.Body)
	if response.StatusCode != http.StatusOK {
		return Observation{}, statusError("read-only observation rejected", response)
	}
	var result Observation
	if err := decodeLimited(response.Body, &result); err != nil {
		return Observation{}, err
	}
	return result, nil
}

func (source *HTTPSource) CallMCP(
	ctx context.Context, task Task, serverID, toolName string, arguments map[string]any,
) (map[string]any, error) {
	if arguments == nil {
		arguments = map[string]any{}
	}
	body := struct {
		TaskID     string         `json:"taskId"`
		LeaseToken string         `json:"leaseToken"`
		ServerID   string         `json:"serverId"`
		ToolName   string         `json:"toolName"`
		Arguments  map[string]any `json:"arguments"`
	}{task.ID, task.LeaseToken, serverID, toolName, arguments}
	response, err := source.request(ctx, http.MethodPost, "/api/v1/internal/worker/mcp/call", body)
	if err != nil {
		return nil, err
	}
	defer drainAndClose(response.Body)
	if response.StatusCode != http.StatusOK {
		return nil, statusError("worker MCP call rejected", response)
	}
	var result map[string]any
	if err := decodeLimited(response.Body, &result); err != nil {
		return nil, err
	}
	return result, nil
}

func statusError(prefix string, response *http.Response) error {
	raw, _ := io.ReadAll(io.LimitReader(response.Body, 256))
	_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, maxDrainBytes))
	snippet := strings.Join(strings.Fields(string(raw)), " ")
	return &HTTPStatusError{
		Prefix:     prefix,
		StatusCode: response.StatusCode,
		Detail:     snippet,
	}
}

func (source *HTTPSource) request(ctx context.Context, method, path string, body any) (*http.Response, error) {
	var requestBody io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		requestBody = bytes.NewReader(encoded)
	}
	request, err := http.NewRequestWithContext(ctx, method, source.baseURL+path, requestBody)
	if err != nil {
		return nil, err
	}
	request.Header.Set("Authorization", "Bearer "+source.token)
	request.Header.Set("X-PodPond-Worker", source.worker)
	if body != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	response, err := source.client.Do(request)
	if err != nil {
		return nil, fmt.Errorf("worker control-plane request failed: %w", err)
	}
	return response, nil
}

func decodeLimited(reader io.Reader, value any) error {
	limited := io.LimitReader(reader, maxResponseBytes+1)
	decoder := json.NewDecoder(limited)
	if err := decoder.Decode(value); err != nil {
		return errors.New("invalid worker control-plane response")
	}
	var extra any
	if err := decoder.Decode(&extra); err != io.EOF {
		return errors.New("worker control-plane response exceeds its size limit")
	}
	return nil
}
