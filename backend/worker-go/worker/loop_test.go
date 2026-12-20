package worker

import (
	"context"
	"errors"
	"iter"
	"net/http"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/Autumn-27/norma/llm"
)

type loopFakeSource struct {
	mu              sync.Mutex
	tasks           []Task
	claimIndex      int
	claimCalled     chan struct{}
	retryCalls      []Task
	retryCtxErrs    []error
	completeCalls   []Result
	completeCtxErrs []error
	heartbeatFunc   func(ctx context.Context, task Task) error
	observeFunc     func(ctx context.Context, task Task, kind ObservationKind) (Observation, error)
	progressUpdates []AgentUpdate
}

func (s *loopFakeSource) Claim(ctx context.Context) (*Task, error) {
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.claimIndex >= len(s.tasks) {
		return nil, nil
	}
	task := s.tasks[s.claimIndex]
	s.claimIndex++
	if s.claimCalled != nil {
		select {
		case s.claimCalled <- struct{}{}:
		default:
		}
	}
	return &task, nil
}

func (s *loopFakeSource) Complete(ctx context.Context, result Result) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.completeCalls = append(s.completeCalls, result)
	s.completeCtxErrs = append(s.completeCtxErrs, ctx.Err())
	return ctx.Err()
}

func (s *loopFakeSource) Retry(ctx context.Context, task Task) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.retryCalls = append(s.retryCalls, task)
	s.retryCtxErrs = append(s.retryCtxErrs, ctx.Err())
	return ctx.Err()
}

func (s *loopFakeSource) Heartbeat(ctx context.Context, task Task) error {
	if s.heartbeatFunc != nil {
		return s.heartbeatFunc(ctx, task)
	}
	return nil
}

func (s *loopFakeSource) AgentProgress(_ context.Context, _ Task, update AgentUpdate) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.progressUpdates = append(s.progressUpdates, update)
	return nil
}

func (s *loopFakeSource) Observe(ctx context.Context, task Task, kind ObservationKind) (Observation, error) {
	if s.observeFunc != nil {
		return s.observeFunc(ctx, task, kind)
	}
	return Observation{
		Output:      map[string]any{"ready": "2/2", "namespace": task.Namespace},
		ResourceRef: []string{"order-api-abc"},
	}, nil
}

func TestRunLoopReleasesLeaseWithDetachedContextOnShutdown(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	started := make(chan struct{})
	provider := &blockingOnFirstCallProvider{
		onStart: func() {
			close(started)
		},
	}
	source := &loopFakeSource{
		tasks: []Task{{
			ID: "T-shutdown-retry", LeaseToken: "0123456789abcdef0123456789abcdef",
			Namespace: AllowedNamespace, Target: "order-api",
			Objective: "inspect order-api", Observation: Readiness,
		}},
	}
	runner := NewRunner(provider, source, source)
	runner.claimPollDelay = 5 * time.Millisecond
	runner.heartbeatInterval = 50 * time.Millisecond

	done := make(chan struct{})
	go func() {
		defer close(done)
		runner.RunLoop(ctx, source)
	}()

	<-started
	cancel()

	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("RunLoop did not exit after cancellation")
	}

	source.mu.Lock()
	defer source.mu.Unlock()
	if len(source.retryCalls) != 1 || source.retryCalls[0].ID != "T-shutdown-retry" {
		t.Fatalf("expected Retry to release lease on shutdown, got %+v", source.retryCalls)
	}
	if source.retryCtxErrs[0] != nil {
		t.Fatalf("expected Retry to use detached non-canceled context on shutdown, got ctx.Err()=%v", source.retryCtxErrs[0])
	}
}

func TestRunLoopDeliversCompleteWithDetachedContextOnShutdown(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	base := &scriptedProvider{}
	provider := &cancelAfterFinalStreamProvider{
		inner:  base,
		cancel: cancel,
	}
	source := &loopFakeSource{
		tasks: []Task{{
			ID: "T-shutdown-complete", LeaseToken: "0123456789abcdef0123456789abcdef",
			Namespace: AllowedNamespace, Target: "order-api",
			Objective: "inspect order-api", Observation: Readiness,
		}},
	}
	runner := NewRunner(provider, source, source)
	runner.claimPollDelay = 5 * time.Millisecond
	runner.heartbeatInterval = 50 * time.Millisecond

	done := make(chan struct{})
	go func() {
		defer close(done)
		runner.RunLoop(ctx, source)
	}()

	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("RunLoop did not exit after Complete on shutdown")
	}

	source.mu.Lock()
	defer source.mu.Unlock()
	if len(source.completeCalls) != 1 || source.completeCalls[0].TaskID != "T-shutdown-complete" {
		t.Fatalf("expected Complete to be called once, got %+v", source.completeCalls)
	}
	if source.completeCtxErrs[0] != nil {
		t.Fatalf("expected Complete to use detached non-canceled context on shutdown, got ctx.Err()=%v", source.completeCtxErrs[0])
	}
}

