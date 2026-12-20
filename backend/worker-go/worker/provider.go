package worker

import (
	"errors"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/Autumn-27/norma/llm"
)

func newDirectTransport() *http.Transport {
	if base, ok := http.DefaultTransport.(*http.Transport); ok {
		tr := base.Clone()
		tr.Proxy = nil
		return tr
	}
	return &http.Transport{
		Proxy:                 nil,
		DialContext:           (&net.Dialer{Timeout: 30 * time.Second, KeepAlive: 30 * time.Second}).DialContext,
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          100,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   10 * time.Second,
		ExpectContinueTimeout: 1 * time.Second,
	}
}

type ModelScopedProvider interface {
	WithModel(model string) llm.Provider
}

type requestedModelTransport struct {
	base  http.RoundTripper
	model string
}

func (rt *requestedModelTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	clone := req.Clone(req.Context())
	if clone.Header == nil {
		clone.Header = make(http.Header)
	}
	clone.Header.Set("X-PodPond-Requested-Model", rt.model)
	return rt.base.RoundTrip(clone)
}

type relayProvider struct {
	llm.Provider
	transport *http.Transport
	baseURL   string
	bearer    string
	model     string
}

func (rp *relayProvider) WithModel(model string) llm.Provider {
	clean := strings.TrimSpace(model)
	if clean == "" || !modelIDPattern.MatchString(clean) {
		return rp.Provider
	}
	client := &http.Client{
		Transport:     &requestedModelTransport{base: rp.transport, model: clean},
		Timeout:       90 * time.Second,
		CheckRedirect: refuseRedirect,
	}
	scoped, err := llm.NewProvider(llm.Config{
		Format:               llm.FormatOpenAI,
		BaseURL:              rp.baseURL,
		APIKey:               rp.bearer,
		Model:                clean,
		HTTPClient:           client,
		MaxRetries:           1,
		EmptyResponseRetries: -1,
		ThinkingType:         "disabled",
	})
	if err != nil {
		return rp.Provider
	}
	return scoped
}

func NewRelayProvider(baseURL, bearer, model string) (llm.Provider, error) {
	if strings.TrimSpace(bearer) == "" || len(bearer) > 4096 ||
		strings.TrimSpace(bearer) != bearer || strings.ContainsAny(bearer, "\r\n") {
		return nil, errors.New("model relay token must be configured")
	}
	if strings.TrimSpace(model) == "" || len(model) > 128 {
		return nil, errors.New("model name must be configured")
	}
	parsed, err := url.Parse(baseURL)
	if err != nil || parsed.Hostname() == "" || parsed.User != nil || parsed.RawQuery != "" ||
		parsed.Fragment != "" || parsed.Opaque != "" || hasDotPathSegment(parsed.Path) ||
		(parsed.Scheme != "https" && !(parsed.Scheme == "http" && parsed.Hostname() == "127.0.0.1")) {
		return nil, errors.New("model relay URL must use HTTPS or loopback HTTP")
	}
	cleanBaseURL := strings.TrimRight(baseURL, "/")
	transport := newDirectTransport()
	client := &http.Client{Transport: transport, Timeout: 90 * time.Second, CheckRedirect: refuseRedirect}
	provider, err := llm.NewProvider(llm.Config{
		Format:               llm.FormatOpenAI,
		BaseURL:              cleanBaseURL,
		APIKey:               bearer,
		Model:                model,
		HTTPClient:           client,
		MaxRetries:           1,
		EmptyResponseRetries: -1,
		ThinkingType:         "disabled",
	})
	if err != nil {
		transport.CloseIdleConnections()
		return nil, err
	}
	return &relayProvider{
		Provider:  provider,
		transport: transport,
		baseURL:   cleanBaseURL,
		bearer:    bearer,
		model:     model,
	}, nil
}
