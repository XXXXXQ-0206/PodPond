package main

import (
	"context"
	"errors"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"podpond/worker/worker"
)

func main() {
	controlURL := required("PODPOND_CONTROL_API_URL")
	workerToken := required("PODPOND_WORKER_TOKEN")
	relayURL := required("PODPOND_MODEL_RELAY_URL")
	relayToken := required("PODPOND_MODEL_RELAY_TOKEN")
	model := os.Getenv("PODPOND_MODEL_NAME")
	if model == "" {
		model = "deepseek-flash"
	}

	source, err := worker.NewHTTPSource(controlURL, workerToken, nil)
	if err != nil {
		log.Fatal("worker API configuration is invalid")
	}
	provider, err := worker.NewRelayProvider(relayURL, relayToken, model)
	if err != nil {
		log.Fatal("model relay configuration is invalid")
	}
	runner := worker.NewRunner(provider, source, source)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	httpServer := &http.Server{
		Addr:              healthAddr(),
		ReadHeaderTimeout: 3 * time.Second,
		Handler: http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
			if request.Method != http.MethodGet {
				http.Error(writer, "method not allowed", http.StatusMethodNotAllowed)
				return
			}
			switch request.URL.Path {
			case "/health/live", "/health/ready":
				writer.Header().Set("Content-Type", "application/json")
				_, _ = writer.Write([]byte(`{"status":"ok"}`))
			default:
				http.NotFound(writer, request)
			}
		}),
	}
	go func() {
		if err := httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Printf("worker health server stopped: %T", err)
			stop()
		}
	}()
	log.Print("PodPond Norma worker started")
	runner.RunLoop(ctx, source)
	shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := httpServer.Shutdown(shutdown); err != nil {
		log.Print("worker health server shutdown timed out")
	}
}

func healthAddr() string {
	raw := strings.TrimSpace(os.Getenv("PODPOND_WORKER_HEALTH_ADDR"))
	if raw == "" {
		return ":8081"
	}
	host, portText, err := net.SplitHostPort(raw)
	port, portErr := strconv.Atoi(portText)
	if err != nil || portErr != nil || port < 0 || port > 65535 || (host != "" && host != "127.0.0.1") {
		log.Fatal("worker health address is invalid")
	}
	return raw
}

func required(key string) string {
	value := strings.TrimSpace(os.Getenv(key))
	if value == "" || len(value) > 4096 {
		log.Fatalf("required worker configuration is missing: %s", key)
	}
	return value
}