func TestRunLoopCancelsTaskAndWaitsForPulseOnHeartbeat409(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	var pulseActive atomic.Bool
	var pulseExited atomic.Bool
	var runCtxCanceled atomic.Bool
	provider := &blockingOnFirstCallProvider{
		onCanceled: func() {
			runCtxCanceled.Store(true)
			cancel()
		},
	}

	source := &loopFakeSource{
		tasks: []Task{{
			ID: "T-lease-409", LeaseToken: "0123456789abcdef0123456789abcdef",
			Namespace: AllowedNamespace, Target: "order-api",
			Objective: "inspect order-api", Observation: Readiness,
		}},
		heartbeatFunc: func(_ context.Context, _ Task) error {
			pulseActive.Store(true)
			defer func() {
				pulseActive.Store(false)
				pulseExited.Store(true)
			}()
			return &HTTPStatusError{
				Prefix:     "worker heartbeat rejected",
				StatusCode: http.StatusConflict,
				Detail:     "Worker lease is no longer current",
			}
		},
	}

	runner := NewRunner(provider, source, source)
	runner.claimPollDelay = 5 * time.Millisecond
	runner.heartbeatInterval = 15 * time.Millisecond

	done := make(chan struct{})
	go func() {
		defer close(done)
		runner.RunLoop(ctx, source)
	}()

	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("RunLoop did not cancel task upon heartbeat 409 conflict")
	}

	if !runCtxCanceled.Load() {
		t.Fatal("expected heartbeat 409 to cancel running task context")
	}
	if pulseActive.Load() || !pulseExited.Load() {
		t.Fatalf("expected pulse goroutine to have exited cleanly before RunLoop continued: active=%v exited=%v", pulseActive.Load(), pulseExited.Load())
	}
}

func TestRunLoopWaitsForPulseGoroutineBeforeReturning(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	var heartbeatReturned atomic.Bool
	inHeartbeat := make(chan struct{})
	var once sync.Once

	source := &loopFakeSource{
		tasks: []Task{{
			ID: "T-wait-pulse", LeaseToken: "0123456789abcdef0123456789abcdef",
			Namespace: AllowedNamespace, Target: "order-api",
			Objective: "inspect order-api", Observation: Readiness,
		}},
		heartbeatFunc: func(hbCtx context.Context, _ Task) error {
			once.Do(func() { close(inHeartbeat) })
			<-hbCtx.Done()
			time.Sleep(30 * time.Millisecond)
			heartbeatReturned.Store(true)
			return hbCtx.Err()
		},
	}

	provider := &blockingOnFirstCallProvider{}
	runner := NewRunner(provider, source, source)
	runner.claimPollDelay = 5 * time.Millisecond
	runner.heartbeatInterval = 10 * time.Millisecond

	done := make(chan struct{})
	go func() {
		defer close(done)
		runner.RunLoop(ctx, source)
	}()

	select {
	case <-inHeartbeat:
	case <-time.After(2 * time.Second):
		t.Fatal("heartbeat did not start")
	}
	cancel()

	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("RunLoop did not finish")
	}

	if !heartbeatReturned.Load() {
		t.Fatal("RunLoop returned before pulse goroutine finished exiting")
	}
}

type blockingOnFirstCallProvider struct {
	once       sync.Once
	onStart    func()
	onCanceled func()
}

func (p *blockingOnFirstCallProvider) Stream(ctx context.Context, _ llm.CompletionRequest) iter.Seq2[llm.StreamEvent, error] {
	return func(yield func(llm.StreamEvent, error) bool) {
		p.once.Do(func() {
			if p.onStart != nil {
				p.onStart()
			}
		})
		<-ctx.Done()
		if p.onCanceled != nil {
			p.onCanceled()
		}
		yield(llm.StreamEvent{}, ctx.Err())
	}
}

func (*blockingOnFirstCallProvider) Complete(context.Context, llm.CompletionRequest) (llm.Message, string, llm.Usage, error) {
	return llm.Message{}, "", llm.Usage{}, errors.New("unexpected non-streaming call")
}

type cancelAfterFinalStreamProvider struct {
	inner  *scriptedProvider
	cancel context.CancelFunc
}

func (p *cancelAfterFinalStreamProvider) Stream(ctx context.Context, req llm.CompletionRequest) iter.Seq2[llm.StreamEvent, error] {
	seq := p.inner.Stream(ctx, req)
	p.inner.mu.Lock()
	isFinalParent := len(req.Tools) > 0 && p.inner.parentCalls >= 3
	p.inner.mu.Unlock()
	if !isFinalParent {
		return seq
	}
	return func(yield func(llm.StreamEvent, error) bool) {
		for ev, err := range seq {
			if !yield(ev, err) {
				return
			}
		}
		p.cancel()
	}
}

func (p *cancelAfterFinalStreamProvider) Complete(ctx context.Context, req llm.CompletionRequest) (llm.Message, string, llm.Usage, error) {
	return p.inner.Complete(ctx, req)
}
