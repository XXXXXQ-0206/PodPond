import type { ConsoleSnapshot, SpillLogPage } from '../types/domain';

export const RBAC_YAML = `apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata:
  namespace: demo-app
  name: podpond-operator
rules:
  - apiGroups: ["apps"]
    resources: ["deployments"]
    verbs: ["get", "list", "watch"]
  - apiGroups: ["apps"]
    resources: ["deployments", "deployments/scale"]
    resourceNames: ["order-api", "redis-store"]
    verbs: ["get", "patch"]
  - apiGroups: [""]
    resources: ["pods", "events"]
    verbs: ["get", "list", "watch"]
  - apiGroups: [""]
    resources: ["pods/log"]
    verbs: ["get"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: podpond-worker
  namespace: demo-app
subjects:
  - kind: ServiceAccount
    name: podpond-worker
    namespace: podpond-system
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: Role
  name: podpond-operator`;

export const initialSnapshot: ConsoleSnapshot = {
  capabilities: { scaleApproval: true, remediationApproval: true, normaWorker: true },
  authorizationPolicy: { mode: 'manual', timeoutSeconds: 60 },
  rawAlertCount: 42,
  suppressedCount: 38,
  threads: [
    {
      id: 'T-104', target: 'order-api', namespace: 'demo-app', alertName: 'OOMKilled', severity: 'critical',
      agentTeam: [
        { id: 'norma-104', role: 'lead', label: '事务协调', status: 'completed', totalTokens: 420,
          summary: '汇总成员发现，准备提交回滚方案。' },
        { id: 'diagnose-104', role: 'diagnostician', parentRole: 'lead', label: '现象诊断', status: 'completed',
          totalTokens: 920, summary: '内存持续增长且 QPS 平稳，确认 v2.1-leak 引入内存泄漏。' },
        { id: 'review-104', role: 'recovery_reviewer', parentRole: 'lead', label: '恢复方案复核', status: 'completed',
          totalTokens: 670, summary: '确认稳定镜像可用，回滚范围限定在 demo-app/order-api。' },
      ],
      status: 'pending_approval', workerId: 'Worker-01', routingMode: 'Slow Path → Worker Direct',
      createdAt: '19:20:07', durationMs: 4120, totalTokens: 2010,
      metricsProfile: {
        memorySeries: [148, 195, 260, 345, 428, 495, 512, 512], cpuSeries: [22, 26, 25, 29, 31, 28, 34, 30],
        errorSeries: [0, 0, 1, 4, 12, 28, 45, 42], limitMi: 512,
        labels: ['19:17', '19:18', '19:18:30', '19:19', '19:19:30', '19:20', '19:20:15', 'Now'],
      },
      pendingApproval: {
        id: 'T-104-r1',
        title: '回滚 Deployment 镜像至稳定版本', toolName: 'k8s_rollout_deployment', riskLevel: 'HIGH_RISK',
        targetResource: 'deployment/order-api · demo-app', resolutionType: 'rollback',
        reason: 'v2.1-leak 版本出现内存持续增长，QPS 保持平稳。回滚到稳定镜像可移除已确认的泄漏版本。',
        yamlDiff: [
          { kind: 'context', text: 'apiVersion: apps/v1' }, { kind: 'context', text: 'kind: Deployment' },
          { kind: 'context', text: 'metadata:' }, { kind: 'context', text: '  name: order-api' },
          { kind: 'context', text: '  namespace: demo-app' }, { kind: 'context', text: 'spec:' },
          { kind: 'context', text: '  template:' }, { kind: 'context', text: '    spec:' },
          { kind: 'context', text: '      containers:' }, { kind: 'context', text: '      - name: order-api' },
          { kind: 'delete', text: '        image: registry.local/order-api:v2.1-leak' },
          { kind: 'add', text: '        image: registry.local/order-api:v1.0-stable' },
          { kind: 'context', text: '        resources:' }, { kind: 'context', text: '          limits:' },
          { kind: 'context', text: '            memory: "512Mi"' },
        ],
      },
      postMortem: null,
      steps: [
        { id: '104-1', role: 'Router', roleType: 'router', timestamp: '19:20:07.120', latencyMs: 320, tokens: 410,
          thinking: 'Alertmanager 告警通过 Fast Path。Router 检查 Thread 订阅表后创建隔离上下文，并将诊断工作派发给 Worker-01。Router 不持有 K8s 写权限。',
          toolCall: { name: 'dispatch_worker_thread', args: { thread_id: 'T-104', namespace: 'demo-app', deployment: 'order-api', worker_id: 'Worker-01' }, output: { status: 'dispatched', watchdog_registered: true } } },
        { id: '104-2', role: 'Worker-01', roleType: 'worker', timestamp: '19:20:08.450', latencyMs: 1120, tokens: 680,
          thinking: '先读取 Pod 生命周期事件和压缩后的 Inline 日志摘要。原始容器日志按需保存在 Spill 中，避免整批日志进入上下文。',
          inlineSpill: { refId: 'spill-9a3f', inlineTokens: 542, totalLines: 2421, ratio: '91%' },
          toolCall: { name: 'k8s_get_pod_diagnostics', args: { namespace: 'demo-app', pod_name: 'order-api-7f8b9c-x9k2p', mode: 'inline_and_spill' }, output: { last_exit_code: 137, reason: 'OOMKilled', restart_count: 4, image: 'order-api:v2.1-leak', spill_ref_id: 'spill-9a3f' } } },
        { id: '104-3', role: 'Worker-01', roleType: 'worker', timestamp: '19:20:10.310', latencyMs: 1840, tokens: 920,
          thinking: 'QPS 接近基线而内存持续线性增长，迹象更符合版本回归而非流量峰值。关联堆栈中的 audit 缓冲区增长，根因置信度较高。',
          toolCall: { name: 'query_promql', args: { qps_5m: 'sum(rate(http_requests_total{app="order-api"}[5m]))', mem_slope: 'deriv(container_memory_working_set_bytes[5m])' }, output: { qps: '12.4 req/s · baseline 11.8', memory_slope: '+2.48 MiB/s', rca_confidence: 0.96 } } },
        { id: '104-4', role: 'Guardrail', roleType: 'guardrail', timestamp: '19:20:11.240', latencyMs: 840, tokens: 0,
          thinking: '镜像回滚属于高危变更，已按护栏规则挂起等待人工审批。',
          toolCall: { name: 'k8s_rollout_deployment', args: { namespace: 'demo-app', deployment: 'order-api', target_image: 'registry.local/order-api:v1.0-stable' }, output: { intercepted: true, policy: 'HIGH_RISK_HITL_REQUIRED' } } },
      ],
    },
    {
      id: 'T-103', target: 'order-api', namespace: 'demo-app', alertName: 'HighCPU', severity: 'warning',
      status: 'resolved', workerId: 'Worker-02', routingMode: 'Slow Path → Auto-Healed', createdAt: '18:41:14', durationMs: 2850, totalTokens: 1420,
      metricsProfile: { memorySeries: [142, 145, 148, 151, 149, 146, 145, 144], cpuSeries: [24, 58, 92, 96, 84, 48, 32, 29], errorSeries: [0, 0, 2, 5, 1, 0, 0, 0], limitMi: 512, labels: ['18:40', '18:41', '18:41:30', '18:42', '18:42:30', '18:43', '18:43:30', 'Now'] },
      pendingApproval: null,
      postMortem: '### 故障自愈复盘报告（T-103）\n- 突发流量使 QPS 达到 482 req/s，未发现代码异常。\n- Worker-02 在副本上限内将 Deployment 从 1 扩至 3。\n- 三个 Pod 就绪后平均 CPU 回落至 29%，健康复查通过。\n\n本记录为原型样例数据。',
      steps: [
        { id: '103-1', role: 'Router', roleType: 'router', timestamp: '18:41:14.010', latencyMs: 280, tokens: 340, thinking: 'Fast Path 聚合连续 CPU 告警后创建独立 Thread，并派发 Worker-02。', toolCall: { name: 'dispatch_worker_thread', args: { thread_id: 'T-103', worker_id: 'Worker-02' }, output: { status: 'dispatched' } } },
        { id: '103-2', role: 'Worker-02', roleType: 'worker', timestamp: '18:41:15.100', latencyMs: 980, tokens: 610, thinking: 'QPS 升至 482 req/s，异常率低且内存稳定，判定为计算资源不足。', inlineSpill: { refId: 'spill-4c8e', inlineTokens: 418, totalLines: 1890, ratio: '89%' }, toolCall: { name: 'query_promql', args: { query: 'rate(http_requests_total{app="order-api"}[2m])' }, output: { qps: '482.6 req/s', cpu_pct: '96.2%', memory_stable: true } } },
        { id: '103-3', role: 'Worker-02', roleType: 'worker', timestamp: '18:41:16.400', latencyMs: 790, tokens: 470, thinking: '扩容到 3 个副本符合低危自动执行策略及副本上限。', toolCall: { name: 'k8s_scale_deployment', args: { namespace: 'demo-app', deployment: 'order-api', replicas: 3 }, output: { previous_replicas: 1, current_replicas: 3, guardrail: 'LOW_RISK_AUTO_ALLOWED' } } },
        { id: '103-4', role: 'Post-check', roleType: 'verify', timestamp: '18:41:38.600', latencyMs: 800, tokens: 0, thinking: '复查 Ready 副本与 CPU 指标。', toolCall: { name: 'verify_cluster_health', args: { expected_ready: 3 }, output: { ready_replicas: '3/3', avg_cpu: '29.1%', healthy: true } } },
      ],
    },
    {
      id: 'T-102', target: 'redis-store', namespace: 'demo-app', alertName: 'ConnRefused', severity: 'critical',
      status: 'resolved', workerId: 'Worker-03', routingMode: 'Slow Path → Cascading RCA', createdAt: '17:12:03', durationMs: 3690, totalTokens: 1760,
      metricsProfile: { memorySeries: [140, 141, 138, 136, 139, 142, 144, 143], cpuSeries: [20, 22, 18, 15, 19, 25, 24, 22], errorSeries: [0, 0, 88, 95, 92, 18, 0, 0], limitMi: 512, labels: ['17:10', '17:11', '17:12', '17:12:20', '17:12:40', '17:13', '17:13:30', '17:14'] },
      pendingApproval: null,
      postMortem: '### 故障自愈复盘报告（T-102）\n- order-api 返回 95% HTTP 500，但 Pod 本身健康。\n- Spill 日志确认下游 redis-store ConnectionRefused。\n- 恢复 redis-store 后，上游错误率归零。\n\n本记录为原型样例数据。',
      steps: [
        { id: '102-1', role: 'Router', roleType: 'router', timestamp: '17:12:03.220', latencyMs: 310, tokens: 390, thinking: '收到上层服务 5xx 告警，派发 Worker 进行跨服务根因排查。', toolCall: { name: 'dispatch_worker_thread', args: { thread_id: 'T-102', initial_alert: 'order-api 5xx' }, output: { status: 'dispatched' } } },
        { id: '102-2', role: 'Worker-03', roleType: 'worker', timestamp: '17:12:04.880', latencyMs: 1320, tokens: 790, thinking: 'order-api Pod 状态健康，日志显示 redis-store:6379 连接拒绝。需要追查依赖端点。', inlineSpill: { refId: 'spill-7b21', inlineTokens: 490, totalLines: 3110, ratio: '93%' }, toolCall: { name: 'k8s_get_pod_diagnostics', args: { pod_name: 'order-api-5c2a1d-m4q8r', check_topology: true }, output: { order_api_status: '1/1 Running', redis_endpoints: 0, error: 'ConnectionRefused' } } },
        { id: '102-3', role: 'Worker-03', roleType: 'worker', timestamp: '17:12:24.100', latencyMs: 1210, tokens: 580, thinking: '根因位于 redis-store，重启上游 order-api 无法修复依赖故障。', toolCall: { name: 'k8s_scale_deployment', args: { deployment: 'redis-store', replicas: 1 }, output: { previous_replicas: 0, current_replicas: 1 } } },
        { id: '102-4', role: 'Post-check', roleType: 'verify', timestamp: '17:12:47.400', latencyMs: 850, tokens: 0, thinking: '复查 Redis Endpoints 与 order-api 错误率。', toolCall: { name: 'verify_cluster_health', args: { targets: ['redis-store', 'order-api'] }, output: { redis_endpoints: 1, order_api_5xx_rate: '0.00%', healthy: true } } },
      ],
    },
  ],
  pods: [
    { name: 'order-api-7f8b9c-x9k2p', deployment: 'order-api', namespace: 'demo-app', ready: '0/1', status: 'OOMKilled', restarts: 4, age: '18m', cpu: '42m', memory: '512Mi / 512Mi', image: 'order-api:v2.1-leak', node: 'k3s-worker-01' },
    { name: 'order-api-5c2a1d-m4q8r', deployment: 'order-api', namespace: 'demo-app', ready: '1/1', status: 'Running', restarts: 0, age: '3h', cpu: '38m', memory: '148Mi / 512Mi', image: 'order-api:v1.0-stable', node: 'k3s-worker-01' },
    { name: 'redis-store-9a1f4c-k8w2n', deployment: 'redis-store', namespace: 'demo-app', ready: '1/1', status: 'Running', restarts: 1, age: '2d', cpu: '15m', memory: '64Mi / 256Mi', image: 'redis:7.2-alpine', node: 'k3s-worker-01' },
    { name: 'nginx-gateway-4d8e2a-p2l9v', deployment: 'nginx-gateway', namespace: 'demo-app', ready: '1/1', status: 'Running', restarts: 0, age: '5d', cpu: '12m', memory: '32Mi / 128Mi', image: 'nginx:1.25-alpine', node: 'k3s-worker-01' },
  ],
  events: [
    { id: 'ev-1', time: '19:20:16', type: 'Warning', reason: 'BackOff', object: 'pod/order-api-7f8b9c-x9k2p', message: 'Back-off restarting failed container order-api' },
    { id: 'ev-2', time: '19:20:14', type: 'Normal', reason: 'Pulled', object: 'pod/order-api-7f8b9c-x9k2p', message: 'Container image already present on node' },
    { id: 'ev-3', time: '19:20:06', type: 'Warning', reason: 'OOMKilled', object: 'pod/order-api-7f8b9c-x9k2p', message: 'Memory limit 512Mi exceeded · exit code 137' },
    { id: 'ev-4', time: '18:42:05', type: 'Normal', reason: 'ScalingReplicaSet', object: 'deployment/order-api', message: 'Scaled up from 1 to 3 replicas via Worker-02' },
    { id: 'ev-5', time: '17:12:48', type: 'Normal', reason: 'Started', object: 'pod/redis-store-9a1f4c-k8w2n', message: 'Started redis after dependency recovery' },
  ],
  suppressedAlerts: [
    { id: 'sup-1', time: '19:20:17', alert: 'KubePodCrashLooping ×8', target: 'order-api-7f8b9c-x9k2p', rule: '指纹去重', reason: '同一容器和退出原因在 30 秒内重复推送 8 次。' },
    { id: 'sup-2', time: '19:20:12', alert: 'Watchdog ×10', target: 'monitoring/prometheus', rule: '心跳过滤', reason: '10 次监控心跳由确定性规则直接丢弃。' },
    { id: 'sup-3', time: '19:19:55', alert: 'HighContainerCPU ×9', target: 'demo-app/nginx-gateway', rule: '抖动窗口', reason: '9 次瞬时 CPU 尖峰均在 6 秒内自行恢复。' },
    { id: 'sup-4', time: '19:18:30', alert: 'KubeNodeMemoryPressure ×6', target: 'kube-system/coredns', rule: '命名空间白名单', reason: '6 条系统命名空间告警超出托管范围。' },
    { id: 'sup-5', time: '19:15:02', alert: 'DuplicateWebhookAlert ×5', target: 'demo-app/order-api', rule: '指纹去重', reason: '5 条 Webhook 在 30 秒 TTL 内重复投递。' },
  ],
  auditLogs: [
    { id: 'aud-104', time: '19:20:11', actor: 'Worker-01', thread: 'T-104', tool: 'k8s_rollout_deployment', target: 'demo-app/order-api', risk: 'HIGH_RISK', decision: 'INTERCEPTED_HITL', detail: 'Image rollback suspended for human review.' },
    { id: 'aud-103', time: '18:41:16', actor: 'Worker-02', thread: 'T-103', tool: 'k8s_scale_deployment', target: 'demo-app/order-api', risk: 'LOW_RISK', decision: 'AUTO_ALLOWED', detail: 'Replica count 1 → 3, within the configured ceiling.' },
    { id: 'aud-102', time: '17:12:24', actor: 'Worker-03', thread: 'T-102', tool: 'k8s_scale_deployment', target: 'demo-app/redis-store', risk: 'HIGH_RISK', decision: 'HUMAN_APPROVED', detail: 'Restored stateful dependency after review.' },
    { id: 'aud-101', time: '16:05:19', actor: 'Worker-01', thread: 'T-101', tool: 'k8s_delete_namespace', target: 'kube-system', risk: 'FORBIDDEN', decision: 'RBAC_DENIED', detail: 'Attempt outside the allowed namespace was blocked.' },
  ],
  watchdogLogs: [
    { id: 'wd-1', time: '19:20:20', worker: 'Worker-01', heartbeat: '2s', status: 'SUSPENDED_HITL', loops: '0/3', action: 'Execution state persisted while waiting for an approval.' },
    { id: 'wd-2', time: '19:20:00', worker: 'Worker-02', heartbeat: '1s', status: 'HEALTHY', loops: '0/3', action: 'Worker heartbeat normal.' },
  ],
};

