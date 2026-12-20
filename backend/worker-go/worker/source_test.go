package worker

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/Autumn-27/norma/llm"
)

func TestHTTPSourceUsesAuthenticatedInternalRoutesAndValidatesClaim(t *testing.T) {
	var requested []string
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		if request.Header.Get("Authorization") != "Bearer worker-test-token" {
			t.Errorf("worker credential was not attached to internal call")
		}
		if !strings.HasPrefix(request.Header.Get("X-PodPond-Worker"), "Norma-") {
			t.Error("worker identity was not attached to internal call")
		}
		requested = append(requested, request.URL.Path)
		writer.Header().Set("Content-Type", "application/json")
		if request.URL.Path == "/api/v1/internal/worker/claim" {
			_ = json.NewEncoder(writer).Encode(Task{
				ID: "T-thread-1", LeaseToken: "0123456789abcdef0123456789abcdef", Namespace: AllowedNamespace, Target: "order-api",
				Objective: "Inspect readiness", Observation: Readiness,
			})
			return
		}
		writer.WriteHeader(http.StatusAccepted)
	}))
	defer server.Close()

	source, err := NewHTTPSource(server.URL, "worker-test-token", server.Client())
	if err != nil {
		t.Fatal(err)
	}
	task, err := source.Claim(context.Background())
	if err != nil || task == nil || task.Target != "order-api" {
		t.Fatalf("unexpected claim: task=%+v error=%v", task, err)
	}
	if err := source.Complete(context.Background(), Result{TaskID: task.ID, LeaseToken: task.LeaseToken, Summary: "read-only result"}); err != nil {
		t.Fatal(err)
	}
	if len(requested) != 2 || requested[0] != "/api/v1/internal/worker/claim" ||
		requested[1] != "/api/v1/internal/worker/complete" {
		t.Fatalf("unexpected worker API calls: %v", requested)
	}
}

func TestHTTPSourceRejectsCrossNamespaceClaimsBeforeToolExecution(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		_ = json.NewEncoder(writer).Encode(Task{
			ID: "T-thread-2", LeaseToken: "2123456789abcdef0123456789abcdef", Namespace: "kube-system", Target: "api",
			Objective: "inspect", Observation: Readiness,
		})
	}))
	defer server.Close()
	source, err := NewHTTPSource(server.URL, "worker-test-token", server.Client())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := source.Claim(context.Background()); err == nil {
		t.Fatal("cross-namespace work was accepted")
	}
}

func TestWorkerEndpointsRequireEncryptedTransportOffLoopback(t *testing.T) {
	if _, err := NewHTTPSource("http://podpond-api.podpond-system:8000", "token", nil); err == nil {
		t.Fatal("plaintext remote control-plane URL was accepted")
	}
	if _, err := NewRelayProvider("http://relay.podpond-system/v1", "token", "deepseek-flash"); err == nil {
		t.Fatal("plaintext remote model relay URL was accepted")
	}
}

func TestHTTPSourceIncludesBoundedDetailOnRejectedStatus(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		writer.Header().Set("Content-Type", "application/json")
		writer.WriteHeader(http.StatusUnprocessableEntity)
		_, _ = writer.Write([]byte(`{"detail":"The Norma trace does not match"}` + strings.Repeat("x", 400)))
	}))
	defer server.Close()

	source, err := NewHTTPSource(server.URL, "worker-test-token", server.Client())
	if err != nil {
		t.Fatal(err)
	}
	err = source.Complete(context.Background(), Result{
		TaskID:     "T-thread-err",
		LeaseToken: "0123456789abcdef0123456789abcdef",
		Summary:    "summary",
	})
	if err == nil || !strings.Contains(err.Error(), "422") || !strings.Contains(err.Error(), "The Norma trace does not match") {
		t.Fatalf("expected status and detail snippet in error, got %v", err)
	}
	if len(err.Error()) > 320 {
		t.Fatalf("error message was not bounded: len=%d", len(err.Error()))
	}
}

