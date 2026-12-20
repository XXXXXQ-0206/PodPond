package worker

import (
	"context"
	"log"
	"sync"
	"sync/atomic"
	"time"
)

const (
	defaultHeartbeatInterval = 15 * time.Second
	defaultClaimPollDelay    = time.Second
	maxClaimRetryDelay       = 15 * time.Second
	cleanupTimeout           = 5 * time.Second
)

func (runner *Runner) effectiveHeartbeatInterval() time.Duration {
	if runner.heartbeatInterval > 0 {
		return runner.heartbeatInterval
	}
	return defaultHeartbeatInterval
}

func (runner *Runner) effectiveClaimPollDelay() time.Duration {
	if runner.claimPollDelay > 0 {
		return runner.claimPollDelay
	}
	return defaultClaimPollDelay
}

func (runner *Runner) RunLoop(ctx context.Context, source TaskSource) {
	baseDelay := runner.effectiveClaimPollDelay()
	delay := baseDelay
	for ctx.Err() == nil {
		claimCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
		task, err := source.Claim(claimCtx)
		cancel()
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			log.Printf("worker claim unavailable: %T", err)
			if !wait(ctx, delay) {
				return
			}
			delay = min(delay*2, maxClaimRetryDelay)
			continue
		}
		if task == nil {
			delay = baseDelay
			if !wait(ctx, delay) {
				return
			}
			continue
		}
		delay = baseDelay

		taskCtx, taskCancel := context.WithTimeout(ctx, 110*time.Second)
		var leaseLost atomic.Bool
		var pulseWG sync.WaitGroup
		pulseWG.Add(1)
		go func() {
			defer pulseWG.Done()
			pulse(taskCtx, source, *task, runner.effectiveHeartbeatInterval(), func() {
				leaseLost.Store(true)
				taskCancel()
			})
		}()
		result, runErr := runner.Run(taskCtx, *task)
		taskCancel()
		pulseWG.Wait()
		if runErr != nil {
			if leaseLost.Load() {
				log.Printf("worker lease lost (%s), canceled task execution", task.ID)
				continue
			}
			log.Printf("worker task failed (%s): %v", task.ID, runErr)
			retryCtx, retryCancel := context.WithTimeout(context.Background(), cleanupTimeout)
			if err := source.Retry(retryCtx, *task); err != nil {
				log.Printf("worker retry release failed (%s): %v", task.ID, err)
			}
			retryCancel()
			continue
		}

		completeTimeout := 15 * time.Second
		if ctx.Err() != nil {
			completeTimeout = cleanupTimeout
		}
		completeCtx, completeCancel := context.WithTimeout(context.Background(), completeTimeout)
		completeErr := source.Complete(completeCtx, result)
		completeCancel()
		if completeErr != nil {
			log.Printf("worker result delivery failed (%s): %v", task.ID, completeErr)
			if !isLeaseConflict(completeErr) {
				retryCtx, retryCancel := context.WithTimeout(context.Background(), cleanupTimeout)
				if releaseErr := source.Retry(retryCtx, *task); releaseErr != nil {
					log.Printf("worker retry release failed (%s): %v", task.ID, releaseErr)
				}
				retryCancel()
			}
		}
	}
}

func pulse(ctx context.Context, source TaskSource, task Task, interval time.Duration, onLeaseLost func()) {
	for wait(ctx, interval) {
		pulseCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
		err := source.Heartbeat(pulseCtx, task)
		cancel()
		if err == nil {
			continue
		}
		if isLeaseConflict(err) {
			log.Printf("worker heartbeat rejected with conflict (%s): %v", task.ID, err)
			if onLeaseLost != nil {
				onLeaseLost()
			}
			return
		}
		if ctx.Err() == nil {
			log.Printf("worker heartbeat unavailable: %v", err)
		}
	}
}

func wait(ctx context.Context, delay time.Duration) bool {
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}
