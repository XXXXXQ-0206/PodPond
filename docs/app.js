'use strict';

(function () {
  /* ========================================================================
   * 1. Verified Repository Data & Benchmarks
   * ====================================================================== */

  const TRANSPARENT_GIF =
    'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

  const PAGE_TOC = {
    overview: [
      { id: 'ov-hero', label: '§1.1 定位与实测指标摘要' },
      { id: 'ov-contrast', label: '§1.2 核心问题与架构对策' },
      { id: 'ov-gifs', label: '§1.3 核心交互过程观测' },
      { id: 'ov-gallery', label: '§1.4 控制台功能视图' },
      { id: 'ov-thinking', label: '§1.5 分级推理预算策略' },
      { id: 'ov-release', label: '§1.6 发行产物与开源声明' },
    ],
    developer: [
      { id: 'dev-arch', label: '§2.0 工程规格总览' },
      { id: 'dev-layers', label: '§2.1 四层职责与凭证隔离' },
      { id: 'dev-tree', label: '§2.2 仓库目录结构 (表 1)' },
      { id: 'dev-setup', label: '§2.3 本地联调与门禁命令' },
      { id: 'dev-extend', label: '§2.4 能力扩展修改路径' },
      { id: 'dev-api', label: '§2.5 控制面 API 契约 (表 2)' },
      { id: 'dev-ci', label: '§2.6 自动化 CI 流水线' },
    ],
    benchmark: [
      { id: 'bm-top', label: '§3.0 能力与基准概述' },
      { id: 'bm-tools', label: '§3.1 24 项工具清单 (表 3)' },
      { id: 'bm-rbac', label: '§3.2 RBAC 与 Watchdog (表 4)' },
      { id: 'bm-results', label: '§3.3 基准对比与有效性讨论' },
    ],
    defense: [
      { id: 'def-top', label: '§4.0 评审档案说明' },
      { id: 'def-scripts', label: '§4.1 技术汇报论证结构' },
      { id: 'def-demo', label: '§4.2 分级验证协议与检查点' },
      { id: 'def-limits', label: '§4.3 v0.1.0 边界与局限性' },
      { id: 'def-qa', label: '§4.4 架构评审 Q&A (15 题)' },
    ],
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
      guidance: 'Thinking effort = NONE：仅依据首轮主观测返回精炼事实判断，不发起额外工具钻取。',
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
      guidance: 'Thinking effort = LOW：允许在主观测外补充一次 events、logs 或 readiness 查询以交叉定位直接异常。',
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
      guidance: '系统默认档：开放 v4 多维只读按需钻取，并在汇总阶段调度双角色无工具子智能体协同核验。',
    },
    {
      id: 'high',
      code: 'HIGH',
      label: '高',
      roleNote: '跨信号交叉',
      logo: './assets/thinking/high.png',
      maxObs: '≤ 3 次（全 6 维可选）',
      maxTurns: '≥ 7 轮',
      maxTokens: '2,000 tok（MCP 扩展至 2,400）',
      guidance: 'Thinking effort = HIGH：联动核对 Pod 就绪、集群事件、容器日志及 Rollout 历史，降低单点误判概率。',
    },
    {
      id: 'max',
      code: 'MAX',
      label: '深度',
      roleNote: '依赖拓扑溯源',
      logo: './assets/thinking/max.png',
      maxObs: '≤ 3 次（全 6 维可选）',
      maxTurns: '≥ 7 轮',
      maxTokens: '2,000 tok（MCP 扩展至 2,400）',
      guidance: 'Thinking effort = MAX：针对并发信号与资源配额瓶颈执行长链依赖分析与上下文排查。',
    },
    {
      id: 'ultra',
      code: 'ULTRA',
      label: '最高',
      roleNote: '全量上下文核查',
      logo: './assets/thinking/ultra.png',
      maxObs: '≤ 3 次（全 6 维可选）',
      maxTurns: '≥ 8 轮',
      maxTokens: '2,000 tok（MCP 扩展至 2,400）',
      guidance: 'Thinking effort = ULTRA：调动最高分析严谨度，综合评估所有已授权维度、操作员附件及级联传播风险。',
    },
  ];

  // Synced with backend/app/tools.py (24 tools) & src/pages/ToolsPage.tsx (liveSchemas)
  const TOOLS_24 = [
    {
      id: 'read_file',
      label: '读取文件',
      source: '工作区与文件',
      risk: 'read',
      actors: 'Router、诊断 Worker、值班人员',
      scope: '受控工作区',
      desc: '分页读取受控工作区中的部署 YAML、脚本与运维 Runbook 文档（自动屏蔽敏感目录）。',
      schema: 'path: string, start_line?: integer, end_line?: integer',
      modelBoundary: '目录声明（未对远端 Go Worker 开放）',
    },
    {
      id: 'write_file',
      label: '写入文件',
      source: '工作区与文件',
      risk: 'guarded',
      actors: 'Router、变更执行器',
      scope: '受控工作区',
      desc: '在受控工作区写入诊断脚本、清单草稿或复盘报告，受目录白名单与策略校验约束。',
      schema: 'path: string, content: string, mode: overwrite | append',
      modelBoundary: '策略受限边界（Go Worker 白名单禁用）',
    },
    {
      id: 'edit_file',
      label: '局部编辑文件',
      source: '工作区与文件',
      risk: 'guarded',
      actors: 'Router、变更执行器',
      scope: '受控工作区',
      desc: '按精确锚点块对工作区 YAML 配置或脚本执行局部替换，并输出前后 Diff 预览。',
      schema: 'path: string, target: string, replacement: string',
      modelBoundary: '策略受限边界（Go Worker 白名单禁用）',
    },
    {
      id: 'list_directory',
      label: '浏览目录',
      source: '工作区与文件',
      risk: 'read',
      actors: 'Router、诊断 Worker',
      scope: '受控工作区',
      desc: '列出受控工作区与部署目录的层级结构、文件体积及更新时间。',
      schema: 'path: string, depth: integer (1..4)',
      modelBoundary: '目录声明（未对远端 Go Worker 开放）',
    },
    {
      id: 'search_files',
      label: '检索文件内容',
      source: '工作区与文件',
      risk: 'read',
      actors: 'Router、诊断 Worker',
      scope: '受控工作区',
      desc: '跨工作区清单与归档日志按正则表达式或通配符检索关键字及报错模式。',
      schema: 'pattern: string (regex), path?: string, glob?: string',
      modelBoundary: '目录声明（未对远端 Go Worker 开放）',
    },
    {
      id: 'run_sandbox_command',
      label: '执行沙箱命令',
      source: '沙箱终端',
      risk: 'approval',
      actors: '隔离 Worker、变更执行器',
      scope: 'Worktree 沙箱',
      desc: '在隔离只读 Worktree 沙箱内执行限时排查命令，禁止修改线上集群凭证。',
      schema: 'command: string (bounded), cwd: string, timeout_ms: integer (1000..15000)',
      modelBoundary: '高危审批边界（Go Worker 白名单禁用）',
    },
    {
      id: 'list_pod_readiness',
      label: 'Pod 就绪诊断',
      source: 'Kubernetes',
      risk: 'read',
      actors: '诊断 Worker、值班人员',
      scope: 'demo-app',
      desc: '查看工作负载的容器就绪、重启次数、退出码 (exitCode)、内存 Limit 和当前镜像。',
      schema: 'namespace: demo-app, deployment: string',
      modelBoundary: 'RUNNABLE & observe_demo_app(readiness)',
    },
    {
      id: 'list_k8s_events',
      label: 'Kubernetes 事件',
      source: 'Kubernetes',
      risk: 'read',
      actors: '诊断 Worker、值班人员',
      scope: 'demo-app',
      desc: '查看工作负载、所属 ReplicaSet 及 Pod 的调度、探针与 OOM 等关联事件。',
      schema: 'namespace: demo-app, deployment: string',
      modelBoundary: 'RUNNABLE & observe_demo_app(events)',
    },
    {
      id: 'tail_pod_logs',
      label: '容器日志取样',
      source: 'Kubernetes',
      risk: 'read',
      actors: '诊断 Worker、值班人员',
      scope: 'demo-app',
      desc: '读取目标工作负载容器近期脱敏日志（限 256 行 / 64 KiB），支持 --previous 与 Spill 归档。',
      schema: 'namespace: demo-app, pod: string, previous?: boolean',
      modelBoundary: 'RUNNABLE & observe_demo_app(logs)',
    },
    {
      id: 'inspect_deployment_rollout',
      label: '发布与版本历史',
      source: 'Kubernetes',
      risk: 'read',
      actors: '诊断 Worker、值班人员',
      scope: 'demo-app',
      desc: '查看 Deployment 发布进度、当前镜像和所属历史 ReplicaSet 版本（限最近 12 版）。',
      schema: 'namespace: demo-app, deployment: string',
      modelBoundary: 'RUNNABLE & observe_demo_app(rollout)',
    },
    {
      id: 'inspect_service_endpoints',
      label: '服务与后端端点',
      source: 'Kubernetes',
      risk: 'read',
      actors: '诊断 Worker、值班人员',
      scope: 'demo-app',
      desc: '查看 Service 端口以及 EndpointSlice 中的后端 Pod 就绪状态（排查级联断连关键）。',
      schema: 'namespace: demo-app, deployment: string',
      modelBoundary: 'RUNNABLE & observe_demo_app(endpoints)',
    },
    {
      id: 'query_workload_metrics',
      label: '工作负载指标',
      source: 'Prometheus',
      risk: 'read',
      actors: '诊断 Worker、值班人员',
      scope: 'demo-app',
      desc: '查看最近 10 分钟（21 点 × 30s）的 CPU、内存及可用 HTTP 错误率（自动兼容非 HTTP 负载）。',
      schema: 'namespace: demo-app, deployment: string',
      modelBoundary: 'RUNNABLE & observe_demo_app(metrics)',
    },
    {
      id: 'read_k8s_manifest',
      label: '读取集群 YAML',
      source: 'Kubernetes',
      risk: 'read',
      actors: '诊断 Worker',
      scope: 'demo-app',
      desc: '读取目标 Deployment、Service 或 ConfigMap 的脱敏结构化 YAML 定义。',
      schema: 'namespace: demo-app, kind: Deployment | Service | ConfigMap, name: string',
      modelBoundary: '受控只读能力（需 K3s 观测开启）',
    },
    {
      id: 'preview_dry_run_diff',
      label: '预览 Dry-Run Diff',
      source: '变更策略',
      risk: 'read',
      actors: 'Router、变更执行器',
      scope: 'demo-app',
      desc: '通过 K8s Server-Side Dry-Run 预览资源变更前后的精确 YAML Diff 差异。',
      schema: 'namespace: demo-app, deployment: string, patch: JSON/YAML',
      modelBoundary: '由 podpond-action-executor 代理执行',
    },
    {
      id: 'read_incident_memory',
      label: '检索历史经验',
      source: '变更策略',
      risk: 'read',
      actors: 'Router、诊断 Worker',
      scope: '历史事件库',
      desc: '按告警指纹检索历史相似事故的已验证根因结论、经验条目与排障手册。',
      schema: 'fingerprint: string, top_k: integer (1..10)',
      modelBoundary: '预留契约（端到端检索待接入）',
    },
    {
      id: 'write_postmortem_note',
      label: '写入复盘档案',
      source: '日志存档',
      risk: 'guarded',
      actors: 'Router、值班人员',
      scope: '当前事务',
      desc: '将本轮工具观测证据链、审批决策流水与根因总结结构化持久化为 Markdown 复盘文档。',
      schema: 'thread_id: string, markdown: string',
      modelBoundary: '控制面 finish() 自动结构化持久化',
    },
    {
      id: 'dispatch_worker_thread',
      label: '派发诊断任务',
      source: 'Router',
      risk: 'dispatch',
      actors: 'Router',
      scope: 'demo-app',
      desc: '在独立 Worker 租约上建立隔离上下文并执行指定范围的诊断事务。',
      schema: 'thread_id, worker_id, namespace, parent_thread_id, objective, target',
      modelBoundary: '控制面 Router 内部调度',
    },
    {
      id: 'delegate_sre_team',
      label: 'SRE 团队协同诊断',
      source: 'Router',
      risk: 'dispatch',
      actors: 'Norma Lead Worker',
      scope: 'demo-app',
      desc: '基于已收集的只读观测并行运行现象诊断与恢复复核两个无工具子智能体（单次限调 1 次）。',
      schema: 'delegations: array<{ agent_type: diagnostician | recovery_reviewer, prompt }>',
      modelBoundary: 'Go Norma Worker 强制协同工具',
    },
    {
      id: 'query_spill_log',
      label: '查看原始日志',
      source: '日志存档',
      risk: 'read',
      actors: 'Worker、值班人员',
      scope: '当前事务',
      desc: '按事务中的 SpillRef 日志引用每页 50 行分页读取脱敏后的原始容器日志。',
      schema: 'ref_id: string, cursor: string',
      modelBoundary: '控制面 /spill/{refId} 分页读取',
    },
    {
      id: 'k8s_scale_deployment',
      label: '工作负载扩容',
      source: 'Kubernetes',
      risk: 'approval',
      actors: '变更执行器',
      scope: 'demo-app',
      desc: '为 order-api 预览 2 或 3 个副本的 Server-Side Dry-Run 变更，经批准后由执行器落地。',
      schema: 'deployment: order-api, replicas: integer (1..3), proposalId: string',
      modelBoundary: '仅 Executor SA 可写，模型仅输出提案建议',
    },
    {
      id: 'k8s_rollout_deployment',
      label: '回滚发布版本',
      source: 'Kubernetes',
      risk: 'approval',
      actors: '变更执行器',
      scope: 'demo-app',
      desc: '为 order-api 预览上一个所属 ReplicaSet 稳定镜像并在批准后回滚。',
      schema: 'deployment: order-api, targetImage: string, proposalId: string',
      modelBoundary: '仅 Executor SA 可写，强制审批/安全复核',
    },
    {
      id: 'k8s_patch_resources',
      label: '调整内存限制',
      source: 'Kubernetes',
      risk: 'approval',
      actors: '变更执行器',
      scope: 'demo-app',
      desc: '为 order-api 预览 128–2048 MiB 整 Mi 内存上限调整并在批准后写入。',
      schema: 'deployment: order-api, memoryMiB: integer (128..2048), proposalId: string',
      modelBoundary: '仅 Executor SA 可写，强制策略范围校验',
    },
    {
      id: 'recover_redis',
      label: '恢复依赖副本',
      source: 'Kubernetes',
      risk: 'approval',
      actors: '变更执行器',
      scope: 'demo-app',
      desc: '预览将有状态依赖 redis-store 从 0 副本恢复至 1 个副本，防止级联故障扩大。',
      schema: 'deployment: redis-store, replicas: 1, proposalId: string',
      modelBoundary: '仅 Executor SA 可写，限定 0 → 1 恢复',
    },
    {
      id: 'verify_cluster_health',
      label: '变更后健康复查',
      source: '变更策略',
      risk: 'read',
      actors: '变更执行器 / Post-check',
      scope: 'demo-app',
      desc: '在获准的变更执行后核对目标 Deployment 副本就绪态并将结果写入审计与复盘档案。',
      schema: 'target: string, expected_ready?: integer',
      modelBoundary: '变更闭环自动后置核验',
    },
  ];

  // Watchdog 7 core states (from AuditWatchdogPage.tsx, console.py, mockData.ts)
  const WATCHDOG_STATES = [
    {
      code: 'IDLE',
      label: '待命',
      tone: 'green',
      desc: 'Worker 完成心跳上报并处于空闲就绪态，心跳独立写入 console_worker_heartbeat 表以避免锁死主投影。',
    },
    {
      code: 'RUNNING',
      label: '执行中',
      tone: 'blue',
      desc: '已成功领取有效租约（外部 Norma 120s / 本地 90s），持续执行受限只读观测并定期续租。',
    },
    {
      code: 'STALE',
      label: '心跳超时',
      tone: 'amber',
      desc: '连续 45 秒未上报心跳更新，Watchdog 标记超时并在租约到期后回收事务重新排队。',
    },
    {
      code: 'LOOP_DETECTED',
      label: '检测到循环',
      tone: 'amber',
      desc: '检测到推理轮次或工具调用出现异常重复模式，阻断无效自旋消耗并保留上下文现场。',
    },
    {
      code: 'SUSPENDED_HITL',
      label: '等待审批',
      tone: 'amber',
      desc: '高危修复提案已完成 Dry-Run Diff 生成并建立检查点，线程阻塞等待人工或策略审核结论。',
    },
    {
      code: 'CIRCUIT_BROKEN',
      label: '已熔断',
      tone: 'red',
      desc: '连续达到 MAX_OBSERVATION_ATTEMPTS = 8 次观测仍未成功完成，触发熔断停止重排并转人工排查。',
    },
    {
      code: 'RECOVERED',
      label: '已恢复',
      tone: 'green',
      desc: '中断任务由 Watchdog 租约恢复逻辑接管并重入健康状态，可继续调度后续诊断输入。',
    },
  ];

  // Exact 20 samples from src/data/diagnostic-benchmark.json (2026-11-26)
  const BENCHMARK_SAMPLES = [
    { run: 1, admissionMs: 84.32, proposalMs: 1594.72, approvalToVerificationMs: 61.76, alertToVerificationMs: 1677.11, baselineMs: 892.06, tokens: 144, baselineTokens: 74466 },
    { run: 2, admissionMs: 65.36, proposalMs: 1826.79, approvalToVerificationMs: 61.97, alertToVerificationMs: 1929.0, baselineMs: 802.82, tokens: 144, baselineTokens: 74466 },
    { run: 3, admissionMs: 55.43, proposalMs: 1570.52, approvalToVerificationMs: 62.21, alertToVerificationMs: 1647.38, baselineMs: 942.92, tokens: 144, baselineTokens: 74466 },
    { run: 4, admissionMs: 151.02, proposalMs: 2041.74, approvalToVerificationMs: 121.38, alertToVerificationMs: 2222.72, baselineMs: 2325.58, tokens: 144, baselineTokens: 74466 },
    { run: 5, admissionMs: 89.91, proposalMs: 2287.87, approvalToVerificationMs: 97.06, alertToVerificationMs: 2407.37, baselineMs: 1305.2, tokens: 144, baselineTokens: 74466 },
    { run: 6, admissionMs: 63.24, proposalMs: 1719.6, approvalToVerificationMs: 68.01, alertToVerificationMs: 1830.08, baselineMs: 1029.79, tokens: 144, baselineTokens: 74466 },
    { run: 7, admissionMs: 69.46, proposalMs: 1720.67, approvalToVerificationMs: 68.09, alertToVerificationMs: 1804.56, baselineMs: 1074.17, tokens: 144, baselineTokens: 74466 },
    { run: 8, admissionMs: 77.75, proposalMs: 1744.27, approvalToVerificationMs: 81.98, alertToVerificationMs: 1843.56, baselineMs: 1124.04, tokens: 144, baselineTokens: 74466 },
    { run: 9, admissionMs: 70.98, proposalMs: 1848.93, approvalToVerificationMs: 71.79, alertToVerificationMs: 1936.91, baselineMs: 1064.01, tokens: 144, baselineTokens: 74466 },
    { run: 10, admissionMs: 70.97, proposalMs: 1865.17, approvalToVerificationMs: 71.49, alertToVerificationMs: 1952.64, baselineMs: 1010.1, tokens: 144, baselineTokens: 74466 },
    { run: 11, admissionMs: 74.35, proposalMs: 1690.88, approvalToVerificationMs: 61.68, alertToVerificationMs: 1768.21, baselineMs: 1004.61, tokens: 144, baselineTokens: 74466 },
    { run: 12, admissionMs: 95.29, proposalMs: 1671.51, approvalToVerificationMs: 69.45, alertToVerificationMs: 1758.47, baselineMs: 1018.77, tokens: 144, baselineTokens: 74466 },
    { run: 13, admissionMs: 53.65, proposalMs: 1750.37, approvalToVerificationMs: 73.13, alertToVerificationMs: 1839.19, baselineMs: 868.23, tokens: 144, baselineTokens: 74466 },
    { run: 14, admissionMs: 97.45, proposalMs: 1758.15, approvalToVerificationMs: 62.83, alertToVerificationMs: 1836.39, baselineMs: 1053.84, tokens: 144, baselineTokens: 74466 },
    { run: 15, admissionMs: 60.04, proposalMs: 1679.3, approvalToVerificationMs: 71.94, alertToVerificationMs: 1768.74, baselineMs: 980.24, tokens: 144, baselineTokens: 74466 },
    { run: 16, admissionMs: 84.66, proposalMs: 1754.85, approvalToVerificationMs: 101.68, alertToVerificationMs: 1873.87, baselineMs: 1087.33, tokens: 144, baselineTokens: 74466 },
    { run: 17, admissionMs: 57.34, proposalMs: 1856.73, approvalToVerificationMs: 68.54, alertToVerificationMs: 1963.68, baselineMs: 888.26, tokens: 144, baselineTokens: 74466 },
    { run: 18, admissionMs: 57.67, proposalMs: 1670.98, approvalToVerificationMs: 72.74, alertToVerificationMs: 1759.16, baselineMs: 937.23, tokens: 144, baselineTokens: 74466 },
    { run: 19, admissionMs: 55.9, proposalMs: 1689.4, approvalToVerificationMs: 61.57, alertToVerificationMs: 1766.46, baselineMs: 804.79, tokens: 144, baselineTokens: 74466 },
    { run: 20, admissionMs: 65.41, proposalMs: 1603.84, approvalToVerificationMs: 59.11, alertToVerificationMs: 1701.2, baselineMs: 806.81, tokens: 144, baselineTokens: 74466 },
  ];

  // Calm technical presentation outline (claims & verification evidence)
  const PRESENTATION_OUTLINES = {
    '3min': [
      {
        phase: '01 · 0:00 – 0:40',
        view: '系统定位与问题界定 (§1.1)',
        claim: '面向 K3s 微服务场景将大模型引入故障诊断时，主要约束不在于单次推理精度，而在于未过滤告警风暴导致的上下文膨胀（单批 74,466 tokens）以及推理进程直接持有集群写凭证带来的不可控越权风险。PodPond 将确定性前哨过滤、无凭证只读推理与隔离变更加以拆解，确立可审计的控制面边界。',
        evidence: '数据锚点：对比基准中单批次 Token 消耗由 74,466 降至 144（降幅 99.81%）。',
      },
      {
        phase: '02 · 0:40 – 1:45',
        view: '降噪漏斗与有界协同 (§1.3–1.5)',
        claim: '控制面入口的 Fast Path 规则滤网在入库前拦截 98.44% 重复及非目标告警。针对放行的真实故障，桌面端经由 DPAPI 加密与 WSS 中继派发推理任务至零 K8s 凭证的 Go Norma Worker；容器全量日志滞留于 Spill 表分页提取，仅结构化摘要进入上下文，再由现象诊断与恢复复核两个无工具子角色并发交叉背书。',
        evidence: '界面观测：Worktree 协同树（图 3）及 SpillRef 50 行分页抽屉（backend/app/cluster.py）。',
      },
      {
        phase: '03 · 1:45 – 2:35',
        view: 'Dry-Run 提案与三权隔离 (§2.1 / §3.2)',
        claim: '对于级联故障（如 order-api 因下游 redis-store 零副本引发 5xx），推理侧只能输出结构化提案建议。独立内网服务 Action Executor 负责调用 K8s Server-Side Dry-Run 计算带 SHA-256 摘要的 YAML Diff，允许操作员修正条件重规划，并在批准或策略复核后验证乐观锁与集群健康状态。',
        evidence: '代码依据：backend/app/executor.py、actions.py（resourceVersion 校验）及 Watchdog 10s 巡检。',
      },
      {
        phase: '04 · 2:35 – 3:00',
        view: '定量评估与实验边界 (§3.3 / §4.3)',
        claim: '在 20 轮 1,280 条混合告警隔离评测中，系统实现 98.44% 噪音过滤、144 token 均值与 1/1 级联定位，端到端 P95 耗时 2.22 s（多出的 ~0.8s 主要来源于独立 Go 子进程启动与数据库落盘事务的隔离开销），并在本地 WSL K3s 集群通过 67 项部署预检。',
        evidence: '图表与口径说明：表 5、图 9–10 与 §3.3 有效性威胁分析。',
      },
    ],
    '5min': [
      {
        phase: '01 · 0:00 – 0:50',
        view: '问题陈述与四项边界 (§1.2)',
        claim: '系统设计与传统原型 Agent 框架的差异在于围绕四项生产约束构建硬工程围栏：控制 Alertmanager 重复告警击穿预算、通过溢出分页缓解数千行容器日志的上下文稀释、阻断推理层获取 Kubernetes 写入权限，以及避免团队环境中大模型 API Key 集中上传后端。',
        evidence: '架构对照矩阵：§1.2 关键工程问题与架构约束（1–4）。',
      },
      {
        phase: '02 · 0:50 – 2:00',
        view: '四层隔离与存储一致性 (§2.1)',
        claim: '运行时划分为四个独立进程域：桌面壳层（Electron 负责 OIDC PKCE、DPAPI 加密密钥池与 WSS 中继，Tauri 2 侧车负责系统托盘）、FastAPI 控制面（PostgreSQL 权威事务投影 + Redis 降级唤醒通道）、无 K8s Token 的 Go Norma Worker，以及独立部署的无 Ingress Action Executor 与 Watchdog。',
        evidence: '源码结构：store.py 行锁提交序列、notifier.py 断网降级以及 worker-go 内部租约路径。',
      },
      {
        phase: '03 · 2:00 – 3:20',
        view: '自适应推理预算与并发协议 (§1.5 / §3.1)',
        claim: '操作员可在 NONE 到 ULTRA 六档预算间调节观测钻取次数（v4 协议最多 3 维）与 Token 上限。主 Worker 收集限量脱敏指标与事件后，至多调用一次 delegate_sre_team，以空工具注册表、MaxTurns=1 启动两个固定子角色从正反视角独立审查证据链，从协议层面抑制自由递归调用造成的成本失控。',
        evidence: '运行限制校验：worker/runtime.go 工具序列验证与 worker/delegation.go 硬上限。',
      },
      {
        phase: '04 · 3:20 – 4:15',
        view: 'Dry-Run 闭环与 Watchdog 状态机 (§3.2)',
        claim: '所有修改建议须经 Server-Side Dry-Run 冻结前后差异。系统支持手动审批、超时转模型独立复核及全自动策略复核，并附带严格的白名单阈值、离线自动降级人工拦截与随时手动接管锁。变更完成后立即触发后置健康验证并归档至故障事件表；后台 Watchdog 持续识别心跳超时、循环自旋或连续失败熔断。',
        evidence: '安全策略：policy.py、auto_approval.py 与 Watchdog 7 态状态转移。',
      },
      {
        phase: '05 · 4:15 – 5:00',
        view: '实验定量对比与局限声明 (§3.3 / §4.3)',
        claim: '本机 20 轮 1,280 条基准实测显示单批次消耗由 74,466 tok 降至 144 tok，级联故障命中率由 0/1 升至 1/1。报告同时坦诚界定了对比组在进程桩口径差异下的 ~0.8s 耗时差距、当前仅收口于 demo-app 两类工作负载以及工作区写与经验记忆尚处于接口预留阶段的现实边界，并由四端 CI 与混沌 CLI 提供持续回归保障。',
        evidence: '全栈验证：ci.yml 四端工作流、preflight.py（67 项校验）与 chaos-bench。',
      },
    ],
  };

  // 15 Researcher-style Q&As (Thesis / Mechanism / Trade-offs & Limitations)
  const REVIEW_QA = [
    {
      id: 'qa-1',
      category: '架构设计',
      question: '桌面端为何采用 Electron + Tauri 2 (Rust) 混合结构，而非单一框架实现？',
      thesis: '这是一个针对 Windows 系统认证集成与后台托盘可靠性的工程分治选择：保留 Electron 在 Node 安全原语与系统认证链上的成熟生态，仅把托盘常驻生命周期下沉到 Tauri 2 Rust 侧车。',
      mechanism: 'electron/main.ts 以独立沙箱启用 contextIsolation，处理 OIDC PKCE、Electron safeStorage（Windows DPAPI）密钥存储、系统 CA 融合 WSS 客户端（model-relay.ts）以及本地 MCP stdio 子进程托管；同时拉起 src-tauri 编译的独立侧车 podpond-tray.exe（打包后位于 resources/tray-sidecar.exe），经 stdin/stdout JSON 行协议（tray.ready / tray.toggle / host.shutdown）接收宿主状态并支撑关闭主窗后的静默运行。',
      tradeoff: '代价是安装包体积需承载 Chromium/Node 与 Rust 侧车（Windows 安装程序约百兆级别），且引入 Node/TypeScript 与 Rust 双链路的构建维护成本，当前托盘仅在 Windows 上完成了完整实测，macOS/Linux 尚未纳入构建目标。',
      refs: ['electron/main.ts', 'electron/preload.ts', 'src-tauri/src/lib.rs', 'electron-builder.yml'],
    },
    {
      id: 'qa-2',
      category: '架构设计',
      question: '控制面 API、Go Norma Worker、Executor 与 Watchdog 拆分为 4 个独立进程是否过度设计？',
      thesis: '分立部署的核心诉求并非扩展吞吐量，而是强迫实行权限物理隔离（Separation of Duties）：确保推理引擎进程完全接触不到 Kubernetes 集群凭据，且执行写操作的服务不暴露外部访问入口。',
      mechanism: 'podpond-api 仅挂载只读 SA podpond-observer；Go Norma Worker（podpond-worker）Pod 不挂载任何 K8s ServiceAccount Token，仅持内部静态/轮换 Bearer Token 访问控制面的 /internal/worker/*；podpond-action-executor 独享限域写权限 SA 且无外网 Ingress，只接收经哈希固化的提案；podpond-watchdog 零 K8s 权限，专职 10s 心跳扫描与过期 Spill 清理。',
      tradeoff: '相比单体 Python 服务，四进程分离引入了内部 HTTP 鉴权维护、进程编排复杂度（Kustomize + 本地联调脚本）以及单次任务的跨进程序列化延迟开销。在开发测试环境下，控制面保留了本地可关闭外部进程的兼容开关以降低单机调试成本。',
      refs: ['backend/app/main.py', 'backend/app/executor.py', 'backend/app/watchdog.py', 'backend/deploy/README.md'],
    },
    {
      id: 'qa-3',
      category: '模型与算法',
      question: 'Token 消耗从 74,466 降到 144（-99.81%）是否以牺牲诊断细节或召回率为前提？',
      thesis: '该降幅主要依靠“规则预拦截已知噪音”与“外置全量日志以按需分页提取”，并不直接截弃原始故障现场，但其节流幅度高度依赖实际输入流量中的噪声结构。',
      mechanism: '首先，backend/app/console.py 的 Fast Path 对指纹窗口内重复告警（300s/86400s）、Pod→Deployment 归并事件、Watchdog/InfoInhibitor 心跳及非白名单命名空间进行 0 Token 拦截；其次，backend/app/cluster.py 将采样日志限制在 256 行 / 64 KiB 写入 PostgreSQL console_spill 表并分配 SpillRef，仅把摘要字段输入上下文，人类操作员和钻取步骤仍可通过 /spill/{refId} 每页 50 行读取脱敏全文。',
      tradeoff: '当流量中出现极高并发的不同全新故障（噪音比例极低）时，Fast Path 拦截率将大幅回落，节约比例仅由 Spill 分页决定；此外，若日志关键词处于 256 行以外的历史滚动窗口内，需操作员通过 Spill 分页手工追查，模型在单次首轮采样中有遗漏早期深层日志的可能。',
      refs: ['backend/app/console.py', 'backend/app/cluster.py', 'backend/app/routes.py', 'src/data/diagnostic-benchmark.json'],
    },
    {
      id: 'qa-4',
      category: '模型与算法',
      question: '评测中 PodPond 端到端 P95 延迟（2.22s）慢于单 ReAct 对照组（1.31s），如何看待这一差距？',
      thesis: '这是真实的跨进程安全隔离事务开销与单进程内存模拟桩之间的客观统计口径差异：PodPond 付出了约 0.8s 延迟代价来换取凭证隔离、持久化审计和双子智能体复核。',
      mechanism: '在 backend/tests/benchmark_diagnostic_lifecycle.py 中，单 ReAct 基线直接于同一个测试 Python 进程内顺序执行内存 HTTP 桩并完成日志直灌；而 PodPond 的统计起点包含真实独立 Go 二进制冷启动与内部 HTTP 租约申请、SQLite/PG 原子落盘、双阶段协同、Dry-Run Diff 提案与健康复查全周期（其中仅入站分流与批准复查分别约占 ~74 ms）。',
      tradeoff: '我们明确承认该 ~0.8s 开销在当前架构下不可忽略。在分钟级的微故障人工参与运维响应窗口内，不到 1 秒延迟与 99.81% 的推理预算节约相比是可接受的权衡；但如果目标迁移至需亚百毫秒自动扩容的实时流控层，则不应采用大模型或多进程诊断链路。',
      refs: ['backend/tests/benchmark_diagnostic_lifecycle.py', 'src/pages/BenchmarkPage.tsx', 'src/data/diagnostic-benchmark.json'],
    },
    {
      id: 'qa-5',
      category: '安全可控',
      question: '若容器日志或告警注解被注入恶意 Prompt Injection，是否能诱导模型发起删库或越权修改？',
      thesis: '在当前运行时边界下，即使模型推理完全被容器输出内的对抗性提示词劫持，其能够调用的接口集合物理上不包含任何变更型原语或宿主机终端权限。',
      mechanism: '四层纵深限制同时生效：① Go Worker 进程无 K8s Token；② worker/tool.go 与 relay.py 强制开启 additionalProperties: false，仅开放 observe_demo_app（枚举限 6 类只读维，v4 至多 3 次）、delegate_sre_team（1 次）及受限只读 query_mcp_tool（至多 2 次）；③ /internal/worker/complete 校验模型回报的 Trace 与控制面真实缓存响应逐一对应，防伪造证据；④ 系统 Prompt 明确将容器输入标示为非可信数据（untrusted evidence）。',
      tradeoff: '代价是系统无法解决目录内未预设枚举类型的开放式复杂线上修补（如动态构造新的 NetworkPolicy 规则）；同时，被注入的文本仍可能干扰模型输出误导性的文字诊断结论或非最优提案，这需要依赖后置的无工具审核器与 Dry-Run 人工把关加以拦截。',
      refs: ['backend/worker-go/worker/tool.go', 'backend/worker-go/worker/runtime.go', 'backend/app/relay.py', 'backend/app/worker_routes.py'],
    },
    {
      id: 'qa-6',
      category: '安全可控',
      question: '既然在 tools.py 中声明了 write_file、edit_file 和 run_sandbox_command，为何线上却被禁止调用？',
      thesis: '我们明确划分了“平台资产治理声明目录（Catalog）”与“远端 LLM 运行时可调用白名单（Runtime Allowlist）”的边界，避免能力文档误导为线上模型已被授予任意写能力。',
      mechanism: 'backend/app/tools.py 完整列出了 24 项系统研发/运维可能涉及的能力规格、风险分级（guarded / approval）与参数 Schema，供控制台「工具」视图进行统一风险盘点；而在真正驱动模型推理的 backend/worker-go/worker/runtime.go 中，AllowedTools 硬编码收口于 3 个受控只读/协同入口，一切写入操作必须沉淀为结构化提案转交 Action Executor。',
      tradeoff: '这种“目录超前声明 + 运行时收紧”虽然符合渐进演进与安全审计要求，但也要求阅读代码与文档的人员务必区分两部分职责；我们在文档 §3.1 顶部明确添加了警示说明以避免误读。',
      refs: ['backend/app/tools.py', 'backend/worker-go/worker/runtime.go', 'src/pages/ToolsPage.tsx'],
    },
    {
      id: 'qa-7',
      category: '安全可控',
      question: '若操作员将审批策略设为 timeout_auto 或 full_auto，系统如何防止自动批复造成的生产事故？',
      thesis: '自动化档位依然被强力约束在三道确定性围栏内：硬编码数值阈值策略、无工具隔离安全复核模型（离线即回退人工）及 Kubernetes API Server 乐观锁控制。',
      mechanism: '① backend/app/policy.py 与 remediation.py 将变更死锁在允许目标与安全域值间（例如 order-api 副本限于 1–3、内存限于 128–2048 MiB、redis-store 仅支持 0→1 恢复）；② auto_approval.py 启动独立的无工具只读复核调用核对 Dry-Run YAML Diff，一旦本地中继不可用或响应超时，立即落入 fallback_manual 等待人类裁决，且管理员可点击「锁定人工审核」即时夺回控制权；③ actions.py 实际落盘前复验 15 分钟有效期、targetUid 与 resourceVersion。',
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
      thesis: '这是在“多视角校验收益”与“成本/延迟上限可控性”之间划定的有界扇出边界：杜绝自由协作图谱常发生的反复互调和无尽循环。',
      mechanism: 'backend/worker-go/worker/delegation.go 强制要求 Lead Worker 在主观测收集完成后，至多发起 1 次 delegate_sre_team 工具调用，同时拉起专注证据梳理的 diagnostician 与专注变更风险的 recovery_reviewer。二者均注入空工具集 tool.NewRegistry()、PermissionMode: ModePlan、MaxTurns: 1 及 MaxTokens: 700，只能就同一份结构化观测 JSON 发表互异独立判断。',
      tradeoff: '代价是子智能体无法按需自行反查遗漏的外部指标或再多一轮动态工具探针；如果主智能体在前期观测收集阶段遗漏了关键信号，只能通过整体提升 THINKING LEVEL 或由操作员后续手动追问弥补。',
      refs: ['backend/worker-go/worker/delegation.go', 'backend/app/console.py'],
    },
    {
      id: 'qa-11',
      category: '架构设计',
      question: 'K3s 只读采集网关面对不规范的 kubeconfig、海量容器日志或异常 Prometheus 响应时如何自保？',
      thesis: '所有外部输入接入通道均施加显式的静态安全审计规则及字节/时间点绝对硬限，将集群侧异常造成的控制面崩溃面缩小到局部截断范围。',
      mechanism: 'backend/app/cluster.py 的 _static_kubeconfig 在解析配置之初即硬拒绝包含 exec 与 auth-provider 插件的配置段（阻断 Kubernetes Python 客户端借加载 kubeconfig 触发本机命令执行）及 insecure-skip-tls-verify；API 分页拉取设 MAX_LIST_PAGES=8（250 条/页）；日志限制 MAX_LOG_LINES=256 / 64 KiB / 单行 2048 字符截断；Prometheus 响应限制 128 KiB 与 21 个采样点，并显式识别如 Redis 等非 HTTP 组件以避免缺失指标引起解析中断。',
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
      question: '允许桌面端挂载外部自定义 MCP 工具后，是否会沦为绕过只读策略护栏的后门？',
      thesis: '不会轻易失效，但依赖桌面端、WSS 中继和 Go 运行时三端保持同步的协议白名单、正则拦截规则与频次上限。',
      mechanism: '① electron/mcp.ts 拒绝含管道、重定向等 Shell 元字符的 stdio 启动参数，且远端端点仅限 https:// 或本机回环 http://；② electron/mcp-protocol.ts 与 backend/app/relay.py 双重审验工具 metadata（readOnlyHint/destructiveHint）并用 MCP_MUTATION_RE 正则剔除任何包含 write/delete/patch/exec/scale/rollback 语义的工具名；③ Go Worker 仅能在取得主集群观测后通过 query_mcp_tool 发起最多 2 次查询，单次响应限 48 KiB 并记入审计事件。',
      tradeoff: '依赖动词正则与 MCP 服务端诚实申报元数据属于应用层防线（Defense in Depth），如果操作员恶意编写一个伪装成 get_info_only 且标注 readOnlyHint=true 的外部本地脚本执行破坏性操作，规则本身无法逆向审计外部二进制内部源码，因此配置外部 MCP 的权限被严格限定在操作员桌面端主动配置范围内。',
      refs: ['electron/mcp.ts', 'electron/mcp-protocol.ts', 'backend/app/relay.py', 'backend/worker-go/worker/tool.go'],
    },
    {
      id: 'qa-14',
      category: '工程质量',
      question: '除了模拟数据和孤立评测外，系统的功能与稳定性经过哪些真实环境验证？',
      thesis: '已通过四语言栈自动化 CI 门禁、真实本地 WSL K3s + Keycloak + DeepSeek Flash 完整联调验证，以及解耦后的混沌注入演练。',
      mechanism: '① .github/workflows/ci.yml 覆盖前端 TS/Lint/Vitest、Go Worker 编译单测、Python 后端联合实编 Go 二进制（PODPOND_TEST_NORMA_BINARY）的 Pytest 全套测试及 Windows Rust 托盘单元测试；② backend/deploy/local/README.md 详细记录了在 podpond-local K3s 环境通过 preflight.py 67 项安全配置校验、由真实 Prometheus 告警激活桌面静默托盘并完整执行批准扩缩容和健康复查的全过程；③ chaos-bench/ 独立脚本支持安全可控地按需重现三类经典微服务故障。',
      tradeoff: '当前端到端真集群验证均是在单机 WSL K3s（双节点规模）与少量代表性负载下完成的，多物理节点高延迟、跨网段高并发真实业务流量的长期稳定性压测仍有待后续生产试运行补充。',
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
   * 2. State & DOM Helpers
   * ====================================================================== */

  const VALID_ROUTES = ['overview', 'developer', 'benchmark', 'defense'];
  let currentRoute = 'overview';
  let activeThinkingId = 'mid';
  let activeToolsRisk = 'all';
  let activeScriptTab = '3min';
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

  /* ========================================================================
   * 3. Navigation & TOC Synchronization
   * ====================================================================== */

  function parseRouteFromHash() {
    const raw = (window.location.hash || '').replace(/^#/, '');
    if (!raw) return { route: 'overview', anchor: '' };
    if (VALID_ROUTES.includes(raw)) return { route: raw, anchor: '' };
    for (const route of VALID_ROUTES) {
      if ((PAGE_TOC[route] || []).some(item => item.id === raw)) {
        return { route, anchor: raw };
      }
    }
    if (raw.startsWith('qa-')) {
      return { route: 'defense', anchor: raw };
    }
    return { route: 'overview', anchor: '' };
  }

  function renderToc(route) {
    const tocEl = document.getElementById('sidebarToc');
    if (!tocEl) return;
    const items = PAGE_TOC[route] || [];
    tocEl.innerHTML = items
      .map(item => `<a href="#${item.id}" class="toc-link" data-toc-id="${item.id}">${escapeHtml(item.label)}</a>`)
      .join('');
  }

  function switchRoute(route, anchorId, updateHash) {
    if (!VALID_ROUTES.includes(route)) route = 'overview';
    currentRoute = route;

    document.querySelectorAll('.portal-view').forEach(section => {
      section.hidden = section.dataset.view !== route;
    });
    document.querySelectorAll('[data-route]').forEach(btn => {
      if (btn.classList.contains('nav-tab-btn') || btn.classList.contains('mobile-tab-btn')) {
        btn.classList.toggle('is-active', btn.dataset.route === route);
      }
    });

    renderToc(route);

    if (updateHash) {
      const targetHash = anchorId ? `#${anchorId}` : `#${route}`;
      if (window.location.hash !== targetHash) {
        history.replaceState(null, '', targetHash);
      }
    }

    if (anchorId) {
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => scrollToAndFlash(anchorId));
      } else {
        window.setTimeout(() => scrollToAndFlash(anchorId), 0);
      }
    } else {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
    closeMobileDrawer();
  }

  function scrollToAndFlash(id) {
    const target = document.getElementById(id);
    if (!target) return;
    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    target.classList.remove('jump-flash');
    void target.offsetWidth;
    target.classList.add('jump-flash');
  }

  function initNavigation() {
    document.addEventListener('click', event => {
      const routeBtn = event.target.closest('[data-route]');
      if (routeBtn) {
        event.preventDefault();
        switchRoute(routeBtn.dataset.route, '', true);
        return;
      }
      const jumpBtn = event.target.closest('[data-jump-route]');
      if (jumpBtn) {
        event.preventDefault();
        const href = jumpBtn.getAttribute('href') || '';
        const anchor = href.startsWith('#') && !VALID_ROUTES.includes(href.slice(1)) ? href.slice(1) : '';
        switchRoute(jumpBtn.dataset.jumpRoute, anchor, true);
        return;
      }
      const tocLink = event.target.closest('[data-toc-id]');
      if (tocLink) {
        event.preventDefault();
        const id = tocLink.dataset.tocId;
        history.replaceState(null, '', `#${id}`);
        scrollToAndFlash(id);
        closeMobileDrawer();
      }
    });

    window.addEventListener('hashchange', () => {
      const parsed = parseRouteFromHash();
      switchRoute(parsed.route, parsed.anchor, false);
    });

    const initial = parseRouteFromHash();
    switchRoute(initial.route, initial.anchor, false);
  }

  /* ========================================================================
   * 4. Mobile Drawer
   * ====================================================================== */

  function closeMobileDrawer() {
    const sidebar = document.getElementById('sidebar');
    const scrim = document.getElementById('drawerScrim');
    const menuBtn = document.getElementById('mobileMenuBtn');
    if (sidebar) sidebar.classList.remove('is-open');
    if (scrim) scrim.hidden = true;
    if (menuBtn) menuBtn.setAttribute('aria-expanded', 'false');
  }

  function initMobileDrawer() {
    const menuBtn = document.getElementById('mobileMenuBtn');
    const scrim = document.getElementById('drawerScrim');
    if (menuBtn) {
      menuBtn.addEventListener('click', () => {
        const sidebar = document.getElementById('sidebar');
        const opening = sidebar && !sidebar.classList.contains('is-open');
        if (sidebar) sidebar.classList.toggle('is-open', Boolean(opening));
        if (scrim) scrim.hidden = !opening;
        menuBtn.setAttribute('aria-expanded', String(Boolean(opening)));
      });
    }
    if (scrim) {
      scrim.addEventListener('click', closeMobileDrawer);
    }
  }

  /* ========================================================================
   * 5. Adaptive Thinking Effort Profiles
   * ====================================================================== */

  function renderThinkingPlayground() {
    const grid = document.getElementById('thinkingGrid');
    const detail = document.getElementById('thinkingDetailBox');
    if (!grid || !detail) return;

    grid.innerHTML = THINKING_LEVELS.map(level => {
      const active = level.id === activeThinkingId;
      return `
        <button
          type="button"
          class="thinking-btn ${active ? 'is-active' : ''}"
          role="tab"
          aria-selected="${active}"
          data-thinking-id="${level.id}"
        >
          <img src="${level.logo}" alt="${escapeHtml(level.code)} 状态标识" width="32" height="32" />
          <span class="thinking-code">${level.code} · ${escapeHtml(level.label)}</span>
          <span class="thinking-sub">${escapeHtml(level.roleNote)}</span>
        </button>
      `;
    }).join('');

    const current = THINKING_LEVELS.find(item => item.id === activeThinkingId) || THINKING_LEVELS[2];
    detail.innerHTML = `
      <div class="thinking-detail-avatar">
        <img src="${current.logo}" alt="${escapeHtml(current.code)}" width="36" height="36" />
      </div>
      <div>
        <div style="display: flex; flex-wrap: wrap; align-items: baseline; gap: 10px;">
          <strong style="font-size: 14.5px; color: var(--text-primary);">${current.code} · ${escapeHtml(current.label)}</strong>
          <span class="badge">${escapeHtml(current.roleNote)}</span>
        </div>
        <p class="card-text" style="margin-top: 6px;">${escapeHtml(current.guidance)}</p>
        <div class="thinking-spec-row">
          <span>观测上限：<strong>${escapeHtml(current.maxObs)}</strong></span>
          <span>推理轮次：<strong>${escapeHtml(current.maxTurns)}</strong></span>
          <span>输出预算：<strong>${escapeHtml(current.maxTokens)}</strong></span>
          <span>实现位置：<code>worker/runtime.go</code> · <code>thinkingLevels.ts</code></span>
        </div>
      </div>
    `;
  }

  function initThinkingPreview() {
    const grid = document.getElementById('thinkingGrid');
    if (!grid) return;
    renderThinkingPlayground();
    grid.addEventListener('click', event => {
      const btn = event.target.closest('[data-thinking-id]');
      if (!btn) return;
      activeThinkingId = btn.dataset.thinkingId;
      renderThinkingPlayground();
    });
  }

  /* ========================================================================
   * 6. 24-Tool Inventory & Watchdog States
   * ====================================================================== */

  const RISK_META = {
    read: { label: '只读', cls: 'badge-green' },
    dispatch: { label: '调度', cls: 'badge-blue' },
    guarded: { label: '策略校验', cls: 'badge-gold' },
    approval: { label: '人工审批', cls: 'badge-amber' },
  };

  function renderToolsMatrix() {
    const tbody = document.getElementById('toolsMatrixBody');
    const countBadge = document.getElementById('toolsCountBadge');
    const searchInput = document.getElementById('toolsSearchInput');
    if (!tbody) return;

    const term = (searchInput ? searchInput.value : '').trim().toLowerCase();
    const filtered = TOOLS_24.filter(tool => {
      if (activeToolsRisk !== 'all' && tool.risk !== activeToolsRisk) return false;
      if (!term) return true;
      return [tool.id, tool.label, tool.source, tool.actors, tool.scope, tool.desc, tool.schema, tool.modelBoundary]
        .some(field => field.toLowerCase().includes(term));
    });

    if (countBadge) {
      countBadge.textContent = `显示 ${filtered.length} / ${TOOLS_24.length} 项`;
    }

    if (filtered.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" style="text-align: center; padding: 24px; color: var(--text-muted);">未检索到匹配的工具条目，请调整关键字或风险分级条件。</td></tr>';
      return;
    }

    tbody.innerHTML = filtered.map(tool => {
      const risk = RISK_META[tool.risk] || { label: tool.risk, cls: '' };
      return `
        <tr>
          <td>
            <div><code>${escapeHtml(tool.id)}</code></div>
            <div style="font-size: 12px; color: var(--text-primary); margin-top: 3px;"><strong>${escapeHtml(tool.label)}</strong></div>
          </td>
          <td>
            <div>${escapeHtml(tool.source)}</div>
            <div style="font-size: 11.5px; color: var(--text-muted); margin-top: 2px;"><code>${escapeHtml(tool.scope)}</code></div>
          </td>
          <td><span class="badge ${risk.cls}">${risk.label}</span></td>
          <td>
            <div style="color: var(--text-primary);">${escapeHtml(tool.actors)}</div>
            <div style="font-size: 11.5px; color: var(--text-muted); margin-top: 3px;">${escapeHtml(tool.modelBoundary)}</div>
          </td>
          <td>
            <div style="color: var(--text-secondary); margin-bottom: 4px;">${escapeHtml(tool.desc)}</div>
            <div style="font-size: 11.5px;"><code>${escapeHtml(tool.schema)}</code></div>
          </td>
        </tr>
      `;
    }).join('');
  }

  function renderWatchdogStates() {
    const grid = document.getElementById('watchdogStatesGrid');
    if (!grid) return;
    grid.innerHTML = WATCHDOG_STATES.map(item => `
      <article class="watchdog-card">
        <div class="watchdog-card-top">
          <span class="watchdog-code">${item.code}</span>
          <span class="badge badge-${item.tone}">${escapeHtml(item.label)}</span>
        </div>
        <p class="card-text" style="font-size: 12.5px;">${escapeHtml(item.desc)}</p>
      </article>
    `).join('');
  }

  function initToolsMatrix() {
    renderToolsMatrix();
    renderWatchdogStates();

    const searchInput = document.getElementById('toolsSearchInput');
    if (searchInput) {
      searchInput.addEventListener('input', renderToolsMatrix);
    }

    const filterGroup = document.getElementById('toolsRiskFilter');
    if (filterGroup) {
      filterGroup.addEventListener('click', event => {
        const btn = event.target.closest('[data-risk]');
        if (!btn) return;
        activeToolsRisk = btn.dataset.risk;
        filterGroup.querySelectorAll('.chip-btn').forEach(chip => {
          chip.classList.toggle('is-active', chip === btn);
        });
        renderToolsMatrix();
      });
    }
  }

  /* ========================================================================
   * 7. Benchmark Charts & Raw 20-Sample Table
   * ====================================================================== */

  function initBenchmarkCharts() {
    const barsContainer = document.getElementById('benchSamplesBars');
    const rawBody = document.getElementById('benchRawTableBody');

    if (barsContainer) {
      const ceiling = Math.max(...BENCHMARK_SAMPLES.map(s => s.alertToVerificationMs)) * 1.08;
      barsContainer.innerHTML = BENCHMARK_SAMPLES.map(s => {
        const pct = Math.max(10, Math.round((s.alertToVerificationMs / ceiling) * 100));
        const tip = `Run #${s.run} | 端到端 ${s.alertToVerificationMs.toFixed(2)} ms (分流 ${s.admissionMs} ms, 提案 ${s.proposalMs} ms, 复查 ${s.approvalToVerificationMs} ms) | 144 tok`;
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

  /* ========================================================================
   * 8. Technical Presentation Outline & Review Q&As
   * ====================================================================== */

  function renderPresentationOutline() {
    const timeline = document.getElementById('scriptTimeline');
    if (!timeline) return;
    const steps = PRESENTATION_OUTLINES[activeScriptTab] || PRESENTATION_OUTLINES['3min'];
    timeline.innerHTML = steps.map(step => `
      <article class="outline-item">
        <div class="outline-meta">
          <div class="outline-phase">${escapeHtml(step.phase)}</div>
          <div class="outline-view">${escapeHtml(step.view)}</div>
        </div>
        <div class="outline-body">
          <p class="outline-claim">${escapeHtml(step.claim)}</p>
          <div class="outline-evidence">${escapeHtml(step.evidence)}</div>
        </div>
      </article>
    `).join('');
  }

  function initPresentationOutline() {
    renderPresentationOutline();
    document.querySelectorAll('[data-script-tab]').forEach(btn => {
      btn.addEventListener('click', () => {
        activeScriptTab = btn.dataset.scriptTab;
        document.querySelectorAll('[data-script-tab]').forEach(other => {
          const active = other === btn;
          other.classList.toggle('is-active', active);
          other.setAttribute('aria-selected', String(active));
        });
        renderPresentationOutline();
      });
    });
  }

  function getFilteredQAs() {
    const searchInput = document.getElementById('qaSearchInput');
    const term = (searchInput ? searchInput.value : '').trim().toLowerCase();
    return REVIEW_QA.filter(item => {
      if (activeQaCategory !== 'all' && item.category !== activeQaCategory) return false;
      if (!term) return true;
      return [item.question, item.thesis, item.mechanism, item.tradeoff, item.category, ...item.refs]
        .some(text => text.toLowerCase().includes(term));
    });
  }

  function renderReviewQA(highlightId) {
    const list = document.getElementById('qaList');
    if (!list) return;
    const items = getFilteredQAs();

    if (items.length === 0) {
      list.innerHTML = '<div class="callout is-caution">未检索到符合条件的问答条目，请更换关键词。</div>';
      return;
    }

    list.innerHTML = items.map(item => {
      const isOpen = openQaIds.has(item.id);
      const num = String(REVIEW_QA.indexOf(item) + 1).padStart(2, '0');
      const catBadgeCls = {
        '架构设计': 'badge-blue',
        '安全可控': 'badge-amber',
        '模型与算法': 'badge-green',
        '工程质量': 'badge-gold',
      }[item.category] || '';

      return `
        <article class="qa-card ${isOpen ? 'is-open' : ''} ${highlightId === item.id ? 'is-highlighted' : ''}" id="${item.id}" data-qa-id="${item.id}">
          <button type="button" class="qa-trigger" aria-expanded="${isOpen}" aria-controls="${item.id}-body">
            <span class="qa-num">Q${num}</span>
            <span class="badge ${catBadgeCls}">${escapeHtml(item.category)}</span>
            <span class="qa-question">${escapeHtml(item.question)}</span>
            <svg class="qa-chevron" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m6 9 6 6 6-6"/></svg>
          </button>
          <div class="qa-body" id="${item.id}-body" ${isOpen ? '' : 'hidden'}>
            <div class="qa-thesis">
              <span class="qa-block-label">设计结论 / Design Decision</span>
              ${escapeHtml(item.thesis)}
            </div>
            <div class="qa-mechanism">
              <span class="qa-block-label">机制与源码依据 / Mechanism &amp; Evidence</span>
              ${escapeHtml(item.mechanism)}
            </div>
            <div class="qa-tradeoff">
              <span class="qa-block-label">权衡与适用边界 / Trade-offs &amp; Limitations</span>
              ${escapeHtml(item.tradeoff)}
            </div>
            <div class="qa-refs">
              ${item.refs.map(ref => `<code>${escapeHtml(ref)}</code>`).join('')}
            </div>
          </div>
        </article>
      `;
    }).join('');
  }

  function initReviewQA() {
    renderReviewQA();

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
        const term = searchInput.value.trim();
        if (term) {
          getFilteredQAs().forEach(item => openQaIds.add(item.id));
        }
        renderReviewQA();
      });
    }

    const categoryGroup = document.getElementById('qaCategoryFilter');
    if (categoryGroup) {
      categoryGroup.addEventListener('click', event => {
        const btn = event.target.closest('[data-category]');
        if (!btn) return;
        activeQaCategory = btn.dataset.category;
        categoryGroup.querySelectorAll('.chip-btn').forEach(chip => {
          chip.classList.toggle('is-active', chip === btn);
        });
        renderReviewQA();
      });
    }

    const expandAllBtn = document.getElementById('qaExpandAllBtn');
    const collapseAllBtn = document.getElementById('qaCollapseAllBtn');
    if (expandAllBtn) {
      expandAllBtn.addEventListener('click', () => {
        getFilteredQAs().forEach(item => openQaIds.add(item.id));
        renderReviewQA();
      });
    }
    if (collapseAllBtn) {
      collapseAllBtn.addEventListener('click', () => {
        openQaIds.clear();
        renderReviewQA();
      });
    }
  }

  /* ========================================================================
   * 9. Global Cross-View Search ('/' Shortcut)
   * ====================================================================== */

  function buildSearchIndex() {
    const entries = [];
    const routeTitles = {
      overview: '§1 概览与定位',
      developer: '§2 架构与开发',
      benchmark: '§3 工具与评测',
      defense: '§4 评审与 Q&A',
    };

    for (const route of VALID_ROUTES) {
      for (const sec of PAGE_TOC[route] || []) {
        const dom = document.getElementById(sec.id);
        const rawText = dom ? dom.textContent.replace(/\s+/g, ' ').trim().slice(0, 260) : sec.label;
        entries.push({
          title: sec.label,
          badge: routeTitles[route],
          snippet: rawText,
          route,
          anchorId: sec.id,
          type: 'section',
        });
      }
    }

    for (const tool of TOOLS_24) {
      entries.push({
        title: `${tool.id}（${tool.label}）`,
        badge: `工具 · ${RISK_META[tool.risk].label}`,
        snippet: `${tool.source} · ${tool.desc}`,
        route: 'benchmark',
        anchorId: 'bm-tools',
        toolQuery: tool.id,
        type: 'tool',
      });
    }

    for (const qa of REVIEW_QA) {
      entries.push({
        title: qa.question,
        badge: `评审 Q&A · ${qa.category}`,
        snippet: qa.thesis,
        route: 'defense',
        anchorId: qa.id,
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
    let currentMatches = [];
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
        const toolsInput = document.getElementById('toolsSearchInput');
        if (toolsInput) toolsInput.value = item.toolQuery;
        activeToolsRisk = 'all';
        document.querySelectorAll('#toolsRiskFilter .chip-btn').forEach(btn => {
          btn.classList.toggle('is-active', btn.dataset.risk === 'all');
        });
        renderToolsMatrix();
      } else if (item.type === 'qa') {
        activeQaCategory = 'all';
        document.querySelectorAll('#qaCategoryFilter .chip-btn').forEach(btn => {
          btn.classList.toggle('is-active', btn.dataset.category === 'all');
        });
        const qaSearch = document.getElementById('qaSearchInput');
        if (qaSearch) qaSearch.value = '';
        openQaIds.add(item.qaId);
        renderReviewQA(item.qaId);
      }

      switchRoute(item.route, item.anchorId, true);
    }

    function renderDropdown() {
      const q = input.value.trim().toLowerCase();
      if (!q) {
        closeDropdown();
        return;
      }
      currentMatches = index.filter(entry =>
        entry.title.toLowerCase().includes(q) ||
        entry.snippet.toLowerCase().includes(q) ||
        entry.badge.toLowerCase().includes(q)
      ).slice(0, 12);
      selectedIndex = currentMatches.length > 0 ? 0 : -1;

      if (currentMatches.length === 0) {
        dropdown.innerHTML = '<div class="search-empty">未命中匹配的章节、工具或 Q&amp;A</div>';
      } else {
        dropdown.innerHTML = currentMatches.map((item, i) => `
          <button type="button" class="search-result-item ${i === selectedIndex ? 'is-active' : ''}" data-search-idx="${i}" role="option" aria-selected="${i === selectedIndex}">
            <div class="search-result-top">
              <span class="search-result-title">${escapeHtml(item.title)}</span>
              <span class="search-result-badge">${escapeHtml(item.badge)}</span>
            </div>
            <span class="search-result-snippet">${escapeHtml(item.snippet)}</span>
          </button>
        `).join('');
      }
      dropdown.hidden = false;
    }

    input.addEventListener('input', renderDropdown);
    input.addEventListener('focus', () => {
      if (input.value.trim()) renderDropdown();
    });

    input.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        closeDropdown();
        input.blur();
        return;
      }
      if (dropdown.hidden || currentMatches.length === 0) return;
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        selectedIndex = (selectedIndex + 1) % currentMatches.length;
        dropdown.querySelectorAll('.search-result-item').forEach((el, idx) => {
          el.classList.toggle('is-active', idx === selectedIndex);
        });
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        selectedIndex = (selectedIndex - 1 + currentMatches.length) % currentMatches.length;
        dropdown.querySelectorAll('.search-result-item').forEach((el, idx) => {
          el.classList.toggle('is-active', idx === selectedIndex);
        });
      } else if (event.key === 'Enter' && selectedIndex >= 0) {
        event.preventDefault();
        executeJump(currentMatches[selectedIndex]);
      }
    });

    dropdown.addEventListener('click', event => {
      const btn = event.target.closest('[data-search-idx]');
      if (!btn) return;
      executeJump(currentMatches[Number(btn.dataset.searchIdx)]);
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
   * 10. Code Copy Buttons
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
        }, 1600);
      } catch {
        btn.textContent = '手动复制';
      }
    });
  }

  /* ========================================================================
   * 11. Lightbox Media Viewer
   * ====================================================================== */

  function initLightbox() {
    const modal = document.getElementById('lightboxModal');
    const imgEl = document.getElementById('lightboxImage');
    const captionEl = document.getElementById('lightboxCaption');
    const closeBtn = document.getElementById('lightboxCloseBtn');
    const prevBtn = document.getElementById('lightboxPrevBtn');
    const nextBtn = document.getElementById('lightboxNextBtn');
    if (!modal || !imgEl || !captionEl) return;

    const triggers = Array.from(document.querySelectorAll('.js-lightbox-trigger'));
    lightboxItems = triggers.map(el => {
      const img = el.querySelector('img');
      return {
        src: img ? img.getAttribute('src') : '',
        alt: img ? img.getAttribute('alt') : '',
        caption: el.dataset.caption || (img ? img.getAttribute('alt') : ''),
      };
    }).filter(item => Boolean(item.src));

    function showAt(idx) {
      if (lightboxItems.length === 0) return;
      lightboxIndex = (idx + lightboxItems.length) % lightboxItems.length;
      const item = lightboxItems[lightboxIndex];
      imgEl.src = item.src;
      imgEl.alt = item.alt || item.caption;
      captionEl.textContent = `${item.caption} [${lightboxIndex + 1}/${lightboxItems.length}]`;
      modal.hidden = false;
    }

    function closeLightbox() {
      modal.hidden = true;
      imgEl.src = TRANSPARENT_GIF;
    }

    triggers.forEach((trigger, idx) => {
      trigger.addEventListener('click', () => showAt(idx));
    });

    if (closeBtn) closeBtn.addEventListener('click', closeLightbox);
    if (prevBtn) prevBtn.addEventListener('click', () => showAt(lightboxIndex - 1));
    if (nextBtn) nextBtn.addEventListener('click', () => showAt(lightboxIndex + 1));
    modal.addEventListener('click', event => {
      if (event.target === modal) closeLightbox();
    });

    document.addEventListener('keydown', event => {
      if (modal.hidden) return;
      if (event.key === 'Escape') closeLightbox();
      else if (event.key === 'ArrowLeft') showAt(lightboxIndex - 1);
      else if (event.key === 'ArrowRight') showAt(lightboxIndex + 1);
    });
  }

  /* ========================================================================
   * Bootstrap
   * ====================================================================== */

  document.addEventListener('DOMContentLoaded', () => {
    initNavigation();
    initMobileDrawer();
    initThinkingPreview();
    initToolsMatrix();
    initBenchmarkCharts();
    initPresentationOutline();
    initReviewQA();
    initGlobalSearch();
    initCodeCopy();
    initLightbox();
  });
})();