func TestHTTPSourceClaimValidationFailureReleasesLease(t *testing.T) {
	var mu sync.Mutex
	var retryPayloads []map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		switch request.URL.Path {
		case "/api/v1/internal/worker/claim":
			writer.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(writer).Encode(Task{
				ID:          "T-invalid-claim",
				LeaseToken:  "2123456789abcdef0123456789abcdef",
				Namespace:   "kube-system",
				Target:      "api",
				Objective:   "inspect",
				Observation: Readiness,
			})
		case "/api/v1/internal/worker/retry":
			var body map[string]any
			_ = json.NewDecoder(request.Body).Decode(&body)
			mu.Lock()
			retryPayloads = append(retryPayloads, body)
			mu.Unlock()
			writer.WriteHeader(http.StatusAccepted)
			_, _ = writer.Write([]byte(`{"accepted":true}`))
		default:
			http.NotFound(writer, request)
		}
	}))
	defer server.Close()

	source, err := NewHTTPSource(server.URL, "worker-test-token", server.Client())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := source.Claim(context.Background()); err == nil {
		t.Fatal("expected invalid claim to return an error")
	}

	mu.Lock()
	defer mu.Unlock()
	if len(retryPayloads) != 1 || retryPayloads[0]["taskId"] != "T-invalid-claim" ||
		retryPayloads[0]["leaseToken"] != "2123456789abcdef0123456789abcdef" {
		t.Fatalf("expected invalid claim to release lease via /retry, got %+v", retryPayloads)
	}
}

func TestHTTPSourceRequestWrapsUnderlyingTransportError(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		writer.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()

	source, err := NewHTTPSource(server.URL, "worker-test-token", server.Client())
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, err = source.Claim(ctx)
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("expected wrapped context.Canceled error, got %v", err)
	}
}

func TestHTTPSourceDrainsResponsesAndStatusErrorsForKeepAlive(t *testing.T) {
	var mu sync.Mutex
	var remoteAddrs []string
	var callNum int
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		mu.Lock()
		remoteAddrs = append(remoteAddrs, request.RemoteAddr)
		callNum++
		n := callNum
		mu.Unlock()
		writer.Header().Set("Content-Type", "application/json")
		switch n {
		case 1:
			writer.WriteHeader(http.StatusAccepted)
			_, _ = writer.Write([]byte(`{"accepted":true}` + strings.Repeat(" ", 6000)))
		case 2:
			writer.WriteHeader(http.StatusAccepted)
			_, _ = writer.Write([]byte(`{"accepted":true}` + strings.Repeat(" ", 6000)))
		case 3:
			writer.WriteHeader(http.StatusUnprocessableEntity)
			_, _ = writer.Write([]byte(`{"detail":"bad trace"}` + strings.Repeat("z", 6000)))
		default:
			writer.WriteHeader(http.StatusNoContent)
		}
	}))
	defer server.Close()

	client := &http.Client{Transport: &http.Transport{MaxIdleConnsPerHost: 4}}
	source, err := NewHTTPSource(server.URL, "worker-test-token", client)
	if err != nil {
		t.Fatal(err)
	}
	task := Task{ID: "T-ka", LeaseToken: "0123456789abcdef0123456789abcdef"}
	if err := source.Complete(context.Background(), Result{TaskID: task.ID, LeaseToken: task.LeaseToken, Summary: "ok"}); err != nil {
		t.Fatal(err)
	}
	if err := source.Retry(context.Background(), task); err != nil {
		t.Fatal(err)
	}
	if err := source.Complete(context.Background(), Result{TaskID: task.ID, LeaseToken: task.LeaseToken, Summary: "bad"}); err == nil {
		t.Fatal("expected 422 error")
	}
	if err := source.Heartbeat(context.Background(), task); err != nil {
		t.Fatal(err)
	}

	mu.Lock()
	defer mu.Unlock()
	if len(remoteAddrs) != 4 {
		t.Fatalf("expected 4 requests, got %d", len(remoteAddrs))
	}
	for i := 1; i < len(remoteAddrs); i++ {
		if remoteAddrs[i] != remoteAddrs[0] {
			t.Fatalf("expected HTTP keep-alive connection reuse across Complete/Retry/statusError, got remote addrs %v", remoteAddrs)
		}
	}
}

