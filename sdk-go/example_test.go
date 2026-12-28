package errtap_test

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"os"
	"time"

	// Named so that pkg.go.dev can show these examples as complete programs.
	errtap "github.com/ErrTap/errtap-sdks/sdk-go"
)

// Report an error, then wait for it to be sent before the program exits.
func Example() {
	client := errtap.New(errtap.Options{
		DSN:         os.Getenv("ERRTAP_DSN"),
		Environment: "development",
	})

	// Wrap errors with %w. With %v, ErrTap cannot see the cause.
	err := fmt.Errorf("load order: %w", context.DeadlineExceeded)
	client.CaptureError(context.Background(), err)

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := client.Flush(ctx); err != nil {
		log.Print(err)
	}
}

// Middleware reports panics. Pass returned errors to CaptureError yourself,
// with the request's context.
func ExampleClient_Middleware() {
	client := errtap.New(errtap.Options{
		DSN:       os.Getenv("ERRTAP_DSN"),
		TraceHTTP: true, // Optional. Times every request.
	})
	loadOrder := func(ctx context.Context, id string) (string, error) {
		return "", context.DeadlineExceeded
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /orders/{id}", func(w http.ResponseWriter, r *http.Request) {
		order, err := loadOrder(r.Context(), r.PathValue("id"))
		if err != nil {
			client.CaptureError(r.Context(), err)
			http.Error(w, "Unable to load order", http.StatusInternalServerError)
			return
		}
		fmt.Fprintln(w, order)
	})

	log.Fatal(http.ListenAndServe(":8080", client.Middleware(mux)))
}

// Defer Recover in each goroutine that you want to watch. The panic continues
// after it is reported.
func ExampleClient_Recover() {
	client := errtap.New(errtap.Options{DSN: os.Getenv("ERRTAP_DSN")})
	sendReceipt := func(ctx context.Context) {}

	go func() {
		ctx := errtap.WithJob(context.Background(), "SendReceipt", "emails")
		defer client.Recover(ctx)
		sendReceipt(ctx)
	}()
}

// Pass the returned context to the work inside, so that its timings, logs and
// errors join the same trace.
func ExampleClient_StartSpan() {
	client := errtap.New(errtap.Options{DSN: os.Getenv("ERRTAP_DSN")})
	saveOrder := func(ctx context.Context) error { return nil }

	checkout := func(ctx context.Context) (err error) {
		ctx, span := client.StartSpan(ctx, "custom", "checkout")
		defer func() { span.End(err) }()
		return saveOrder(ctx)
	}

	if err := checkout(context.Background()); err != nil {
		log.Print(err)
	}
}

// Every call is timed. Only the listed origins receive the trace ID.
func ExampleClient_TraceTransport() {
	client := errtap.New(errtap.Options{DSN: os.Getenv("ERRTAP_DSN")})
	api := &http.Client{
		Transport: client.TraceTransport(nil, "https://payments.example.com"),
	}

	// In a handler, use r.Context() so that the call joins the request's trace.
	ctx := context.Background()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://payments.example.com/health", nil)
	if err != nil {
		log.Fatal(err)
	}
	res, err := api.Do(req)
	if err != nil {
		log.Fatal(err)
	}
	defer res.Body.Close()
}

// Use the same RunID for the start and the end of one run.
func ExampleClient_CheckIn() {
	client := errtap.New(errtap.Options{})
	importOrders := func(ctx context.Context) error { return nil }

	ctx := context.Background()
	url := os.Getenv("ERRTAP_HEARTBEAT_URL") // From your cron monitor.
	start := time.Now()
	runID := start.UTC().Format(time.RFC3339Nano)
	client.CheckIn(ctx, url, errtap.Heartbeat{Status: "start", RunID: runID})

	err := importOrders(ctx)

	result := errtap.Heartbeat{Status: "success", RunID: runID, Duration: time.Since(start)}
	if err != nil {
		result.Status, result.Error = "failure", "Import failed"
	}
	client.CheckIn(ctx, url, result)
}
