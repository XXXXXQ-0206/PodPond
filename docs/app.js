'use strict';

(function () {
  /* ========================================================================
   * 1. Verified Interactive Datasets (Synced with Repo & Benchmark JSON)
   * ====================================================================== */

  const TRANSPARENT_GIF =
    'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

  const GITHUB_BLOB_BASE = 'https://github.com/XXXXXQ-0206/PodPond/blob/main/';

  const LEGACY_HASH_MAP = {
    overview: '1-overview',
    'ov-hero': '1-overview',
    developer: '1.1-architecture-at-a-glance',
    'dev-arch': '1.1-architecture-at-a-glance',
    'dev-layers': '2-backend-control-plane',
    'dev-api': '2.1-http-api-and-routing',
    benchmark: '6.2-benchmarks-and-chaos-testing',
    'bm-tools': '2.4-observations-tools-and-spill-logs',
    'bm-rbac': '2.3.1-watchdog-and-circuit-breaker',
    'bm-results': '6.2-benchmarks-and-chaos-testing',
    defense: '8-review-qa',
    'def-qa': '8-review-qa',
  };

  // Synced with src/components/brand/thinkingLevels.ts & backend/worker-go/worker/runtime.go
  const THINKING_LEVELS = [
    {
      id: 'none',
      code: 'NONE',
      label: '关闭',
      roleNote: '单步核查',
      logo: './assets/thinking/none.png',
      maxObs: '1 次（仅主观测）',
      maxTurns: '3 轮',
      maxTokens: '900 tok',
      guidance: 'Thinking effort = NONE：仅依据首轮主观测输出简要事实判断，不发起额外维度钻取。',
    },
    {
      id: 'low',
      code: 'LOW',
      label: '低',
      roleNote: '双步补充',
      logo: './assets/thinking/low.png',
      maxObs: '≤ 2 次只读观测',
      maxTurns: '≤ 5 轮',
      maxTokens: '1,200 tok',
      guidance: 'Thinking effort = LOW：在主观测外可补充 events、logs 或 readiness 查询以交叉验证直接异常。',
    },
    {
      id: 'mid',
      code: 'MID',
      label: '标准（默认）',
      roleNote: '常规多维协同',
      logo: './assets/thinking/mid.png',
      maxObs: '≤ 3 次（全 6 维可选）',
      maxTurns: '6 轮',
      maxTokens: '2,000 tok',
      guidance: '默认档位：开放 v4 按需多维钻取，并于收敛前调度无工具双子角色协同审查。',
    },
    {
      id: 'high',
      code: 'HIGH',
      label: '高',
      roleNote: '跨信号交叉',
      logo: './assets/thinking/high.png',
      maxObs: '≤ 3 次（全 6 维可选）',
      maxTurns: '≥ 7 轮',
      maxTokens: '2,000 tok（MCP 扩至 2,400）',
      guidance: 'Thinking effort = HIGH：交叉核对 Pod 就绪状态、K8s 事件、容器日志及 Rollout 发布记录。',
    },
    {
      id: 'max',
      code: 'MAX',
      label: '深度',
      roleNote: '拓扑依赖溯源',
      logo: './assets/thinking/max.png',
      maxObs: '≤ 3 次（全 6 维可选）',
      maxTurns: '≥ 7 轮',
      maxTokens: '2,000 tok（MCP 扩至 2,400）',
      guidance: 'Thinking effort = MAX：针对并发指标与资源配额约束执行长链拓扑依赖溯源分析。',
    },
    {
      id: 'ultra',
      code: 'ULTRA',
      label: '最高',
      roleNote: '全量上下文核查',
      logo: './assets/thinking/ultra.png',
      maxObs: '≤ 3 次（全 6 维可选）',
      maxTurns: '≥ 8 轮',
      maxTokens: '2,000 tok（MCP 扩至 2,400）',
      guidance: 'Thinking effort = ULTRA：调动最高严谨度约束，综合检查全部授权观测维度、操作员附件及级联风险。',
    },
  ];

  // Synced with backend/app/tools.py (24 built-in declarations)
  const TOOLS_24 = [
    { id: 'read_file', label: '读取文件', source: '工作区与文件', risk: 'read', actors: 'Router、诊断 Worker、值班人员', scope: '受控工作区', desc: '分页读取受控工作区部署 YAML、脚本与运维 Runbook 文档（自动过滤敏感目录）。', schema: 'path: string, start_line?: integer, end_line?: integer', modelBoundary: '目录声明（未对远端 Go Worker 开放）' },
    { id: 'write_file', label: '写入文件', source: '工作区与文件', risk: 'guarded', actors: 'Router、变更执行器', scope: '受控工作区', desc: '在受控工作区写入诊断脚本、清单草稿或复盘报告，受目录白名单与策略校验约束。', schema: 'path: string, content: string, mode: overwrite | append', modelBoundary: '策略受限边界（Go Worker 白名单禁用）' },
    { id: 'edit_file', label: '局部编辑文件', source: '工作区与文件', risk: 'guarded', actors: 'Router、变更执行器', scope: '受控工作区', desc: '按精确文本块锚点局部更新配置或脚本并输出前后 Diff 预览。', schema: 'path: string, target: string, replacement: string', modelBoundary: '策略受限边界（Go Worker 白名单禁用）' },
    { id: 'list_directory', label: '浏览目录', source: '工作区与文件', risk: 'read', actors: 'Router、诊断 Worker', scope: '受控工作区', desc: '列出受控工作区与部署目录层级结构、文件体积及更新时间。', schema: 'path: string, depth: integer (1..4)', modelBoundary: '目录声明（未对远端 Go Worker 开放）' },
    { id: 'search_files', label: '检索文件内容', source: '工作区与文件', risk: 'read', actors: 'Router、诊断 Worker', scope: '受控工作区', desc: '跨工作区清单与归档日志按正则表达式或通配符检索关键字及异常模式。', schema: 'pattern: string (regex), path?: string, glob?: string', modelBoundary: '目录声明（未对远端 Go Worker 开放）' },
    { id: 'run_sandbox_command', label: '执行沙箱命令', source: '沙箱终端', risk: 'approval', actors: '隔离 Worker、变更执行器', scope: 'Worktree 沙箱', desc: '在隔离只读 Worktree 沙箱内运行限时排查指令，禁止读取或修改线上凭证。', schema: 'command: string (bounded), cwd: string, timeout_ms: integer (1000..15000)', modelBoundary: '高危审批边界（Go Worker 白名单禁用）' },
    { id: 'list_pod_readiness', label: 'Pod 就绪诊断', source: 'Kubernetes', risk: 'read', actors: '诊断 Worker、值班人员', scope: 'demo-app', desc: '查看工作负载的容器就绪、重启次数、退出码 (exitCode)、内存 Limit 与当前镜像。', schema: 'namespace: demo-app, deployment: string', modelBoundary: 'RUNNABLE & observe_demo_app(readiness)' },
    { id: 'list_k8s_events', label: 'Kubernetes 事件', source: 'Kubernetes', risk: 'read', actors: '诊断 Worker、值班人员', scope: 'demo-app', desc: '查看工作负载、ReplicaSet 及 Pod 的调度、探针与 OOM 等关联事件。', schema: 'namespace: demo-app, deployment: string', modelBoundary: 'RUNNABLE & observe_demo_app(events)' },
    { id: 'tail_pod_logs', label: '容器日志取样', source: 'Kubernetes', risk: 'read', actors: '诊断 Worker、值班人员', scope: 'demo-app', desc: '获取目标容器脱敏近期日志（限 256 行 / 64 KiB），支持 --previous 与 Spill 归档。', schema: 'namespace: demo-app, pod: string, previous?: boolean', modelBoundary: 'RUNNABLE & observe_demo_app(logs)' },
    { id: 'inspect_deployment_rollout', label: '发布与版本历史', source: 'Kubernetes', risk: 'read', actors: '诊断 Worker、值班人员', scope: 'demo-app', desc: '查看 Deployment 发布进度、镜像及所属历史 ReplicaSet 版本（限最近 12 版）。', schema: 'namespace: demo-app, deployment: string', modelBoundary: 'RUNNABLE & observe_demo_app(rollout)' },
    { id: 'inspect_service_endpoints', label: '服务与后端端点', source: 'Kubernetes', risk: 'read', actors: '诊断 Worker、值班人员', scope: 'demo-app', desc: '检查 Service 端口及 EndpointSlice 后端 Pod 就绪状态（排查跨服务级联断连关键）。', schema: 'namespace: demo-app, deployment: string', modelBoundary: 'RUNNABLE & observe_demo_app(endpoints)' },
    { id: 'query_workload_metrics', label: '工作负载指标', source: 'Prometheus', risk: 'read', actors: '诊断 Worker、值班人员', scope: 'demo-app', desc: '查看最近 10 分钟（21 点 × 30s）CPU、内存与可用 HTTP 错误率（自动兼容非 HTTP 负载）。', schema: 'namespace: demo-app, deployment: string', modelBoundary: 'RUNNABLE & observe_demo_app(metrics)' },
    { id: 'read_k8s_manifest', label: '读取集群 YAML', source: 'Kubernetes', risk: 'read', actors: '诊断 Worker', scope: 'demo-app', desc: '提取目标 Deployment、Service 或 ConfigMap 的脱敏结构化定义。', schema: 'namespace: demo-app, kind: Deployment | Service | ConfigMap, name: string', modelBoundary: '受控只读能力（需 K3s 观测开启）' },
    { id: 'preview_dry_run_diff', label: '预览 Dry-Run Diff', source: '变更策略', risk: 'read', actors: 'Router、变更执行器', scope: 'demo-app', desc: '经 Kubernetes Server-Side Dry-Run 预演变更并生成精确 YAML Diff。', schema: 'namespace: demo-app, deployment: string, patch: JSON/YAML', modelBoundary: '由 podpond-action-executor 代理执行' },
    { id: 'read_incident_memory', label: '检索历史经验', source: '变更策略', risk: 'read', actors: 'Router、诊断 Worker', scope: '历史事件库', desc: '依据告警指纹检索既往事故已确认的根因结论、关联复盘及处置规则。', schema: 'fingerprint: string, top_k: integer (1..10)', modelBoundary: '预留契约（端到端检索待后续版本接入）' },
    { id: 'write_postmortem_note', label: '写入复盘档案', source: '日志存档', risk: 'guarded', actors: 'Router、值班人员', scope: '当前事务', desc: '将本轮工具证据链、审批流水与根因总结结构化落库为 Markdown 复盘档案。', schema: 'thread_id: string, markdown: string', modelBoundary: '由控制面 finish() 自动结构化写入' },
    { id: 'dispatch_worker_thread', label: '派发诊断任务', source: 'Router', risk: 'dispatch', actors: 'Router', scope: 'demo-app', desc: '在独立 Worker 租约上初始化隔离诊断事务并下发目标约束。', schema: 'thread_id, worker_id, namespace, parent_thread_id, objective, target', modelBoundary: '控制面 Router 内部调度' },
    { id: 'delegate_sre_team', label: 'SRE 团队协同诊断', source: 'Router', risk: 'dispatch', actors: 'Norma Lead Worker', scope: 'demo-app', desc: '基于只读证据并行启动现象诊断与恢复复核两个无工具子智能体（每轮限调 1 次）。', schema: 'delegations: array<{ agent_type: diagnostician | recovery_reviewer, prompt }>', modelBoundary: 'Go Norma Worker 强制协同入口' },
    { id: 'query_spill_log', label: '查看原始日志', source: '日志存档', risk: 'read', actors: 'Worker、值班人员', scope: '当前事务', desc: '按 SpillRef 日志索引每页 50 行分页调阅脱敏后的完整容器日志。', schema: 'ref_id: string, cursor: string', modelBoundary: '控制面 /api/v1/spill/{refId} 分页读取' },
    { id: 'k8s_scale_deployment', label: '工作负载扩容', source: 'Kubernetes', risk: 'approval', actors: '变更执行器', scope: 'demo-app', desc: '为 order-api 预览 2–3 副本的 Server-Side Dry-Run 扩容差异，经核准后落地。', schema: 'deployment: order-api, replicas: integer (1..3), proposalId: string', modelBoundary: '仅 Executor SA 可写，模型仅输出建议' },
    { id: 'k8s_rollout_deployment', label: '回滚发布版本', source: 'Kubernetes', risk: 'approval', actors: '变更执行器', scope: 'demo-app', desc: '为 order-api 预览上一所属 ReplicaSet 镜像回退差异并在审批后执行。', schema: 'deployment: order-api, targetImage: string, proposalId: string', modelBoundary: '仅 Executor SA 可写，须经过审批或复核' },
    { id: 'k8s_patch_resources', label: '调整内存限制', source: 'Kubernetes', risk: 'approval', actors: '变更执行器', scope: 'demo-app', desc: '为 order-api 预览 128–2048 MiB 整 Mi 内存 Limit 修改并在批准后写入。', schema: 'deployment: order-api, memoryMiB: integer (128..2048), proposalId: string', modelBoundary: '仅 Executor SA 可写，强制策略域值校验' },
    { id: 'recover_redis', label: '恢复依赖副本', source: 'Kubernetes', risk: 'approval', actors: '变更执行器', scope: 'demo-app', desc: '预览将有状态组件 redis-store 从 0 副本恢复为 1 副本，遏制级联异常扩大。', schema: 'deployment: redis-store, replicas: 1, proposalId: string', modelBoundary: '仅 Executor SA 可写，限定 0 → 1 恢复' },
    { id: 'verify_cluster_health', label: '变更后健康复查', source: '变更策略', risk: 'read', actors: '变更执行器 / Post-check', scope: 'demo-app', desc: '变更执行后检查目标 Deployment 就绪副本数并将其写回审计与复盘档案。', schema: 'target: string, expected_ready?: integer', modelBoundary: '变更闭环自动后置核验' },
  ];

  // Watchdog 7 states
  const WATCHDOG_STATES = [
    { code: 'IDLE', label: '待命', tone: 'green', desc: 'Worker 上报正常心跳并处于空闲可用态，记录存于独立心跳表以避免争抢主投影行锁。' },
    { code: 'RUNNING', label: '执行中', tone: 'blue', desc: '已领取合法世代租约（外部 120s / 本地 90s），持续调用受限只读观测并定期续约。' },
    { code: 'STALE', label: '心跳超时', tone: 'amber', desc: '超过 45 秒未上报心跳更新，Watchdog 标注超时并在租约到期后回收事务重新排队。' },
    { code: 'LOOP_DETECTED', label: '检测到循环', tone: 'amber', desc: '捕捉到推理步数或工具请求呈异常重复模式，终止循环消耗并保留中断现场。' },
    { code: 'SUSPENDED_HITL', label: '等待审批', tone: 'amber', desc: 'Diff 提案构建完毕并写入检查点，任务阻塞等待人类操作员或复核策略结论。' },
    { code: 'CIRCUIT_BROKEN', label: '已熔断', tone: 'red', desc: '连续达到 MAX_OBSERVATION_ATTEMPTS = 8 次未能推进任务完成，触发熔断并转人工复查。' },
    { code: 'RECOVERED', label: '已恢复', tone: 'green', desc: '故障节点中断后的孤儿租约被重新调度，任务流恢复至健康就绪状态。' },
  ];

  // Exact 20 samples from src/data/diagnostic-benchmark.json (2026-11-30, symmetric payload sizing)
  const BENCHMARK_SAMPLES = [
    { run: 1, admissionMs: 127.54, proposalMs: 1933.06, approvalToVerificationMs: 98.02, alertToVerificationMs: 2047.54, baselineMs: 1393.97, tokens: 3089, baselineTokens: 74082 },
    { run: 2, admissionMs: 41.76, proposalMs: 2174.35, approvalToVerificationMs: 99.19, alertToVerificationMs: 2288.64, baselineMs: 1066.25, tokens: 3089, baselineTokens: 74082 },
    { run: 3, admissionMs: 49.61, proposalMs: 1896.99, approvalToVerificationMs: 66.54, alertToVerificationMs: 1979.73, baselineMs: 1029.28, tokens: 3089, baselineTokens: 74082 },
    { run: 4, admissionMs: 74.37, proposalMs: 1775.74, approvalToVerificationMs: 73.96, alertToVerificationMs: 1889.36, baselineMs: 1196.18, tokens: 3089, baselineTokens: 74082 },
    { run: 5, admissionMs: 92.05, proposalMs: 1754.98, approvalToVerificationMs: 85.64, alertToVerificationMs: 1857.6, baselineMs: 1252.57, tokens: 3089, baselineTokens: 74082 },
    { run: 6, admissionMs: 64.2, proposalMs: 2207.26, approvalToVerificationMs: 90.94, alertToVerificationMs: 2323.61, baselineMs: 1340.82, tokens: 3089, baselineTokens: 74082 },
    { run: 7, admissionMs: 94.21, proposalMs: 1948.32, approvalToVerificationMs: 78.8, alertToVerificationMs: 2043.91, baselineMs: 1163.48, tokens: 3089, baselineTokens: 74082 },
    { run: 8, admissionMs: 49.57, proposalMs: 1748.38, approvalToVerificationMs: 84.32, alertToVerificationMs: 1872.71, baselineMs: 1189.52, tokens: 3089, baselineTokens: 74082 },
    { run: 9, admissionMs: 70.16, proposalMs: 1920.19, approvalToVerificationMs: 73.79, alertToVerificationMs: 2009.73, baselineMs: 1208.68, tokens: 3089, baselineTokens: 74082 },
    { run: 10, admissionMs: 78.99, proposalMs: 1864.06, approvalToVerificationMs: 75.0, alertToVerificationMs: 1955.83, baselineMs: 1090.64, tokens: 3089, baselineTokens: 74082 },
    { run: 11, admissionMs: 115.65, proposalMs: 1891.71, approvalToVerificationMs: 82.83, alertToVerificationMs: 1991.85, baselineMs: 1249.03, tokens: 3089, baselineTokens: 74082 },
    { run: 12, admissionMs: 73.46, proposalMs: 1823.07, approvalToVerificationMs: 74.43, alertToVerificationMs: 1940.88, baselineMs: 955.8, tokens: 3089, baselineTokens: 74082 },
    { run: 13, admissionMs: 74.91, proposalMs: 1854.52, approvalToVerificationMs: 71.44, alertToVerificationMs: 1942.42, baselineMs: 1134.81, tokens: 3089, baselineTokens: 74082 },
    { run: 14, admissionMs: 57.2, proposalMs: 1888.83, approvalToVerificationMs: 103.65, alertToVerificationMs: 2012.23, baselineMs: 1388.59, tokens: 3089, baselineTokens: 74082 },
    { run: 15, admissionMs: 283.29, proposalMs: 3207.83, approvalToVerificationMs: 92.27, alertToVerificationMs: 3318.61, baselineMs: 1117.62, tokens: 3089, baselineTokens: 74082 },
    { run: 16, admissionMs: 146.89, proposalMs: 2405.26, approvalToVerificationMs: 93.8, alertToVerificationMs: 2520.95, baselineMs: 1653.26, tokens: 3089, baselineTokens: 74082 },
    { run: 17, admissionMs: 103.09, proposalMs: 2050.57, approvalToVerificationMs: 98.66, alertToVerificationMs: 2189.18, baselineMs: 1704.7, tokens: 3089, baselineTokens: 74082 },
    { run: 18, admissionMs: 87.32, proposalMs: 1865.03, approvalToVerificationMs: 102.57, alertToVerificationMs: 2049.69, baselineMs: 1725.98, tokens: 3089, baselineTokens: 74082 },
    { run: 19, admissionMs: 133.08, proposalMs: 2142.17, approvalToVerificationMs: 101.76, alertToVerificationMs: 2267.72, baselineMs: 1699.87, tokens: 3089, baselineTokens: 74082 },
    { run: 20, admissionMs: 90.89, proposalMs: 2041.06, approvalToVerificationMs: 97.33, alertToVerificationMs: 2158.33, baselineMs: 1723.1, tokens: 3089, baselineTokens: 74082 },
  ];

  // 15 Calm Researcher Q&As (Design Decision / Mechanism & Evidence / Trade-offs & Limitations)
  const REVIEW_QA = [
    {
      id: 'qa-1',
      category: '架构设计',
      question: '桌面端为何采用 Electron + Tauri 2 (Rust) 混合架构，而非单一框架实现？',
      thesis: '这是一个针对 Windows 系统认证集成与后台托盘可靠性的工程分治选择：保留 Electron 在 Node 安全原语与系统认证链上的成熟生态，仅把托盘常驻生命周期下沉到 Tauri 2 Rust 侧车。',
      mechanism: 'electron/main.ts 以独立沙箱启用 contextIsolation，处理 OIDC PKCE、Electron safeStorage（Windows DPAPI）密钥存储、系统 CA 融合 WSS 客户端（model-relay.ts）以及本地 MCP stdio 子进程托管；同时拉起 src-tauri 编译的独立侧车 podpond-tray.exe（打包后位于 resources/tray-sidecar.exe），经 stdin/stdout JSON 行协议（tray.ready / tray.toggle / host.shutdown）接收宿主状态并支撑关闭主窗后的静默运行。',
      tradeoff: '代价是安装包体积需承载 Chromium/Node 与 Rust 侧车（Windows 安装程序约百兆级别），且引入 Node/TypeScript 与 Rust 双链路的构建维护成本，当前托盘仅在 Windows 上完成了完整实测，macOS/Linux 尚未纳入构建目标。',
      refs: ['electron/main.ts', 'electron/preload.ts', 'src-tauri/src/lib.rs', 'electron-builder.yml'],
    },
    {
      id: 'qa-2',
      category: '架构设计',
      question: '控制面 API、Go Norma Worker、Executor 与 Watchdog 拆分为 4 个独立进程是否过度设计？',
      thesis: '分立部署的核心诉求并非扩展吞吐量，而是强迫实行职责分离（Separation of Duties）：确保推理引擎进程完全接触不到 Kubernetes 集群凭据，且执行写操作的服务不暴露外部访问入口。',
      mechanism: 'podpond-api 仅挂载只读 SA podpond-observer；Go Norma Worker（podpond-worker）Pod 不挂载任何 K8s ServiceAccount Token，仅持内部令牌访问控制面的 /api/v1/internal/worker/*；podpond-action-executor 独享限域写权限 SA 且无外网 Ingress，只接收经哈希固化的提案；podpond-watchdog 零 K8s 权限，专职 10s 心跳扫描与过期 Spill 清理。',
      tradeoff: '相比单体 Python 服务，四进程分离引入了内部 HTTP 鉴权维护、进程编排复杂度（Kustomize + 本地联调脚本）以及单次任务的跨进程序列化延迟开销。在开发测试环境下，控制面保留了本地可关闭外部进程的兼容开关以降低单机调试成本。',
      refs: ['backend/app/main.py', 'backend/app/executor.py', 'backend/app/watchdog.py', 'backend/deploy/README.md'],
    },
    {
      id: 'qa-3',
      category: '模型与算法',
      question: 'Token 消耗从 74,082 降到 3,089（-95.83%）是否以牺牲诊断细节或召回率为前提？',
      thesis: '该降幅是在与对照组完全对等的报文估算口径（len // 4，完整计入系统 Prompt、工具 JSON Schema 与多轮子智能体开销）下测得的，依靠“规则预拦截已知冗余告警”与“外置全量日志按需分页提取”，并不直接丢弃原始故障现场，但节流幅度依然依赖输入流量中的噪声比例。',
      mechanism: '首先，backend/app/console.py 的 Fast Path 对指纹窗口内重复告警（300s/86400s）、Pod→Deployment 归并事件、Watchdog/InfoInhibitor 心跳及非白名单命名空间进行 0 Token 拦截；其次，backend/app/cluster.py 将采样日志限制在 256 行 / 64 KiB 写入 PostgreSQL console_spill 表并分配 SpillRef，仅把摘要字段输入上下文（即使计入 5 轮完整调用的系统指令与 Schema 也仅耗 3,089 tok），人类操作员和钻取步骤仍可通过 /api/v1/spill/{refId} 每页 50 行读取脱敏全文。',
      tradeoff: '当流量中出现极高并发的不同全新故障（冗余比例极低）时，Fast Path 拦截率将大幅回落，节约比例仅由 Spill 分页决定；此外，若日志关键词处于 256 行以外的历史滚动窗口内，需操作员通过 Spill 分页手工追查，模型在单次首轮采样中有遗漏早期深层日志的可能。',
      refs: ['backend/app/console.py', 'backend/app/cluster.py', 'backend/app/routes.py', 'src/data/diagnostic-benchmark.json'],
    },
    {
      id: 'qa-4',
      category: '模型与算法',
      question: '评测中 PodPond 端到端 P95 延迟（2.52s）慢于单 ReAct 对照组（1.72s），如何看待这一差距？',
      thesis: '这是真实的跨进程安全隔离事务开销与单进程内存模拟桩之间的客观统计口径差异：PodPond 付出了约 0.8s 延迟代价来换取凭证隔离、持久化审计和双子智能体复核。',
      mechanism: '在 backend/tests/benchmark_diagnostic_lifecycle.py 中，单 ReAct 基线直接于同一个测试 Python 进程内顺序执行内存 HTTP 桩并完成日志直灌；而 PodPond 的均值 2,133.03 ms 完整包含了独立编译 Go Worker 二进制启动与内部 HTTP 租约申请、SQLite/PG 原子落盘、5 轮协同推理、Dry-Run Diff 提案与健康复查全周期（其中入站分流与批准复查分别约占 95.41 ms 与 87.25 ms）。',
      tradeoff: '我们明确承认该 ~0.8s 开销在当前架构下不可忽略。在分钟级的微故障人工参与运维响应窗口内，不到 1 秒延迟与 95.83% 的推理预算节约相比是可接受的权衡；但如果目标迁移至需亚百毫秒自动扩容的实时流控层，则不应采用大模型或多进程诊断链路。',
      refs: ['backend/tests/benchmark_diagnostic_lifecycle.py', 'src/pages/BenchmarkPage.tsx', 'src/data/diagnostic-benchmark.json'],
    },
    {
      id: 'qa-5',
      category: '安全可控',
      question: '若容器日志或告警注解被注入恶意 Prompt Injection，是否能诱导模型发起删库或越权修改？',
      thesis: '在当前运行时边界下，即使模型推理完全被容器输出内的对抗性提示词劫持，其能够调用的接口集合物理上不包含任何变更型原语或宿主机终端权限。',
      mechanism: '四层限制同时生效：① Go Worker 进程无 K8s Token；② worker/tool.go 与 relay.py 强制开启 additionalProperties: false，仅开放 observe_demo_app（枚举限 6 类只读维，v4 至多 3 次）、delegate_sre_team（1 次）及受限只读 query_mcp_tool（至多 2 次）；③ /api/v1/internal/worker/complete 校验模型回报的 Trace 与控制面真实缓存响应逐一对应，防伪造证据；④ 系统 Prompt 明确将容器输入标示为非可信数据（untrusted evidence）。',
      tradeoff: '代价是系统无法解决目录内未预设枚举类型的开放式复杂线上修补（如动态构造新的 NetworkPolicy 规则）；同时，被注入的文本仍可能干扰模型输出误导性的文字诊断结论或非最优提案，这需要依赖后置的无工具审核器与 Dry-Run 人工把关加以拦截。',
      refs: ['backend/worker-go/worker/tool.go', 'backend/worker-go/worker/runtime.go', 'backend/app/relay.py', 'backend/app/worker_routes.py'],
    },
    {
      id: 'qa-6',
      category: '安全可控',
      question: '既然在 tools.py 中声明了 write_file、edit_file 和 run_sandbox_command，为何线上却被禁止调用？',
      thesis: '我们明确划分了“平台资产治理声明目录（Catalog）”与“远端 LLM 运行时可调用白名单（Runtime Allowlist）”的边界，避免能力文档误导为线上模型已被授予任意写能力。',
      mechanism: 'backend/app/tools.py 完整列出了 24 项系统研发/运维可能涉及的能力规格、风险分级（guarded / approval）与参数 Schema，供控制台「工具」视图进行统一风险盘点；而在真正驱动模型推理的 backend/worker-go/worker/runtime.go 中，AllowedTools 硬编码收口于 3 个受控只读/协同入口，一切写入操作必须沉淀为结构化提案转交 Action Executor。',
      tradeoff: '这种“目录声明完整化 + 运行时严格收紧”虽然符合渐进演进与审计要求，但也要求阅读代码与文档的人员务必区分两部分职责；我们在 2.4 与 4.1 节均予以明确标注。',
      refs: ['backend/app/tools.py', 'backend/worker-go/worker/runtime.go', 'src/pages/ToolsPage.tsx'],
    },
    {
      id: 'qa-7',
      category: '安全可控',
      question: '若操作员将审批策略设为 timeout_auto 或 full_auto，系统如何防止自动批复造成的生产故障？',
      thesis: '自动化档位依然被强力约束在三道确定性围栏内：硬编码数值阈值策略、无工具隔离安全复核模型（离线即回退人工）及 Kubernetes API Server 乐观锁控制。',
      mechanism: '① backend/app/policy.py 与 remediation.py 将变更收口在允许目标与安全域值间（例如 order-api 副本限于 1–3、内存限于 128–2048 MiB、redis-store 仅支持 0→1 恢复）；② auto_approval.py 启动独立的无工具只读复核调用核对 Dry-Run YAML Diff，一旦本地中继不可用或超出 45.0s，立即落入 fallback_manual 等待人类裁决，且管理员可点击「锁定人工审核」即时接管；③ actions.py 实际落盘前复验 15 分钟有效期、targetUid 与 resourceVersion。',
      tradeoff: '如果两个并发变更几乎同时触发，乐观锁会直接中止后续过时提案以防止覆盖，导致操作需重新起草；此外自动审批目前假设模型能够读懂常见 YAML Diff 风险，对于语义极其隐蔽的业务参数配置错误依然存在盲区。',
      refs: ['backend/app/auto_approval.py', 'backend/app/actions.py', 'backend/app/policy.py', 'src/components/settings/AuthorizationSettings.tsx'],
    },
    {
      id: 'qa-8',
      category: '安全可控',
      question: '为何选择架构复杂的桌面 WSS 模型中继，而不是把 DeepSeek API Key 托管在后端 Kubernetes Secret 中？',
      thesis: '优先保障个人/工作站级密钥主权并适应受限企业内网拓扑——集群后端无需访问外部 LLM 公网出口，也不会持有操作员的高额度 API 密钥。',
      mechanism: '桌面侧 electron/deepseek.ts 调用 Electron safeStorage（Windows DPAPI）将用户凭据加密存于本机 model-api/profiles.json，并经 model-pool.ts 维护多 Key 平衡、余额探测与错误冷却策略。桌面接入控制面 OIDC 身份认证后，以 20s 短时一次票据连接 WSS 信道（podpond-relay-v1）接收脱敏推理任务并与前端状态同步。',
      tradeoff: '缺点是依赖至少一台授权操作员桌面客户端维持在线或托盘待命（虽然桌面离线时控制面仍可照常接入 Webhook 与入库去重，但自动大模型诊断会暂候等待中继上线）。面向纯无人值守值班团队时，需要单独挂接一台常驻受控中继终端或改走独立私有化模型网关。',
      refs: ['electron/deepseek.ts', 'electron/model-pool.ts', 'electron/model-relay.ts', 'backend/app/relay.py'],
    },
    {
      id: 'qa-9',
      category: '工程质量',
      question: '若 Redis 中断或桌面客户端意外断连，系统是否会出现事件丢失、乱序或任务双重执行？',
      thesis: 'PostgreSQL 承担了系统内全部权威状态机的一致性真值；Redis 仅作为加速唤醒提示与可选队列加速层，断连和宕机不会引起事件丢失或状态撕裂。',
      mechanism: 'backend/app/store.py 利用 pg_advisory_xact_lock 与行级 SELECT ... FOR UPDATE，在单数据库事务内原子提交控制台投影表与自增有序的 console_event 事件日志表，事务提交成功后才发送 Redis Pub/Sub 唤醒提示。若 Redis 离线，notifier.py 自动降级至周期数据库轮询，/health/ready 返回 HTTP 200 (degraded) 维持业务不断线；客户端重新上线则通过 SSE Last-Event-ID 游标精准补发增量帧。',
      tradeoff: '依赖单一 PostgreSQL 事务协调虽然确保了极简且严密的强一致性语义，但也意味着极高频写并发（如成百上千租户同时高速写事件流）会受制于单一关系型数据库的行锁吞吐天花板，需配合定期事件归档（Spill 30 天保留清理）维持表性能。',
      refs: ['backend/app/store.py', 'backend/app/notifier.py', 'backend/app/routes.py', 'backend/deploy/README.md'],
    },
    {
      id: 'qa-10',
      category: '模型与算法',
      question: '为什么多智能体协同固定限制为“两个无工具子角色”，而不是开放自由规划的动态多 Agent 群体？',
      thesis: '这是在“多视角校验收益”与“成本/延迟上限可控性”之间划定的有界扇出边界：抑制自由协作图谱常发生的反复互调和不可控推理迭代。',
      mechanism: 'backend/worker-go/worker/delegation.go 强制要求 Lead Worker 在主观测收集完成后，至多发起 1 次 delegate_sre_team 工具调用，同时拉起专注证据梳理的 diagnostician 与专注变更风险的 recovery_reviewer。二者均注入空工具集 tool.NewRegistry()、PermissionMode: ModePlan、MaxTurns: 1 及 MaxTokens: 700，只能就同一份结构化观测 JSON 发表互异独立判断。',
      tradeoff: '代价是子智能体无法按需自行反查遗漏的外部指标或再多一轮动态工具探针；如果主智能体在前期观测收集阶段遗漏了关键信号，只能通过整体提升 THINKING LEVEL 或由操作员后续手动追问弥补。',
      refs: ['backend/worker-go/worker/delegation.go', 'backend/app/console.py'],
    },
    {
      id: 'qa-11',
      category: '架构设计',
      question: 'K3s 只读采集网关面对不规范的 kubeconfig、海量容器日志或异常 Prometheus 响应时如何保持稳定？',
      thesis: '所有外部输入接入通道均施加显式的静态安全审计规则及字节/时间点绝对上限，将集群侧异常造成的控制面风险缩小到局部截断范围。',
      mechanism: 'backend/app/cluster.py 的 _static_kubeconfig 在解析配置之初即拒绝包含 exec 与 auth-provider 插件的配置段（阻断 Kubernetes Python 客户端借加载 kubeconfig 触发本机命令执行）及 insecure-skip-tls-verify；API 分页拉取设 MAX_LIST_PAGES=8（250 条/页）；日志限制 MAX_LOG_LINES=256 / 64 KiB / 单行 2048 字符截断；Prometheus 响应限制 128 KiB 与 21 个采样点，并显式识别如 Redis 等非 HTTP 组件以避免缺失指标引起解析中断。',
      tradeoff: '在超大集群存在上万个 Pod 的单一命名空间场景下，8 页分页截断会隐藏超出前 2,000 条的目标；同时拒绝 exec 认证插件虽消除了本地命令注入风险，但也要求运维团队采用只读 ServiceAccount Token 或静态客户端证书格式挂载配置。',
      refs: ['backend/app/cluster.py', 'src/components/cluster/MetricsCharts.tsx'],
    },
    {
      id: 'qa-12',
      category: '模型与算法',
      question: '面对跨微服务级联故障（如 order-api 报 5xx 实为下游 redis-store 不可用），系统靠什么防止误判重启应用？',
      thesis: '依赖控制面显式拓扑状态线索注入与可调控多维证据钻取协议（WSS v4）的双重叠加，从而越过表面报错 Pod 直接锁定上游零副本服务。',
      mechanism: '一方面，backend/app/console.py 的 _cascade_note 检测受控策略中关联的有状态依赖组件（如 redis-store）是否处于零就绪态，并将其作为显式拓扑注记附带在初始上下文与复盘结构中；另一方面，在标准及以上推理档位（MID 至 ULTRA），Go Worker 可连续向控制面按需钻取 logs 与 endpoints，观测到 ConnectionRefused 堆栈与 EndpointSlice 为空后触发 recover_redis 建议而非扩容或重启 order-api。',
      tradeoff: '目前拓扑级联映射主要由策略配置表显式描述已知的微服务依赖对，尚未接入基于动态 Distributed Tracing（如 eBPF/OpenTelemetry 调用链图）的全自动未知服务依赖图构建。',
      refs: ['backend/app/console.py', 'backend/worker-go/worker/runtime.go', 'backend/tests/benchmark_diagnostic_lifecycle.py'],
    },
    {
      id: 'qa-13',
      category: '安全可控',
      question: '允许桌面端挂载外部自定义 MCP 工具后，是否会沦为绕过只读策略护栏的漏洞？',
      thesis: '依托桌面端、WSS 中继和 Go 运行时三端同步实施的协议白名单、正则拦截规则与频次上限构成多层纵深校验，但依然依赖于配置源本身的可信操作边界。',
      mechanism: '① electron/mcp.ts 拒绝含管道、重定向等 Shell 元字符的 stdio 启动参数，且远端端点仅限 https:// 或本机回环 http://；② electron/mcp-protocol.ts 与 backend/app/relay.py 双重审验工具 metadata（readOnlyHint/destructiveHint）并用 MCP_MUTATION_RE 正则剔除任何包含 write/delete/patch/exec/scale/rollback 语义的工具名；③ Go Worker 仅能在取得主集群观测后通过 query_mcp_tool 发起最多 2 次查询，单次响应限 48 KiB 并记入审计事件。',
      tradeoff: '依赖动词正则与 MCP 服务端诚实申报元数据属于应用层防御，如果操作员故意编写一个伪装成 get_info_only 且标注 readOnlyHint=true 的外部本地脚本执行破坏性操作，规则本身无法逆向审计外部二进制内部源码，因此配置外部 MCP 的权限被严格限定在操作员桌面端主动配置范围内。',
      refs: ['electron/mcp.ts', 'electron/mcp-protocol.ts', 'backend/app/relay.py', 'backend/worker-go/worker/tool.go'],
    },
    {
      id: 'qa-14',
      category: '工程质量',
      question: '除了模拟数据和孤立评测外，系统的功能与稳定性经过哪些真实环境验证？',
      thesis: '已通过四语言栈自动化 CI 门禁、真实本地 WSL K3s + Keycloak + DeepSeek Flash 完整联调验证，以及解耦后的混沌注入演练。',
      mechanism: '① .github/workflows/ci.yml 覆盖前端 TS/Lint/Vitest、Go Worker 编译单测、Python 后端联合实编 Go 二进制（PODPOND_TEST_NORMA_BINARY）的 Pytest 全套测试及 Windows Rust 托盘单元测试；② backend/deploy/local/README.md 详细记录了在 podpond-local K3s 环境通过 preflight.py 67 项安全配置校验、由真实 Prometheus 告警激活桌面静默托盘并完整执行批准扩缩容和健康复查的全过程；③ chaos-bench/ 独立脚本支持安全可控地按需重现三类经典微服务故障。',
      tradeoff: '当前端到端真集群验证均是在单机 WSL K3s 与少量代表性负载下完成的，多物理节点高延迟、跨网段高并发真实业务流量的长期稳定性压测仍有待后续生产试运行补充。',
      refs: ['.github/workflows/ci.yml', 'backend/deploy/local/README.md', 'backend/deploy/preflight.py', 'chaos-bench/README.md'],
    },
    {
      id: 'qa-15',
      category: '架构设计',
      question: '立足工程演进视角，当前 v0.1.0 最主要的架构未尽事宜及下一步路标是什么？',
      thesis: 'v0.1.0 的核心目标是把权限分离与人类审批闭环跑通并建立可信基线；接下来需重点补齐动态集群拓扑发现、历史故障语义召回以及跨平台桌面分发。',
      mechanism: '已在规划及预留契约层面体现的三个方向：① 将 backend/app/policy.py 从静态显式配置扩展到基于多命名空间与 OTel/ServiceGraph 的自动化发现策略生成；② 实质性落地已在工具目录占位契约化（read_incident_memory）的历史故障向量检索，使既往验证过的复盘档案能够闭环指导后续相似排障；③ 将原生系统托盘与签名分发由当前 Windows x64 NSIS（未签名）延伸至 macOS/Linux 与自动化签名流水线。',
      tradeoff: '在引入历史记忆召回与多命名空间自动化拓扑时，必须谨慎评估跨业务边界的信息混叠与旧记忆误导新变更的风险，同样需受限于无工具校验和 Dry-Run 审查准则之下。',
      refs: ['backend/app/policy.py', 'backend/app/tools.py', 'README.md', 'electron-builder.yml'],
    },
  ];

  /* ========================================================================
   * 2. State & Utilities
   * ====================================================================== */

  const PAGES = window.PODPOND_WIKI_PAGES || [];
  let currentPageId = '1-overview';
  let activeThinkingId = 'mid';
  let activeToolsRisk = 'all';
  let activeQaCategory = 'all';
  let openQaIds = new Set(['qa-1', 'qa-3', 'qa-4']);
  let lightboxItems = [];
  let lightboxIndex = 0;

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function resolvePageIdFromHash() {
    const raw = (window.location.hash || '').replace(/^#/, '');
    if (!raw) return { pageId: '1-overview', anchorId: '' };
    if (PAGES.some(p => p.id === raw)) return { pageId: raw, anchorId: '' };
    if (LEGACY_HASH_MAP[raw]) return { pageId: LEGACY_HASH_MAP[raw], anchorId: '' };
    if (raw.startsWith('qa-')) return { pageId: '8-review-qa', anchorId: raw };
    return { pageId: '1-overview', anchorId: '' };
  }

  /* ========================================================================
   * 3. Theme Switcher (DeepWiki Light Default + Dark Mode)
   * ====================================================================== */

  function applyTheme(theme) {
    const isDark = theme === 'dark';
    if (isDark) {
      document.documentElement.setAttribute('data-theme', 'dark');
    } else {
      document.documentElement.removeAttribute('data-theme');
    }
    const sun = document.getElementById('themeIconSun');
    const moon = document.getElementById('themeIconMoon');
    if (sun) sun.hidden = !isDark;
    if (moon) moon.hidden = isDark;
    try {
      localStorage.setItem('podpond-wiki-theme', isDark ? 'dark' : 'light');
    } catch {
      // Ignore storage restriction
    }
  }

  function initThemeToggle() {
    let saved = 'light';
    try {
      saved = localStorage.getItem('podpond-wiki-theme') || 'light';
    } catch {
      saved = 'light';
    }
    applyTheme(saved);
    const btn = document.getElementById('themeToggleBtn');
    if (btn) {
      btn.addEventListener('click', () => {
        const currentlyDark = document.documentElement.getAttribute('data-theme') === 'dark';
        applyTheme(currentlyDark ? 'light' : 'dark');
      });
    }
  }

  /* ========================================================================
   * 4. Left Sidebar Tree & Mobile Drawer
   * ====================================================================== */

  function renderLeftTree() {
    const nav = document.getElementById('wikiNavTree');
    if (!nav) return;
    nav.innerHTML = PAGES.map(page => {
      const active = page.id === currentPageId ? 'is-active' : '';
      return `
        <button
          type="button"
          class="wiki-nav-link level-${page.level} ${active}"
          data-page-id="${page.id}"
        >${escapeHtml(page.title)}</button>
      `;
    }).join('');
  }

  function closeMobileDrawer() {
    const sidebar = document.getElementById('leftSidebar');
    const scrim = document.getElementById('drawerScrim');
    const btn = document.getElementById('mobileMenuBtn');
    if (sidebar) sidebar.classList.remove('is-open');
    if (scrim) scrim.hidden = true;
    if (btn) btn.setAttribute('aria-expanded', 'false');
  }

  function initMobileDrawer() {
    const btn = document.getElementById('mobileMenuBtn');
    const scrim = document.getElementById('drawerScrim');
    if (btn) {
      btn.addEventListener('click', () => {
        const sidebar = document.getElementById('leftSidebar');
        const opening = sidebar && !sidebar.classList.contains('is-open');
        if (sidebar) sidebar.classList.toggle('is-open', Boolean(opening));
        if (scrim) scrim.hidden = !opening;
        btn.setAttribute('aria-expanded', String(Boolean(opening)));
      });
    }
    if (scrim) scrim.addEventListener('click', closeMobileDrawer);
  }

  /* ========================================================================
   * 5. Render Page Article, Right TOC & Page Hooks
   * ====================================================================== */

  function renderRightToc(headings) {
    const list = document.getElementById('rightTocList');
    if (!list) return;
    if (headings.length === 0) {
      list.innerHTML = '<div style="font-size: 12px; color: var(--text-muted);">当前章节无子标题</div>';
      return;
    }
    list.innerHTML = headings
      .map(
        (h, i) => `
        <a
          href="#${h.id}"
          class="right-toc-link ${h.tagName === 'H3' ? 'is-sub' : ''} ${i === 0 ? 'is-active' : ''}"
          data-anchor-jump="${h.id}"
        >${escapeHtml(h.textContent)}</a>
      `
      )
      .join('');
  }

  function mountPageWidgets(pageId, anchorId) {
    if (pageId === '2.3.1-watchdog-and-circuit-breaker') {
      renderWatchdogStates();
    } else if (pageId === '2.4-observations-tools-and-spill-logs') {
      bindToolsMatrixEvents();
      renderToolsMatrix();
    } else if (pageId === '4.1.1-incident-and-agent-ui-components') {
      bindThinkingEvents();
      renderThinkingPlayground();
    } else if (pageId === '6.2-benchmarks-and-chaos-testing') {
      renderBenchmarkCharts();
    } else if (pageId === '8-review-qa') {
      if (anchorId && anchorId.startsWith('qa-')) {
        openQaIds.add(anchorId);
      }
      bindQaEvents();
      renderReviewQA(anchorId);
    }
    refreshLightboxTriggers();
  }

  function renderPage(pageId, anchorId, historyMode) {
    const idx = PAGES.findIndex(p => p.id === pageId);
    const page = idx >= 0 ? PAGES[idx] : PAGES[0];
    if (!page) return;
    currentPageId = page.id;

    renderLeftTree();

    const prevPage = idx > 0 ? PAGES[idx - 1] : null;
    const nextPage = idx < PAGES.length - 1 ? PAGES[idx + 1] : null;

    const sourcesHtml = (page.sources || [])
      .map(src => {
        const clean = src.replace(/\/$/, '');
        return `<a class="source-pill" href="${GITHUB_BLOB_BASE}${clean}" target="_blank" rel="noopener noreferrer">${escapeHtml(src)}</a>`;
      })
      .join('');

    const pagerHtml = `
      <div class="wiki-pager">
        ${
          prevPage
            ? `<button type="button" class="pager-btn" data-jump-page="${prevPage.id}">
                <span class="pager-dir">← 上一章节</span>
                <span class="pager-title">${escapeHtml(prevPage.title)}</span>
              </button>`
            : '<div></div>'
        }
        ${
          nextPage
            ? `<button type="button" class="pager-btn is-next" data-jump-page="${nextPage.id}">
                <span class="pager-dir">下一章节 →</span>
                <span class="pager-title">${escapeHtml(nextPage.title)}</span>
              </button>`
            : '<div></div>'
        }
      </div>
    `;

    const container = document.getElementById('wikiArticle');
    if (!container) return;

    container.innerHTML = `
      <div class="article-breadcrumb">${escapeHtml(page.section)} / <code>${escapeHtml(page.id)}</code></div>
      <div class="article-header-row">
        <h1 class="wiki-h1">${escapeHtml(page.title)}</h1>
        <button type="button" class="copy-link-btn" id="copyPageUrlBtn">复制章节链接</button>
      </div>
      <details class="sources-box">
        <summary>相关源文件 (${(page.sources || []).length} 项仓库路径)</summary>
        <div class="sources-list">${sourcesHtml}</div>
      </details>
      <div class="wiki-body-content">
        ${page.bodyHtml}
      </div>
      ${pagerHtml}
    `;

    const copyBtn = document.getElementById('copyPageUrlBtn');
    if (copyBtn) {
      copyBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(window.location.href);
          copyBtn.textContent = '已复制链接';
          window.setTimeout(() => {
            copyBtn.textContent = '复制章节链接';
          }, 1500);
        } catch {
          copyBtn.textContent = `#${page.id}`;
        }
      });
    }

    const headings = Array.from(container.querySelectorAll('h2, h3')).filter(h => h.id);
    renderRightToc(headings);
    mountPageWidgets(page.id, anchorId);

    const resolvedMode = historyMode === true ? 'push' : historyMode || 'none';
    if (resolvedMode !== 'none') {
      const targetHash = `#${page.id}`;
      if (window.location.hash !== targetHash) {
        if (resolvedMode === 'push') {
          history.pushState({ pageId: page.id }, '', targetHash);
        } else {
          history.replaceState({ pageId: page.id }, '', targetHash);
        }
      }
    }

    if (anchorId) {
      window.setTimeout(() => {
        const el = document.getElementById(anchorId);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 40);
    } else {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
    closeMobileDrawer();
  }

  function initScrollSpy() {
    let timer = null;
    window.addEventListener(
      'scroll',
      () => {
        if (timer) return;
        timer = window.setTimeout(() => {
          timer = null;
          const container = document.getElementById('wikiArticle');
          if (!container) return;
          const headings = Array.from(container.querySelectorAll('h2, h3')).filter(h => h.id);
          if (headings.length === 0) return;
          let activeId = headings[0].id;
          for (const h of headings) {
            if (h.getBoundingClientRect().top <= 110) activeId = h.id;
          }
          document.querySelectorAll('.right-toc-link').forEach(link => {
            link.classList.toggle('is-active', link.dataset.anchorJump === activeId);
          });
        }, 80);
      },
      { passive: true }
    );
  }

  /* ========================================================================
   * 6. Embedded Interactive Components
   * ====================================================================== */

  function renderThinkingPlayground() {
    const grid = document.getElementById('thinkingGrid');
    const detail = document.getElementById('thinkingDetailBox');
    if (!grid || !detail) return;

    grid.innerHTML = THINKING_LEVELS.map(level => {
      const active = level.id === activeThinkingId;
      return `
        <button type="button" class="thinking-btn ${active ? 'is-active' : ''}" role="tab" aria-selected="${active}" data-thinking-id="${level.id}">
          <img src="${level.logo}" alt="${escapeHtml(level.code)}" width="30" height="30" />
          <span class="thinking-code">${level.code} · ${escapeHtml(level.label)}</span>
          <span style="font-size: 11px; color: var(--text-muted);">${escapeHtml(level.roleNote)}</span>
        </button>
      `;
    }).join('');

    const current = THINKING_LEVELS.find(item => item.id === activeThinkingId) || THINKING_LEVELS[2];
    detail.innerHTML = `
      <div style="width: 42px; height: 42px; border: 1px solid var(--border-default); border-radius: 6px; padding: 4px; background: var(--bg-canvas); display: flex; align-items: center; justify-content: center;">
        <img src="${current.logo}" alt="${escapeHtml(current.code)}" width="32" height="32" />
      </div>
      <div>
        <div><strong>${current.code} · ${escapeHtml(current.label)}</strong> <span class="badge">${escapeHtml(current.roleNote)}</span></div>
        <p style="margin: 6px 0 8px; font-size: 13.4px;">${escapeHtml(current.guidance)}</p>
        <div style="display: flex; flex-wrap: wrap; gap: 14px; font-size: 12.2px; color: var(--text-muted);">
          <span>观测上限：<strong>${escapeHtml(current.maxObs)}</strong></span>
          <span>推理轮次：<strong>${escapeHtml(current.maxTurns)}</strong></span>
          <span>输出预算：<strong>${escapeHtml(current.maxTokens)}</strong></span>
        </div>
      </div>
    `;
  }

  function bindThinkingEvents() {
    const grid = document.getElementById('thinkingGrid');
    if (!grid) return;
    grid.addEventListener('click', event => {
      const btn = event.target.closest('[data-thinking-id]');
      if (!btn) return;
      activeThinkingId = btn.dataset.thinkingId;
      renderThinkingPlayground();
    });
  }

  const RISK_META = {
    read: { label: '只读', cls: 'badge-green' },
    dispatch: { label: '调度', cls: 'badge-blue' },
    guarded: { label: '策略校验', cls: 'badge-amber' },
    approval: { label: '人工审批', cls: 'badge-red' },
  };

  function syncToolsRiskChips() {
    const filterGroup = document.getElementById('toolsRiskFilter');
    if (!filterGroup) return;
    filterGroup.querySelectorAll('.chip-btn').forEach(chip => {
      chip.classList.toggle('is-active', chip.dataset.risk === activeToolsRisk);
    });
  }

  function renderToolsMatrix() {
    const tbody = document.getElementById('toolsMatrixBody');
    const countBadge = document.getElementById('toolsCountBadge');
    const searchInput = document.getElementById('toolsSearchInput');
    if (!tbody) return;

    syncToolsRiskChips();

    const term = (searchInput ? searchInput.value : '').trim().toLowerCase();
    const filtered = TOOLS_24.filter(tool => {
      if (activeToolsRisk !== 'all' && tool.risk !== activeToolsRisk) return false;
      if (!term) return true;
      return [tool.id, tool.label, tool.source, tool.actors, tool.scope, tool.desc, tool.schema, tool.modelBoundary]
        .some(f => f.toLowerCase().includes(term));
    });

    if (countBadge) countBadge.textContent = `显示 ${filtered.length} / ${TOOLS_24.length} 项`;

    if (filtered.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" style="text-align: center; padding: 20px; color: var(--text-muted);">未命中符合筛选条件的工具定义。</td></tr>';
      return;
    }

    tbody.innerHTML = filtered.map(tool => {
      const risk = RISK_META[tool.risk] || { label: tool.risk, cls: '' };
      return `
        <tr>
          <td><code>${escapeHtml(tool.id)}</code><div style="margin-top: 3px; font-weight: 600;">${escapeHtml(tool.label)}</div></td>
          <td><div>${escapeHtml(tool.source)}</div><div style="font-size: 11.5px; color: var(--text-muted); margin-top: 2px;"><code>${escapeHtml(tool.scope)}</code></div></td>
          <td><span class="badge ${risk.cls}">${risk.label}</span></td>
          <td><div>${escapeHtml(tool.actors)}</div><div style="font-size: 11.5px; color: var(--text-muted); margin-top: 2px;">${escapeHtml(tool.modelBoundary)}</div></td>
          <td><div>${escapeHtml(tool.desc)}</div><div style="margin-top: 4px; font-size: 11.5px;"><code>${escapeHtml(tool.schema)}</code></div></td>
        </tr>
      `;
    }).join('');
  }

  function bindToolsMatrixEvents() {
    const searchInput = document.getElementById('toolsSearchInput');
    if (searchInput) searchInput.addEventListener('input', renderToolsMatrix);
    const filterGroup = document.getElementById('toolsRiskFilter');
    if (filterGroup) {
      filterGroup.addEventListener('click', event => {
        const btn = event.target.closest('[data-risk]');
        if (!btn) return;
        activeToolsRisk = btn.dataset.risk;
        filterGroup.querySelectorAll('.chip-btn').forEach(chip => chip.classList.toggle('is-active', chip === btn));
        renderToolsMatrix();
      });
    }
  }

  function renderWatchdogStates() {
    const grid = document.getElementById('watchdogStatesGrid');
    if (!grid) return;
    grid.innerHTML = WATCHDOG_STATES.map(item => `
      <article class="watchdog-card">
        <div class="watchdog-card-top">
          <code style="font-weight: 600;">${item.code}</code>
          <span class="badge badge-${item.tone}">${escapeHtml(item.label)}</span>
        </div>
        <p style="margin: 0; font-size: 12.6px; color: var(--text-secondary);">${escapeHtml(item.desc)}</p>
      </article>
    `).join('');
  }

  function renderBenchmarkCharts() {
    const barsContainer = document.getElementById('benchSamplesBars');
    const rawBody = document.getElementById('benchRawTableBody');
    if (barsContainer) {
      const ceiling = Math.max(...BENCHMARK_SAMPLES.map(s => s.alertToVerificationMs)) * 1.08;
      barsContainer.innerHTML = BENCHMARK_SAMPLES.map(s => {
        const pct = Math.max(10, Math.round((s.alertToVerificationMs / ceiling) * 100));
        const tip = `Run #${s.run} | 端到端 ${s.alertToVerificationMs.toFixed(2)} ms (分流 ${s.admissionMs} ms, 提案 ${s.proposalMs} ms, 复查 ${s.approvalToVerificationMs} ms) | ${s.tokens} tok`;
        return `
          <div class="sample-bar-col" title="${escapeHtml(tip)}">
            <div class="sample-bar" style="height: ${pct}%;"></div>
            <span class="sample-bar-idx">${s.run}</span>
          </div>
        `;
      }).join('');
    }
    if (rawBody) {
      rawBody.innerHTML = BENCHMARK_SAMPLES.map(s => `
        <tr>
          <td class="num-mono">#${s.run}</td>
          <td class="num-mono">${s.admissionMs.toFixed(2)} ms</td>
          <td class="num-mono">${s.proposalMs.toFixed(2)} ms</td>
          <td class="num-mono">${s.approvalToVerificationMs.toFixed(2)} ms</td>
          <td class="num-mono"><strong>${s.alertToVerificationMs.toFixed(2)} ms</strong></td>
          <td class="num-mono">${s.tokens} tok</td>
          <td class="num-mono">${s.baselineMs.toFixed(2)} ms</td>
          <td class="num-mono" style="color: var(--text-muted);">${s.baselineTokens.toLocaleString('en-US')} tok</td>
        </tr>
      `).join('');
    }
  }

  function getFilteredQAs() {
    const searchInput = document.getElementById('qaSearchInput');
    const term = (searchInput ? searchInput.value : '').trim().toLowerCase();
    return REVIEW_QA.filter(item => {
      if (activeQaCategory !== 'all' && item.category !== activeQaCategory) return false;
      if (!term) return true;
      return [item.question, item.thesis, item.mechanism, item.tradeoff, item.category, ...item.refs]
        .some(t => t.toLowerCase().includes(term));
    });
  }

  function syncQaCategoryChips() {
    const catGroup = document.getElementById('qaCategoryFilter');
    if (!catGroup) return;
    catGroup.querySelectorAll('.chip-btn').forEach(chip => {
      chip.classList.toggle('is-active', chip.dataset.category === activeQaCategory);
    });
  }

  const QA_INDEX_MAP = new Map(REVIEW_QA.map((item, idx) => [item.id, String(idx + 1).padStart(2, '0')]));

  function renderReviewQA(highlightId) {
    const list = document.getElementById('qaList');
    if (!list) return;
    syncQaCategoryChips();
    const items = getFilteredQAs();
    if (items.length === 0) {
      list.innerHTML = '<div class="callout is-warn">未命中符合条件的问答条目，请调整检索词。</div>';
      return;
    }
    list.innerHTML = items.map(item => {
      const isOpen = openQaIds.has(item.id);
      const num = QA_INDEX_MAP.get(item.id) || '00';
      const catCls = { '架构设计': 'badge-blue', '安全可控': 'badge-amber', '模型与算法': 'badge-green', '工程质量': '' }[item.category] || '';
      return `
        <article class="qa-card ${isOpen ? 'is-open' : ''} ${highlightId === item.id ? 'is-highlighted' : ''}" id="${item.id}" data-qa-id="${item.id}">
          <button type="button" class="qa-trigger" aria-expanded="${isOpen}" aria-controls="${item.id}-body">
            <span class="qa-num">Q${num}</span>
            <span class="badge ${catCls}">${escapeHtml(item.category)}</span>
            <span class="qa-question">${escapeHtml(item.question)}</span>
            <svg class="qa-chevron" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m6 9 6 6 6-6"/></svg>
          </button>
          <div class="qa-body" id="${item.id}-body" ${isOpen ? '' : 'hidden'}>
            <div class="qa-thesis"><span class="qa-block-label">设计结论 / Design Decision</span>${escapeHtml(item.thesis)}</div>
            <div class="qa-mechanism"><span class="qa-block-label">机制与源码依据 / Mechanism &amp; Evidence</span>${escapeHtml(item.mechanism)}</div>
            <div class="qa-tradeoff"><span class="qa-block-label">权衡与适用边界 / Trade-offs &amp; Limitations</span>${escapeHtml(item.tradeoff)}</div>
            <div class="qa-refs">${item.refs.map(ref => `<code>${escapeHtml(ref)}</code>`).join('')}</div>
          </div>
        </article>
      `;
    }).join('');
  }

  function bindQaEvents() {
    const list = document.getElementById('qaList');
    if (list) {
      list.addEventListener('click', event => {
        const trigger = event.target.closest('.qa-trigger');
        if (!trigger) return;
        const card = trigger.closest('[data-qa-id]');
        if (!card) return;
        const id = card.dataset.qaId;
        if (openQaIds.has(id)) openQaIds.delete(id);
        else openQaIds.add(id);
        renderReviewQA();
      });
    }
    const searchInput = document.getElementById('qaSearchInput');
    if (searchInput) {
      searchInput.addEventListener('input', () => {
        if (searchInput.value.trim()) getFilteredQAs().forEach(i => openQaIds.add(i.id));
        renderReviewQA();
      });
    }
    const catGroup = document.getElementById('qaCategoryFilter');
    if (catGroup) {
      catGroup.addEventListener('click', event => {
        const btn = event.target.closest('[data-category]');
        if (!btn) return;
        activeQaCategory = btn.dataset.category;
        catGroup.querySelectorAll('.chip-btn').forEach(c => c.classList.toggle('is-active', c === btn));
        renderReviewQA();
      });
    }
    const expBtn = document.getElementById('qaExpandAllBtn');
    const colBtn = document.getElementById('qaCollapseAllBtn');
    if (expBtn) {
      expBtn.addEventListener('click', () => {
        getFilteredQAs().forEach(i => openQaIds.add(i.id));
        renderReviewQA();
      });
    }
    if (colBtn) {
      colBtn.addEventListener('click', () => {
        openQaIds.clear();
        renderReviewQA();
      });
    }
  }

  /* ========================================================================
   * 7. Global Search Across 33 Wiki Pages + 24 Tools + 15 Q&As
   * ====================================================================== */

  function stripHtml(html) {
    const raw = String(html || '');
    if (typeof DOMParser === 'function') {
      const parsed = new DOMParser().parseFromString(raw, 'text/html');
      return ((parsed.body && parsed.body.textContent) || '').replace(/\s+/g, ' ').trim();
    }
    return raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function extractMatchSnippet(text, query, maxLen = 220) {
    if (!text) return '';
    if (text.length <= maxLen) return text;
    if (!query) return `${text.slice(0, maxLen)}…`;
    const idx = text.toLowerCase().indexOf(query);
    if (idx < 0 || idx < maxLen - 60) {
      return `${text.slice(0, maxLen)}…`;
    }
    const lead = 64;
    const start = Math.max(0, idx - lead);
    const end = Math.min(text.length, start + maxLen);
    return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
  }

  function buildSearchIndex() {
    const entries = [];
    for (const page of PAGES) {
      const fullText = stripHtml(page.bodyHtml);
      entries.push({
        title: page.title,
        badge: page.section,
        text: fullText,
        textLower: fullText.toLowerCase(),
        titleLower: page.title.toLowerCase(),
        badgeLower: page.section.toLowerCase(),
        snippet: extractMatchSnippet(fullText, ''),
        pageId: page.id,
        type: 'page',
      });
    }
    for (const tool of TOOLS_24) {
      const fullText = `${tool.source} · ${tool.desc} ${tool.schema} ${tool.actors} ${tool.modelBoundary}`;
      const title = `${tool.id}（${tool.label}）`;
      const badge = `工具 · ${RISK_META[tool.risk].label}`;
      const snippet = `${tool.source} · ${tool.desc}`;
      entries.push({
        title,
        badge,
        text: fullText,
        textLower: fullText.toLowerCase(),
        titleLower: title.toLowerCase(),
        badgeLower: badge.toLowerCase(),
        snippet,
        snippetLower: snippet.toLowerCase(),
        pageId: '2.4-observations-tools-and-spill-logs',
        toolQuery: tool.id,
        type: 'tool',
      });
    }
    for (const qa of REVIEW_QA) {
      const fullText = `${qa.thesis} ${qa.mechanism} ${qa.tradeoff} ${qa.refs.join(' ')}`;
      const badge = `评审 Q&A · ${qa.category}`;
      entries.push({
        title: qa.question,
        badge,
        text: fullText,
        textLower: fullText.toLowerCase(),
        titleLower: qa.question.toLowerCase(),
        badgeLower: badge.toLowerCase(),
        snippet: qa.thesis,
        snippetLower: qa.thesis.toLowerCase(),
        pageId: '8-review-qa',
        qaId: qa.id,
        type: 'qa',
      });
    }
    return entries;
  }

  function initGlobalSearch() {
    const input = document.getElementById('globalSearchInput');
    const dropdown = document.getElementById('globalSearchResults');
    const wrap = document.getElementById('globalSearchWrap');
    if (!input || !dropdown || !wrap) return;

    const index = buildSearchIndex();
    let matches = [];
    let selectedIndex = -1;

    function closeDropdown() {
      dropdown.hidden = true;
      selectedIndex = -1;
    }

    function executeJump(item) {
      if (!item) return;
      closeDropdown();
      input.blur();

      if (item.type === 'tool') {
        activeToolsRisk = 'all';
        renderPage(item.pageId, 'sec-tool-catalog', true);
        window.setTimeout(() => {
          const tInput = document.getElementById('toolsSearchInput');
          if (tInput) {
            tInput.value = item.toolQuery;
            renderToolsMatrix();
          }
        }, 30);
      } else if (item.type === 'qa') {
        activeQaCategory = 'all';
        openQaIds.add(item.qaId);
        renderPage(item.pageId, item.qaId, true);
      } else {
        renderPage(item.pageId, '', true);
      }
    }

    function renderDropdown() {
      const q = input.value.trim().toLowerCase();
      if (!q) {
        closeDropdown();
        return;
      }
      matches = index.filter(
        e => e.titleLower.includes(q) || e.textLower.includes(q) || e.badgeLower.includes(q)
      ).slice(0, 12);
      selectedIndex = matches.length > 0 ? 0 : -1;

      if (matches.length === 0) {
        dropdown.innerHTML = '<div class="search-empty">未命中匹配的维基章节、工具或问答</div>';
      } else {
        dropdown.innerHTML = matches.map((item, i) => {
          const preview = item.type === 'page'
            ? extractMatchSnippet(item.text, q)
            : (item.textLower.includes(q) && !(item.snippetLower && item.snippetLower.includes(q))
              ? extractMatchSnippet(item.text, q)
              : item.snippet);
          return `
          <button type="button" class="search-result-item ${i === selectedIndex ? 'is-active' : ''}" data-search-idx="${i}" role="option" aria-selected="${i === selectedIndex}">
            <div class="search-result-top">
              <span class="search-result-title">${escapeHtml(item.title)}</span>
              <span class="search-result-badge">${escapeHtml(item.badge)}</span>
            </div>
            <span class="search-result-snippet">${escapeHtml(preview)}</span>
          </button>
        `;
        }).join('');
      }
      dropdown.hidden = false;
    }

    input.addEventListener('input', renderDropdown);
    input.addEventListener('focus', () => { if (input.value.trim()) renderDropdown(); });
    input.addEventListener('keydown', event => {
      if (event.key === 'Escape') { closeDropdown(); input.blur(); return; }
      if (dropdown.hidden || matches.length === 0) return;
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        selectedIndex = (selectedIndex + 1) % matches.length;
        dropdown.querySelectorAll('.search-result-item').forEach((el, idx) => el.classList.toggle('is-active', idx === selectedIndex));
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        selectedIndex = (selectedIndex - 1 + matches.length) % matches.length;
        dropdown.querySelectorAll('.search-result-item').forEach((el, idx) => el.classList.toggle('is-active', idx === selectedIndex));
      } else if (event.key === 'Enter' && selectedIndex >= 0) {
        event.preventDefault();
        executeJump(matches[selectedIndex]);
      }
    });

    dropdown.addEventListener('click', event => {
      const btn = event.target.closest('[data-search-idx]');
      if (btn) executeJump(matches[Number(btn.dataset.searchIdx)]);
    });

    document.addEventListener('click', event => {
      if (!wrap.contains(event.target)) closeDropdown();
    });

    document.addEventListener('keydown', event => {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
      const tag = document.activeElement && document.activeElement.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      event.preventDefault();
      input.focus();
      input.select();
    });
  }

  /* ========================================================================
   * 8. Copy Code Buttons & Lightbox Zoom
   * ====================================================================== */

  function initCodeCopy() {
    document.addEventListener('click', async event => {
      const btn = event.target.closest('.copy-btn');
      if (!btn) return;
      const wrap = btn.closest('.code-block-wrap');
      const codeEl = wrap && wrap.querySelector('pre code');
      if (!codeEl) return;
      try {
        await navigator.clipboard.writeText(codeEl.textContent || '');
        btn.textContent = '已复制';
        btn.classList.add('is-copied');
        window.setTimeout(() => {
          btn.textContent = '复制';
          btn.classList.remove('is-copied');
        }, 1500);
      } catch {
        btn.textContent = '手动复制';
      }
    });
  }

  function refreshLightboxTriggers() {
    const triggers = Array.from(document.querySelectorAll('#wikiArticle .js-lightbox-trigger'));
    lightboxItems = triggers
      .map(el => {
        const img = el.querySelector('img');
        return {
          src: img ? img.getAttribute('src') : '',
          alt: img ? img.getAttribute('alt') : '',
          caption: el.dataset.caption || (img ? img.getAttribute('alt') : ''),
        };
      })
      .filter(item => Boolean(item.src));

    triggers.forEach((trigger, idx) => {
      trigger.onclick = () => showLightboxAt(idx);
    });
  }

  function showLightboxAt(idx) {
    const modal = document.getElementById('lightboxModal');
    const imgEl = document.getElementById('lightboxImage');
    const captionEl = document.getElementById('lightboxCaption');
    if (!modal || !imgEl || !captionEl || lightboxItems.length === 0) return;

    lightboxIndex = (idx + lightboxItems.length) % lightboxItems.length;
    const item = lightboxItems[lightboxIndex];
    imgEl.src = item.src;
    imgEl.alt = item.alt || item.caption;
    captionEl.textContent = `${item.caption} [${lightboxIndex + 1}/${lightboxItems.length}]`;
    modal.hidden = false;
  }

  function closeLightbox() {
    const modal = document.getElementById('lightboxModal');
    const imgEl = document.getElementById('lightboxImage');
    if (modal) modal.hidden = true;
    if (imgEl) imgEl.src = TRANSPARENT_GIF;
  }

  function initLightboxControls() {
    const modal = document.getElementById('lightboxModal');
    const closeBtn = document.getElementById('lightboxCloseBtn');
    const prevBtn = document.getElementById('lightboxPrevBtn');
    const nextBtn = document.getElementById('lightboxNextBtn');
    if (closeBtn) closeBtn.addEventListener('click', closeLightbox);
    if (prevBtn) prevBtn.addEventListener('click', () => showLightboxAt(lightboxIndex - 1));
    if (nextBtn) nextBtn.addEventListener('click', () => showLightboxAt(lightboxIndex + 1));
    if (modal) {
      modal.addEventListener('click', event => {
        if (event.target === modal) closeLightbox();
      });
    }
    document.addEventListener('keydown', event => {
      const m = document.getElementById('lightboxModal');
      if (!m || m.hidden) return;
      if (event.key === 'Escape') closeLightbox();
      else if (event.key === 'ArrowLeft') showLightboxAt(lightboxIndex - 1);
      else if (event.key === 'ArrowRight') showLightboxAt(lightboxIndex + 1);
    });
  }

  /* ========================================================================
   * 9. Global Click Delegation & Bootstrap
   * ====================================================================== */

  function initGlobalNavigation() {
    document.addEventListener('click', event => {
      const navTarget = event.target.closest('[data-page-id], [data-jump-page]');
      if (navTarget) {
        event.preventDefault();
        const pid = navTarget.dataset.pageId || navTarget.dataset.jumpPage;
        if (pid) renderPage(pid, '', true);
        return;
      }
      const anchorTarget = event.target.closest('[data-anchor-jump]');
      if (anchorTarget) {
        event.preventDefault();
        const aid = anchorTarget.dataset.anchorJump;
        const el = document.getElementById(aid);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        document.querySelectorAll('.right-toc-link').forEach(l => l.classList.toggle('is-active', l === anchorTarget));
      }
    });

    const handleRouteSync = () => {
      const parsed = resolvePageIdFromHash();
      renderPage(parsed.pageId, parsed.anchorId, 'none');
    };
    window.addEventListener('hashchange', handleRouteSync);
    window.addEventListener('popstate', handleRouteSync);
  }

  document.addEventListener('DOMContentLoaded', () => {
    initThemeToggle();
    initMobileDrawer();
    initGlobalNavigation();
    initScrollSpy();
    initGlobalSearch();
    initCodeCopy();
    initLightboxControls();

    const initial = resolvePageIdFromHash();
    const rawHash = (window.location.hash || '').replace(/^#/, '');
    const needsCanonicalReplace = Boolean(rawHash && LEGACY_HASH_MAP[rawHash]);
    renderPage(initial.pageId, initial.anchorId, needsCanonicalReplace ? 'replace' : 'none');
  });
})();