export const spillLogs: Record<string, SpillLogPage> = {
  'spill-9a3f': {
    refId: 'spill-9a3f', podName: 'order-api-7f8b9c-x9k2p', namespace: 'demo-app', totalLines: 2421,
    compressedTokens: 542, compressionRatio: '91%',
    lines: [
      { number: 2398, timestamp: '19:19:41.102', level: 'INFO', text: 'GET /api/v1/orders/summary 200 OK (18ms)' },
      { number: 2399, timestamp: '19:19:44.519', level: 'INFO', text: 'Loading payload into in-memory ring buffer (items=12000)' },
      { number: 2400, timestamp: '19:19:48.004', level: 'WARN', text: 'Heap RSS reached 412.6 MiB (80.5% of 512Mi limit)' },
      { number: 2401, timestamp: '19:19:52.881', level: 'WARN', text: 'Unbounded cache grew to 184,320 keys (GC skipped)' },
      { number: 2402, timestamp: '19:19:58.210', level: 'WARN', text: 'Heap RSS reached 489.2 MiB (95.5% of 512Mi limit)' },
      { number: 2403, timestamp: '19:20:04.412', level: 'ERROR', text: 'Traceback (most recent call last):', highlight: true },
      { number: 2404, timestamp: '19:20:04.412', level: 'ERROR', text: '  File "/app/src/middleware/audit.py", line 87, in capture_response_payload', highlight: true },
      { number: 2405, timestamp: '19:20:04.412', level: 'ERROR', text: '    self._request_audit_buf[req_id] = bytearray(payload_bytes * 64)', highlight: true },
      { number: 2406, timestamp: '19:20:04.413', level: 'ERROR', text: 'MemoryError: Unable to allocate 64.0 MiB', highlight: true },
      { number: 2408, timestamp: '19:20:06.108', level: 'FATAL', text: 'Container order-api terminated with Exit Code 137 (OOMKilled)', highlight: true },
    ],
  },
  'spill-4c8e': {
    refId: 'spill-4c8e', podName: 'order-api-5c2a1d-m4q8r', namespace: 'demo-app', totalLines: 1890,
    compressedTokens: 418, compressionRatio: '89%',
    lines: [
      { number: 1879, timestamp: '18:41:10.011', level: 'INFO', text: 'QPS surged from 14/s to 482/s on POST /api/v1/checkout' },
      { number: 1880, timestamp: '18:41:12.440', level: 'WARN', text: 'Worker event loop lag detected: 410ms' },
      { number: 1881, timestamp: '18:41:15.109', level: 'WARN', text: 'Queue depth=128, P99 latency=1420ms, no application exceptions', highlight: true },
      { number: 1882, timestamp: '18:41:18.922', level: 'INFO', text: 'Health check passed, memory stable at 146.2 MiB', highlight: true },
    ],
  },
  'spill-7b21': {
    refId: 'spill-7b21', podName: 'order-api-5c2a1d-m4q8r', namespace: 'demo-app', totalLines: 3110,
    compressedTokens: 490, compressionRatio: '93%',
    lines: [
      { number: 3098, timestamp: '17:12:01.301', level: 'ERROR', text: 'Exception in ASGI application on GET /api/v1/orders/8921', highlight: true },
      { number: 3099, timestamp: '17:12:01.302', level: 'ERROR', text: '  File "/app/src/deps/cache.py", line 42, in get_session_state', highlight: true },
      { number: 3100, timestamp: '17:12:01.302', level: 'ERROR', text: 'redis.exceptions.ConnectionError: redis-store:6379 Connection refused', highlight: true },
      { number: 3101, timestamp: '17:12:02.114', level: 'ERROR', text: 'Returning HTTP 500 (upstream cache unreachable)', highlight: true },
      { number: 3102, timestamp: '17:12:02.890', level: 'WARN', text: 'Redis connection pool exhausted (active=0, failed=32)' },
    ],
  },
};