func TestNewHTTPSourceAndRelayProviderCloneDefaultTransport(t *testing.T) {
	source, err := NewHTTPSource("http://127.0.0.1:8000", "worker-test-token", nil)
	if err != nil {
		t.Fatal(err)
	}
	tr, ok := source.client.Transport.(*http.Transport)
	if !ok {
		t.Fatalf("expected *http.Transport on HTTPSource, got %T", source.client.Transport)
	}
	if tr.Proxy != nil {
		t.Fatal("expected HTTPSource transport Proxy to be nil")
	}
	if tr.TLSHandshakeTimeout == 0 || tr.IdleConnTimeout == 0 {
		t.Fatalf("expected HTTPSource transport to clone DefaultTransport timeouts, got TLSHandshakeTimeout=%v IdleConnTimeout=%v", tr.TLSHandshakeTimeout, tr.IdleConnTimeout)
	}

	prov, err := NewRelayProvider("http://127.0.0.1:8000/v1", "relay-token", "deepseek-flash")
	if err != nil {
		t.Fatal(err)
	}
	rp, ok := prov.(*relayProvider)
	if !ok {
		t.Fatalf("expected *relayProvider, got %T", prov)
	}
	if rp.transport.Proxy != nil {
		t.Fatal("expected relayProvider transport Proxy to be nil")
	}
	if rp.transport.TLSHandshakeTimeout == 0 || rp.transport.IdleConnTimeout == 0 {
		t.Fatalf("expected relayProvider transport to clone DefaultTransport timeouts, got TLSHandshakeTimeout=%v IdleConnTimeout=%v", rp.transport.TLSHandshakeTimeout, rp.transport.IdleConnTimeout)
	}
	// Ensure we did not mutate http.DefaultTransport.
	if def, ok := http.DefaultTransport.(*http.Transport); ok && def.Proxy == nil {
		t.Fatal("http.DefaultTransport.Proxy was mutated")
	}
	_ = net.ErrClosed
}

func TestNewRelayProviderTrimsTrailingSlash(t *testing.T) {
	var paths []string
	var mu sync.Mutex
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		paths = append(paths, r.URL.Path)
		mu.Unlock()
		if r.URL.Path != "/v1/chat/completions" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"id":"chat-1","choices":[{"finish_reason":"stop","message":{"role":"assistant","content":"ok"}}],"usage":{"prompt_tokens":1,"completion_tokens":1}}`))
	}))
	defer server.Close()

	baseProvider, err := NewRelayProvider(server.URL+"/v1/", "relay-secret-token", "deepseek-flash")
	if err != nil {
		t.Fatalf("NewRelayProvider with trailing slash failed: %v", err)
	}
	if _, _, _, err := baseProvider.Complete(context.Background(), llm.CompletionRequest{
		Messages: []llm.Message{llm.UserText("hi")},
	}); err != nil {
		t.Fatalf("baseProvider.Complete with trailing slash failed: %v", err)
	}
	routed := baseProvider.(ModelScopedProvider).WithModel("deepseek-v4.1")
	if _, _, _, err := routed.Complete(context.Background(), llm.CompletionRequest{
		Messages: []llm.Message{llm.UserText("hi")},
	}); err != nil {
		t.Fatalf("routed.Complete with trailing slash failed: %v", err)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(paths) != 2 || paths[0] != "/v1/chat/completions" || paths[1] != "/v1/chat/completions" {
		t.Fatalf("expected /v1/chat/completions without double slash, got %v", paths)
	}
}
