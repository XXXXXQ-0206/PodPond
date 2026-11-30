package worker

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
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
