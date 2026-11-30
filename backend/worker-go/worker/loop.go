package worker

import (
	"context"
	"log"
	"time"
)

func (runner *Runner) RunLoop(ctx context.Context, source TaskSource) {
	delay := time.Second
	for ctx.Err() == nil {
		claimCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
		task, err := source.Claim(claimCtx)
		cancel()
		if err != nil {
			log.Printf("worker claim unavailable: %T", err)
			if !wait(ctx, delay) {
				return
			}
			delay = min(delay*2, 15*time.Second)
			continue
		}
		if task == nil {
			delay = time.Second
			if !wait(ctx, delay) {
				return
			}
			continue
		}

		taskCtx, taskCancel := context.WithTimeout(ctx, 110*time.Second)
		go pulse(taskCtx, source, *task)
		result, runErr := runner.Run(taskCtx, *task)
		taskCancel()
		if runErr != nil {
			log.Printf("worker task failed (%s): %v", task.ID, runErr)
			retryCtx, retryCancel := context.WithTimeout(ctx, 10*time.Second)
			if err := source.Retry(retryCtx, *task); err != nil && ctx.Err() == nil {
				log.Printf("worker retry release failed: %T", err)
			}
			retryCancel()
			continue
		}

		completeCtx, completeCancel := context.WithTimeout(ctx, 15*time.Second)
		if err := source.Complete(completeCtx, result); err != nil && ctx.Err() == nil {
			log.Printf("worker result delivery failed (%s): %v", task.ID, err)
			retryCtx, retryCancel := context.WithTimeout(ctx, 10*time.Second)
			if releaseErr := source.Retry(retryCtx, *task); releaseErr != nil && ctx.Err() == nil {
				log.Printf("worker retry release failed (%s): %v", task.ID, releaseErr)
			}
			retryCancel()
		}
		completeCancel()
	}
}

func pulse(ctx context.Context, source TaskSource, task Task) {
	for wait(ctx, 15*time.Second) {
		pulseCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
		err := source.Heartbeat(pulseCtx, task)
		cancel()
		if err != nil && ctx.Err() == nil {
			log.Printf("worker heartbeat unavailable: %T", err)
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
