# PodPond Norma worker

This stateless Go process uses Norma v0.4.4 for one isolated read-only observation task at a time. The Worker has no Kubernetes credentials. [Apache-2.0 license](https://github.com/Autumn-27/norma/blob/v0.4.4/LICENSE)

## Capabilities

The worker constructs `agentcore.Session` with an explicit non-nil tool slice. Norma therefore does not register its default Bash, Read, Write, Edit, filesystem, or background-task capabilities. The only tool is `observe_demo_app`. Its closure binds the assigned namespace, resource, and observation kind. Tool inputs cannot expand transaction scope, unknown observations are denied, and a task can make one bounded observation call.

The process calls the control plane only over authenticated HTTPS. Its provider calls an OpenAI-compatible Chat Completions endpoint on the control plane's model relay. The Electron device's relay forwards that request through its existing main-process model profile. The relay holds no DeepSeek credential, and the Worker contains no model-provider credential.

## Internal API contract

The FastAPI control plane exposes these internal routes to this workload only. Each request has `Authorization: Bearer <PODPOND_WORKER_TOKEN>`.

| Method | Path | Result |
| --- | --- | --- |
| POST | `/api/v1/internal/worker/claim` | 204 when idle, otherwise one `Task` lease |
| POST | `/api/v1/internal/worker/observe` | Bounded observation JSON; validates active lease and exact scope |
| POST | `/api/v1/internal/worker/complete` | Accepted typed summary and token accounting |
| POST | `/api/v1/internal/worker/retry` | Releases a transiently failed task lease for retry |
| POST | `/api/v1/relay/v1/chat/completions` | OpenAI-compatible relay; supports streaming and tool calls |

The control plane must re-check that each operation's task ID and lease token match the current active lease, the namespace is exactly `demo-app`, and the target/kind match the leased task. The relay token must be distinct from the Worker token. It authorizes only model requests and is not a DeepSeek API key.

## Local build

Set `PODPOND_CONTROL_API_URL` to the control-plane HTTPS origin and `PODPOND_MODEL_RELAY_URL` to its HTTPS base ending in `/api/v1/relay/v1`. Inject `PODPOND_WORKER_TOKEN` and `PODPOND_MODEL_RELAY_TOKEN` through the runtime secret manager. `PODPOND_MODEL_NAME` defaults to `deepseek-flash`. Loopback HTTP is supported for local integration tests.

```powershell
go test -race ./...
go vet ./...
docker build -t podpond-worker:0.1.0 .
```

No live endpoint is contacted by the unit tests.
