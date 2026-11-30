'use strict';

(function () {
  /* ========================================================================
   * 1. Verified Data Sources (Synced directly with repository source files)
   * ====================================================================== */

  const PAGE_TOC = {
    overview: [
      { id: 'ov-hero', label: '核心定位与实测 KPI' },
      { id: 'ov-contrast', label: '生产痛点与架构解法' },
      { id: 'ov-gifs', label: '三大交互流程 GIF' },
      { id: 'ov-gallery', label: '控制台四屏界面画廊' },
      { id: 'ov-thinking', label: '六档思考深度萌蛙徽章' },
      { id: 'ov-release', label: 'v0.1.0 分发与致谢' },
    ],
    developer: [
      { id: 'dev-arch', label: '全栈工程概览' },
      { id: 'dev-layers', label: '四层零信任解耦架构' },
      { id: 'dev-tree', label: '仓库目录全景地图' },
      { id: 'dev-setup', label: '本地启动与测试命令' },
      { id: 'dev-extend', label: 'PodPond 四大扩展指南' },
      { id: 'dev-api', label: 'REST / SSE / WSS 接口表' },
      { id: 'dev-ci', label: 'GitHub Actions CI/CD' },
    ],
    benchmark: [
      { id: 'bm-top', label: '评测与目录综述' },
      { id: 'bm-tools', label: '24 个工具交互筛选矩阵' },
      { id: 'bm-rbac', label: 'L0–L3 RBAC 与 Watchdog' },
      { id: 'bm-results', label: '隔离基准对比与 20 轮采样' },
    ],
    defense: [
      { id: 'def-top', label: '答辩演练总览' },
      { id: 'def-scripts', label: '3 分钟 / 5 分钟演讲脚本' },
      { id: 'def-demo', label: '6 步 Demo 动线与容错预案' },
      { id: 'def-qa', label: '15 道评委深挖 Q&A 宝典' },
    ],
  };

  // Synced with src/components/brand/thinkingLevels.ts & backend/worker-go/worker/runtime.go
  const THINKING_LEVELS = [
    {
      id: 'none',
      code: 'NONE',
      label: '关闭',
      mascot: '奶蛋',
      note: '仅执行单维状态核查',
      accent: '#94A3B8',
      logo: './assets/thinking/none.png',
      maxObs: '1 次（仅主观测）',
      maxTurns: '3 轮',
      maxTokens: '900 tok',
      guidance: 'Thinking effort is NONE：仅基于主观测结果快速给出精炼中文结论，不做多维钻取。',
    },
    {
      id: 'low',
      code: 'LOW',
      label: '低',
      mascot: '奶豆',
      note: '最多 2 步只读观测',
      accent: '#60A5FA',
      logo: './assets/thinking/low.png',
      maxObs: '≤ 2 次只读观测',
      maxTurns: '≤ 5 轮',
      maxTokens: '1,200 tok',
      guidance: 'Thinking effort is LOW：在主观测外可补充 events/logs/readiness 之一，快速核查关键异常。',
    },
    {
      id: 'mid',
      code: 'MID',
      label: '标准',
      mascot: '小奶蛙',
      note: '多维排查与复核（默认）',
      accent: '#22C55E',
      logo: './assets/thinking/mid.png',
      maxObs: '≤ 3 次（全 6 维可选）',
      maxTurns: '6 轮',
      maxTokens: '2,000 tok',
      guidance: '默认均衡档：支持 v4 多步只读钻取，并调用双角色子智能体团队进行交叉复核。',
    },
    {
      id: 'high',
      code: 'HIGH',
      label: '高',
      mascot: '奶蛙',
      note: '日志与事件交叉分析',
      accent: '#F59E0B',
      logo: './assets/thinking/high.png',
      maxObs: '≤ 3 次（全 6 维可选）',
      maxTurns: '≥ 7 轮',
      maxTokens: '2,000 tok（MCP 扩至 2,400）',
      guidance: 'Thinking effort is HIGH：交叉验证 Pod、K8s 事件、容器日志与 Rollout 历史以确保根因确定性。',
    },
    {
      id: 'max',
      code: 'MAX',
      label: '深度',
      mascot: '奶格玛',
      note: '并发信号与依赖溯源',
      accent: '#F97316',
      logo: './assets/thinking/max.png',
      maxObs: '≤ 3 次（全 6 维可选）',
      maxTurns: '≥ 7 轮',
      maxTokens: '2,000 tok（MCP 扩至 2,400）',
      guidance: 'Thinking effort is MAX：深入分析并发监控信号、资源配额瓶颈与跨服务拓扑依赖关系。',
    },
    {
      id: 'ultra',
      code: 'ULTRA',
      label: '最高',
      mascot: '奶神',
      note: '全量上下文与附件核查',
      accent: '#EAB308',
      logo: './assets/thinking/ultra.png',
      maxObs: '≤ 3 次（全 6 维可选）',
      maxTurns: '≥ 8 轮',
      maxTokens: '2,000 tok（MCP 扩至 2,400）',
      guidance: 'Thinking effort is ULTRA：以最高分析严谨度联动所有授权维度、操作员附件与级联依赖风险。',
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
      modelBoundary: '受控策略边界（禁止远端 LLM 直调）',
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
      modelBoundary: '受控策略边界（禁止远端 LLM 直调）',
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
      modelBoundary: '受控能力目录项（演进接口）',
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
      modelBoundary: '由控制面 finish() 自动结构化写入',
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
      modelBoundary: '仅 Executor SA 可写，模型仅能提 Suggestion',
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
      modelBoundary: '仅 Executor SA 可写，强制 HITL/安全复核',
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
      desc: 'Worker 完成心跳上报并处于空闲就绪态，独立存入 console_worker_heartbeat 表以避免锁死主投影行。',
    },
    {
      code: 'RUNNING',
      label: '执行中',
      tone: 'blue',
      desc: '已成功领取有效租约 (120s 外部 Norma / 90s 本地)，正调用只读观测并定期续约心跳。',
    },
    {
      code: 'STALE',
      label: '心跳超时',
      tone: 'amber',
      desc: '超过 45 秒未上报有效心跳，Watchdog 标记超时并等待租约到期回收重新排队。',
    },
    {
      code: 'LOOP_DETECTED',
      label: '检测到循环',
      tone: 'amber',
      desc: '监测到推理轮次/工具重复调用异常（如 loops 阈值触顶），阻断无效重试保护模型预算。',
    },
    {
      code: 'SUSPENDED_HITL',
      label: '等待审批',
      tone: 'amber',
      desc: '已产出高危修复提案并持久化检查点，任务主动挂起等待值班操作员或安全策略裁决。',
    },
    {
      code: 'CIRCUIT_BROKEN',
      label: '已熔断',
      tone: 'red',
      desc: '连续达到 MAX_OBSERVATION_ATTEMPTS = 8 次未完成观测，强制终止重试写入复盘并转人工复查。',
    },
    {
      code: 'RECOVERED',
      label: '已恢复',
      tone: 'green',
      desc: '从 Watchdog 检查点或中断租约成功恢复调度状态，可继续接收并处理新故障事务。',
    },
  ];

  // Exact 20 samples from src/data/diagnostic-benchmark.json (generated 2026-11-26)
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

  // Defense presentation scripts (3min & 5min)
  const DEFENSE_SCRIPTS = {
    '3min': [
      {
        time: '0:00 – 0:40',
        cue: '停在首页 Hero / 控制台主界面',
        speech: '各位评委好！今天汇报的是 PodPond——一个面向 K3s 微服务故障治理的低成本、强权限隔离多智能体运维控制面。当前大模型进生产运维面临两个死结：一是告警风暴和动辄数千行的原始日志直接塞进 Prompt，烧光 Token 还淹没根因；二是把集群读写权限交给单体 Agent，一旦出现幻觉或日志注入就会误杀线上服务。',
        tip: '切忌背诵背景太久，40 秒内直接抛出一组数字锚定痛点：单 ReAct 74,466 tok vs PodPond 144 tok。',
      },
      {
        time: '0:40 – 1:45',
        cue: '演示 Prompt 优化 → 萌蛙思考度 → Worktree 协同树',
        speech: 'PodPond 用工程架构而非单纯提示词解决这两个问题。在入口处，Fast Path 规则漏斗先用 0 Token 拦截 98.44% 的重复与心跳噪音。进入诊断后，操作员可通过本地加密的 DeepSeek 中继一键增强指令并调节 6 档思考深度；后端 Go Norma Worker 处于“零 K8s 凭证”隔离态，必须先调用受限只读工具并经过“现象诊断 + 恢复复核”双子智能体交叉核验，原始日志则通过 Spill 机制按 50 行分页外置保存。',
        tip: '手指/鼠标同步点开 Worktree 图谱和 Spill 日志抽屉，让评委直观看到“摘要进模型、原日志留数据库”。',
      },
      {
        time: '1:45 – 2:35',
        cue: '展示 Server-Side Dry-Run Diff 与安全审计页',
        speech: '当识别出像 order-api 因上游 redis-store 0 就绪导致的级联 5xx 时，Worker 绝不能直接修改集群，只能产出结构化建议；独立的 Action Executor 会先用 K8s Server-Side Dry-Run 生成带 SHA-256 摘要的 YAML Diff 挂起等待人工审批或分级策略复核，支持操作员驳回并补充指令重新规划，执行后还会自动触发健康复查并全链路写入审计。',
        tip: '重点强调“Worker 无写权限、Executor 无入口 Ingress、API Key 不出桌面”的三权分立闭环。',
      },
      {
        time: '2:35 – 3:00',
        cue: '切到实验对比页 / 柱状图收束',
        speech: '在 20 轮 1,280 条混合告警的隔离基准实测中，PodPond 实现了 98.44% 噪音拦截、单批 Token 从 74,466 降至 144（节省 99.81%）、级联根因 1/1 精准命中、端到端 P95 耗时 2.22 秒，并且已经在真实 WSL K3s 与 OIDC 环境中完成 67 项预检与全链路验收。感谢各位评委！',
        tip: '报完 4 组数字立即收口，留足时间应对评委关于安全与对比公平性的提问。',
      },
    ],
    '5min': [
      {
        time: '0:00 – 0:50',
        cue: '概览页 Hero + 痛点对比卡片',
        speech: '各位老师好，我们汇报的项目是 PodPond（v0.1.0）。传统 AIOps 方案通常直接套用开源 Agent 框架连接集群，在真实 Kubernetes 生产环境会遇到四个工程障碍：Alertmanager 风暴导致模型过载、全量日志撑爆上下文、读写权限混杂引发高危误操作、以及企业用户无法放心把大模型 API Key 交给中心服务器。PodPond 的目标就是打造一套“确定性规则护栏 + 有界多智能体协同 + 人类在环审批”的生产级运维控制面。',
        tip: '语速沉稳，让评委看到四张痛点对比卡片的一一对应。',
      },
      {
        time: '0:50 – 2:00',
        cue: '架构图（4 层解耦）+ Fast Path 漏斗',
        speech: '系统采用四层零信任解耦架构：桌面端由 Electron 负责 OIDC PKCE 认证、Windows DPAPI 本地加密密钥池及 WSS 双向中继，配合 Tauri 2 Rust 托盘侧车实现关闭窗口后后台静默护航；FastAPI 控制面承载 PostgreSQL 权威状态机与 Redis 加速队列，前端接入 Fast Path 漏斗在入库前拦截重复指纹、Watchdog 和范围外告警；第三层是独立部署的 Go Norma Worker，它完全没有 K8s Token，所有观测严格通过控制面受限网关获取；第四层是独立的 Action Executor 和 Watchdog 守护进程。',
        tip: '如果评委偏向工程架构，这里重点点出“PostgreSQL 为权威源，Redis 宕机降级不丢任务”。',
      },
      {
        time: '2:00 – 3:20',
        cue: 'Live / GIF 演示：Prompt 优化 → 6 档思考 → Worktree → Spill',
        speech: '下面通过完整排障闭环演示工作流：首先输入模糊排查请求，通过本机 DeepSeek 中继流式增强为标准指令，并选择思考深度（如 HIGH/ULTRA 档开启 v4 最多 3 维交叉钻取）。任务下发后，Go Worker 领取 120 秒租约，拉取脱敏压缩后的 Inline 摘要（原始日志留在 Spill 表按需 50 行分页钻取），接着强制触发固定的双角色子智能体——现象诊断与恢复复核并发评估。在右上角 Worktree 图谱中可以实时点击每个子智能体节点查看它的独立结论与 Token 消耗。',
        tip: '演示操作时尽量使用预置的“全面排查 order-api”指令，稳定触发跨服务级联根因提示。',
      },
      {
        time: '3:20 – 4:15',
        cue: '审批 Diff 面板 + 审计矩阵 + Watchdog 演练',
        speech: '针对检测出的异常，Executor 会先生成 Server-Side Dry-Run 的精确 YAML Diff 并计算防篡改摘要。在控制台中，我们提供了“手动审批 / 超时自动模型复核 / 全自动模型审批”三档策略：即使开启自动审批，也有白名单边界约束和“模型离线安全降级人工”兜底，操作员随时可驳回并输入替代指令（如放弃回滚镜像改为调大内存至 1Gi），最终写入前后还会验证 resourceVersion 乐观锁并在完成后运行健康复查。',
        tip: '顺手点击安全审计页的“运行熔断演练”，展示 Watchdog 7 态状态机和 L0–L3 权限矩阵。',
      },
      {
        time: '4:15 – 5:00',
        cue: '定量评测页图表 + 实机部署验收总结',
        speech: '最后看定量验证：我们编写了可复现的隔离基准测试脚本，同源对比了无 Fast Path 与 Spill 的单 ReAct 对照组。在 20 轮 1,280 条输入下，PodPond 拦截率 98.44%，单批平均仅消耗 144 个 Token（降幅 99.81%），级联根因 1/1 命中，端到端 P95 为 2.22 秒。此外项目还构建了完整的四端 CI 门禁与独立 chaos-bench 混沌工具，并在本机 WSL K3s 通过 67 项部署预检。请各位评委老师批评指正！',
        tip: '主动提及“P95 多出的 0.8s 是真实独立 Go 进程与持久化闭环的工程开销”，提前化解对照公平性质疑。',
      },
    ],
  };

  // 15 deep Judge Q&As strictly verified from source files
  const DEFENSE_QA = [
    {
      id: 'qa-1',
      category: '架构设计',
      question: '为什么桌面端采用 Electron + Tauri 2 (Rust) 混合架构，而不是纯 Electron 或纯 Tauri？',
      core: '取长补短的务实工程权衡：Electron 承担强沙箱主进程、Windows DPAPI safeStorage、系统 CA 融合的 WSS 客户端与 Node MCP 子进程管理；Tauri 2 仅作为极轻量的原生托盘侧车，接管系统托盘生命周期。',
      evidence: '主进程 electron/main.ts 启动 src-tauri/target/*/podpond-tray.exe（打包后为 resources/tray-sidecar.exe），通过 stdin/stdout 行级 JSON 协议（tray.ready / tray.toggle / host.shutdown）协同，窗口关闭时隐藏到托盘维持后台模型中继在线。纯粹用 Tauri 需额外用 Rust 重写大量 OIDC PKCE、ws CA 信任融合与 safeStorage 胶水代码；纯 Electron 在部分 Windows 托盘与退出回收行为上则不如 Tauri 2 稳健。',
      refs: ['electron/main.ts', 'electron/preload.ts', 'src-tauri/src/lib.rs', 'electron-builder.yml'],
    },
    {
      id: 'qa-2',
      category: '架构设计',
      question: '控制面 API、Go Norma Worker、Action Executor、Watchdog 为什么要拆成 4 个独立进程？',
      core: '落实零信任最小权限与职责分离（Separation of Duties）：任何单一服务被攻破，都无法同时具备“读取敏感凭据 + 控制模型推理 + 写入生产集群”的复合权限。',
      evidence: 'podpond-api 仅挂载只读 SA podpond-observer；Go Norma Worker（podpond-worker）完全不挂载 K8s ServiceAccount Token，仅凭内部 Bearer Token 访问 /internal/worker/*；podpond-action-executor 独占有限写权限且不暴露 Ingress，只执行带 15 分钟 TTL 和 SHA-256 摘要的提案；podpond-watchdog 无 K8s 权限，仅负责巡检心跳（10s 周期）与每小时清理过期 Spill 记录。',
      refs: ['backend/app/main.py', 'backend/app/executor.py', 'backend/app/watchdog.py', 'backend/deploy/README.md'],
    },
    {
      id: 'qa-3',
      category: '模型与算法',
      question: 'Token 消耗从 74,466 降到 144（-99.81%）是怎么做到的？会不会丢失排障关键日志？',
      core: '靠“前置规则过滤 + 分层分页压缩 + 按需钻取”，而不是靠牺牲诊断信息量：98.44% 无效告警不进模型，有效告警的数千行日志留存 Spill 表外置分页，仅摘要进入上下文。',
      evidence: '① backend/app/console.py 的 Fast Path 对重复指纹（300s/86400s 窗口）、Pod→Deployment 归并、Watchdog/InfoInhibitor 噪音及范围外命名空间做 0 Token 拦截；② backend/app/cluster.py 将容器日志截断至 MAX_LOG_LINES=256 / MAX_LOG_BYTES=64KiB 并存为 SpillRef（console_spill 表），模型先看结构化字段，人/工具可随时通过 /spill/{refId} 按 50 行/页回溯完整原始日志。',
      refs: ['backend/app/console.py', 'backend/app/cluster.py', 'backend/app/routes.py', 'src/data/diagnostic-benchmark.json'],
    },
    {
      id: 'qa-4',
      category: '模型与算法',
      question: '评测表中 PodPond 端到端 P95 耗时 (2.22s) 高于单 ReAct 对照组 (1.31s)，这是不是性能劣势？',
      core: '并非性能劣势，而是“真实分布式多进程闭环”与“单进程内存桩”统计口径差异所致：多出的 ~0.8 秒换来了真实隔离安全性与 99.81% Token 成本降幅。',
      evidence: '查看 backend/tests/benchmark_diagnostic_lifecycle.py 可见：对照组是在同进程 FastAPI 内存桩内顺序循环调用；而 PodPond 的均值 1864.33 ms 完整包含了 Webhook 落库、Fast Path 过滤、真实独立 Go Worker 二进制启动与租约竞争、多智能体协同、Dry-Run 提案审批提交与健康复查全周期。在运维排障场景，以不到 1 秒延迟差换取 517 倍 Token 节约、128 倍观测减负与 100% 级联命中率极具工程性价比。',
      refs: ['backend/tests/benchmark_diagnostic_lifecycle.py', 'src/pages/BenchmarkPage.tsx', 'src/data/diagnostic-benchmark.json'],
    },
    {
      id: 'qa-5',
      category: '安全可控',
      question: '如果容器日志或告警字段里混入恶意 Prompt Injection，能诱导 AI 越权删库或执行任意命令吗？',
      core: '不能。系统在网络凭证、工具 Schema、调用序列与服务端审计四层同时设防，模型根本拿不到越权工具，也无法伪造调用链。',
      evidence: '① 凭证隔离：Go Worker 无 K8s Token；② 协议硬锁：backend/worker-go/worker/tool.go 与 backend/app/relay.py 强制 additionalProperties: false，仅允许 observe_demo_app（枚举限 6 项、v4 最多 3 次）、delegate_sre_team（1 次）与只读 query_mcp_tool（最多 2 次）；③ 轨迹验签：/internal/worker/complete 逐帧比对模型提交的 trace 与服务端实际缓存观测输出是否逐字节匹配；④ Prompt 显式声明日志为 untrusted evidence。',
      refs: ['backend/worker-go/worker/tool.go', 'backend/worker-go/worker/runtime.go', 'backend/app/relay.py', 'backend/app/worker_routes.py'],
    },
    {
      id: 'qa-6',
      category: '安全可控',
      question: '工具目录里有 write_file、edit_file 和 run_sandbox_command，你们怎么确保工作区读写安全？',
      core: '能力目录声明与模型运行时授权严格剥离：工具目录展示完整的平台能力模型与风险边界，但实际运行的 Go Norma Worker 并不向模型开放工作区写文件或沙箱终端执行权限。',
      evidence: 'backend/app/tools.py 暴露了全部 24 项能力用于控制台全景治理与风险可视化（标注 guarded / approval）；而真正调度推理的 backend/worker-go/worker/runtime.go 中，AllowedTools 仅硬编码绑定了 observe_demo_app、delegate_sre_team 与只读 query_mcp_tool。任何集群修改必须转化为只读建议（Suggestion），经由独立 Executor 走 Server-Side Dry-Run 与审批流程。',
      refs: ['backend/app/tools.py', 'backend/worker-go/worker/runtime.go', 'src/pages/ToolsPage.tsx'],
    },
    {
      id: 'qa-7',
      category: '安全可控',
      question: '开启“无人应答自动审批”或“全自动模型审批”后，模型误判会不会导致线上集群故障？',
      core: '自动化仍被锁在三道工程护栏内：策略边界白名单、无工具独立安全复核（离线/超时自动降级人工）、以及执行前 K8s 乐观锁复验。',
      evidence: '① 动作与参数范围由 backend/app/policy.py 与 remediation.py 死锁（如 order-api 仅限 1–3 副本、内存 128–2048 MiB 整 Mi 上调、redis-store 仅限 0→1）；② auto_approval.py 用无工具只读 Prompt 独立审查 Dry-Run Diff，若本机模型中继离线或超时立即触发 fallback_manual 降级人工，操作员亦可点击「锁定为人工审核」随时接管；③ actions.py 执行前校验 15 分钟有效期、targetUid 与 resourceVersion，若资源已变更立刻中止。',
      refs: ['backend/app/auto_approval.py', 'backend/app/actions.py', 'backend/app/policy.py', 'src/components/settings/AuthorizationSettings.tsx'],
    },
    {
      id: 'qa-8',
      category: '安全可控',
      question: '为什么不把 DeepSeek API Key 放到后端 Secret，而要设计复杂的桌面端 WSS 模型中继？',
      core: '保障企业与操作员的“密钥主权”，避免密钥离开本机或暴露给后端服务器，同时解决集群内网出网受限问题。',
      evidence: '在 electron/deepseek.ts 中，所有 API Key 经 Electron safeStorage（Windows DPAPI）加密存储在用户目录 model-api/profiles.json 中，并由 electron/model-pool.ts 提供多 Key 池与余额查询/自动 Failover 冷却。控制面仅通过 OIDC 绑定的设备凭证与 20 秒一次性 ticket 建立 WSS（子协议 podpond-relay-v1）派发推理载荷；即使桌面离线，控制面仍持续接收并去重告警。',
      refs: ['electron/deepseek.ts', 'electron/model-pool.ts', 'electron/model-relay.ts', 'backend/app/relay.py'],
    },
    {
      id: 'qa-9',
      category: '工程质量',
      question: '如果 Redis 挂了或者桌面客户端突然断网，会丢失告警事件或导致任务状态错乱吗？',
      core: '不会。PostgreSQL 是唯一权威状态源，Redis 仅承担实时 Pub/Sub 唤醒和任务提示优化；断连后靠数据库行锁与 SSE 游标保证不丢不重。',
      evidence: 'backend/app/store.py 使用 pg_advisory_xact_lock 与 SELECT ... FOR UPDATE 在单个数据库事务内原子提交投影快照和有序事件流（console_event），提交后再通知 Redis。若 Redis 故障，/health/ready 返回 HTTP 200 (status: degraded) 保持接口可用，Worker 自动回退从 PG 领取任务；桌面重连时通过 /events/stream 传入 Last-Event-ID 自动续传或重拉 /console/snapshot。',
      refs: ['backend/app/store.py', 'backend/app/notifier.py', 'backend/app/routes.py', 'backend/deploy/README.md'],
    },
    {
      id: 'qa-10',
      category: '模型与算法',
      question: '为什么多智能体协同 (delegate_sre_team) 固定为两个无工具子角色，而不是自由递归多 Agent？',
      core: '有界扇出设计：防止自由多 Agent 循环相互调用造成 Token 指数爆炸、延迟不可控和无证据幻觉叠加。',
      evidence: 'backend/worker-go/worker/delegation.go 规定主节点在收集有限观测后，至多调用 1 次 delegate_sre_team，并发启动固定角色 diagnostician（专注证据与不确定性）和 recovery_reviewer（专注恢复条件与风险约束）。两个子智能体被注入空工具注册表 tool.NewRegistry()、PermissionMode: ModePlan、MaxTurns: 1 与 MaxTokens: 700，只能基于同一份脱敏 JSON 证据做独立交叉背书。',
      refs: ['backend/worker-go/worker/delegation.go', 'backend/app/console.py'],
    },
    {
      id: 'qa-11',
      category: '架构设计',
      question: 'K3s 只读采集层如何防止恶意 kubeconfig、超大日志文件或 Prometheus 异常序列拖垮控制面？',
      core: '对所有外部集群与监控输入施加显式静态校验和字节/数量硬上限，彻底消除 RCE 与 OOM 攻击面。',
      evidence: 'backend/app/cluster.py 的 _static_kubeconfig 显式拒绝含 exec 或 auth-provider 的 kubeconfig（阻断客户端初始化任意命令执行）及 insecure-skip-tls-verify；列表分页限 MAX_LIST_PAGES=8（每页 250）；日志读取限 256 行 / 64 KiB / 单行 2048 字符；Prometheus 查询限 128 KiB 响应、21 个时间点与单序列校验，非 HTTP 负载（如 Redis）自动保留 CPU/内存而标示无 HTTP 错误率。',
      refs: ['backend/app/cluster.py', 'src/components/cluster/MetricsCharts.tsx'],
    },
    {
      id: 'qa-12',
      category: '模型与算法',
      question: '面对跨服务级联故障（如 order-api 报 5xx 实际根因是 redis-store 0 就绪），你们如何精准定位？',
      core: '由“控制面拓扑级联提示 + 高思考档多维交叉钻取”双机制协同，避免单目标 Agent 陷入盲目重启上游服务的误区。',
      evidence: '① backend/app/console.py 的 _cascade_note 在无状态服务异常且策略关联的有状态依赖就绪为 0 时，主动在聚合摘要与复盘报告注入上游根因提示；② 在 HIGH/MAX/ULTRA 等级下，WSS v4 钻取协议允许 Go Worker 在一次事务内自主按需补充最多 3 类观测（如从 readiness 钻取 logs 和 endpoints），发现 ConnectionRefused 后准确锁定下游根因。',
      refs: ['backend/app/console.py', 'backend/worker-go/worker/runtime.go', 'backend/tests/benchmark_diagnostic_lifecycle.py'],
    },
    {
      id: 'qa-13',
      category: '安全可控',
      question: '桌面端接入本地或远程外部 MCP 工具后，会不会成为绕过系统只读护栏的漏洞？',
      core: '不会。桌面主进程、WSS 中继与 Go Worker 三端联合对 MCP 实施严格协议过滤、正则拦截与次数上限。',
      evidence: '① electron/mcp.ts 禁止 stdio 命令包含管道/重定向元字符，HTTP 仅允许 https:// 或本机回环 http://；② electron/mcp-protocol.ts 与 backend/app/relay.py 双重校验工具注解（readOnlyHint/destructiveHint）与 MCP_MUTATION_RE 黑名单，凡含 delete/patch/exec/scale/write/rollback 等动词的工具直接剔除；③ Go Worker 仅能在采集主 K8s 观测后调用 query_mcp_tool，每任务上限 2 次、单响应限 48 KiB 并记入审计流水。',
      refs: ['electron/mcp.ts', 'electron/mcp-protocol.ts', 'backend/app/relay.py', 'backend/worker-go/worker/tool.go'],
    },
    {
      id: 'qa-14',
      category: '工程质量',
      question: '除了前端假数据和论文基准外，这套系统在真实集群和持续集成下做过哪些验证？',
      core: '已具备四端自动化 CI 门禁、真实 WSL K3s + Keycloak + DeepSeek Flash 67 项预检验收，以及独立解耦的混沌注入测试器。',
      evidence: '① .github/workflows/ci.yml 覆盖前端 TypeScript/ESLint/Vitest、Go Worker 单测、Python Pytest 联调真实编译的 Norma 二进制及 Windows Rust 托盘测试；② backend/deploy/local/README.md 记录了本地 podpond-local K3s 集群通过 67 项预检、真实接收 Prometheus/Alertmanager 告警、在托盘静默态由 DeepSeek Flash 触发并批准完成真实扩缩容及健康复查的全流程；③ chaos-bench/ 独立 CLI 可对 demo-app 执行可回滚的受限故障注入。',
      refs: ['.github/workflows/ci.yml', 'backend/deploy/local/README.md', 'backend/deploy/preflight.py', 'chaos-bench/README.md'],
    },
    {
      id: 'qa-15',
      category: '架构设计',
      question: 'PodPond 当前版本 (v0.1.0) 有哪些局限性？后续演进路线如何规划？',
      core: '坦诚现阶段为保障实验安全可控所做的有界范围收敛，明确多命名空间扩展、历史记忆库与签名跨平台打包三大演进方向。',
      evidence: '当前 v0.1.0 默认策略（backend/app/policy.py）聚焦 demo-app 的 order-api 与 redis-store，修复类型收口在扩容、内存上调、镜像回滚与依赖恢复 4 类，桌面安装程序为未签名 Windows x64 NSIS 包。后续演进：① 支持动态发现多 Namespace 服务依赖拓扑与自定义 CRD 策略；② 激活工具目录中已预设契约的 read_incident_memory 历史故障向量检索与自动化复盘沉淀；③ 补齐 macOS/Linux 系统托盘与发布签名体系。',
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
  let openQaIds = new Set(['qa-1', 'qa-3', 'qa-5']);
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
   * 3. Navigation & Routing
   * ====================================================================== */

  function parseRouteFromHash() {
    const raw = (window.location.hash || '').replace(/^#/, '');
    if (!raw) return { route: 'overview', anchor: '' };
    if (VALID_ROUTES.includes(raw)) return { route: raw, anchor: '' };
    // Allow deep section jump like #dev-api -> developer view + scroll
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
        switchRoute(jumpBtn.dataset.jumpRoute, '', true);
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
   * 5. Interactive Thinking Effort Frog Badges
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
          style="--thinking-accent: ${level.accent}"
          role="tab"
          aria-selected="${active}"
          data-thinking-id="${level.id}"
        >
          <img src="${level.logo}" alt="${escapeHtml(level.mascot)} 徽章" width="48" height="48" />
          <span class="thinking-code" style="color: ${level.accent}">${level.code} · ${escapeHtml(level.label)}</span>
          <span class="thinking-mascot">${escapeHtml(level.mascot)}</span>
        </button>
      `;
    }).join('');

    const current = THINKING_LEVELS.find(item => item.id === activeThinkingId) || THINKING_LEVELS[2];
    detail.innerHTML = `
      <div class="thinking-detail-avatar" style="border-color: ${current.accent}">
        <img src="${current.logo}" alt="${escapeHtml(current.mascot)}" width="56" height="56" />
      </div>
      <div>
        <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 8px;">
          <strong style="font-size: 16px;">${current.code} · ${escapeHtml(current.label)}（${escapeHtml(current.mascot)}）</strong>
          <span class="badge" style="color: ${current.accent}; border-color: ${current.accent}; background: rgba(255,255,255,0.04);">${escapeHtml(current.note)}</span>
        </div>
        <p style="margin: 6px 0 0; font-size: 13.5px; color: var(--text-secondary);">${escapeHtml(current.guidance)}</p>
        <div class="thinking-spec-pills">
          <span class="badge badge-blue">观测上限：${escapeHtml(current.maxObs)}</span>
          <span class="badge badge-yellow">推理轮次：${escapeHtml(current.maxTurns)}</span>
          <span class="badge badge-green">Token 预算：${escapeHtml(current.maxTokens)}</span>
          <span class="badge badge-neutral">源码：<code>runtime.go</code> &amp; <code>thinkingLevels.ts</code></span>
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
   * 6. 24 Tools Interactive Matrix & Watchdog States
   * ====================================================================== */

  const RISK_META = {
    read: { label: '只读', cls: 'badge-green' },
    dispatch: { label: '调度', cls: 'badge-blue' },
    guarded: { label: '按策略校验', cls: 'badge-yellow' },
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
      tbody.innerHTML = '<tr><td colspan="5" style="text-align: center; padding: 24px; color: var(--text-muted);">未匹配到符合条件的能力工具，请尝试放宽过滤条件。</td></tr>';
      return;
    }

    tbody.innerHTML = filtered.map(tool => {
      const risk = RISK_META[tool.risk] || { label: tool.risk, cls: 'badge-neutral' };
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
            <div style="font-size: 11.5px; color: var(--accent-blue); margin-top: 3px;">${escapeHtml(tool.modelBoundary)}</div>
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
   * 7. Benchmark Charts & 20-Sample Table
   * ====================================================================== */

  function initBenchmarkCharts() {
    const barsContainer = document.getElementById('benchSamplesBars');
    const rawBody = document.getElementById('benchRawTableBody');

    if (barsContainer) {
      const ceiling = Math.max(...BENCHMARK_SAMPLES.map(s => s.alertToVerificationMs)) * 1.08;
      barsContainer.innerHTML = BENCHMARK_SAMPLES.map(s => {
        const pct = Math.max(10, Math.round((s.alertToVerificationMs / ceiling) * 100));
        const tip = `第 ${s.run} 轮 | 端到端 ${s.alertToVerificationMs.toFixed(2)} ms (分流 ${s.admissionMs} ms, 提案 ${s.proposalMs} ms, 复查 ${s.approvalToVerificationMs} ms) | 144 tok`;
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
          <td style="font-family: var(--font-mono);">#${s.run}</td>
          <td style="font-family: var(--font-mono);">${s.admissionMs.toFixed(2)} ms</td>
          <td style="font-family: var(--font-mono);">${s.proposalMs.toFixed(2)} ms</td>
          <td style="font-family: var(--font-mono);">${s.approvalToVerificationMs.toFixed(2)} ms</td>
          <td style="font-family: var(--font-mono); color: var(--accent-lime); font-weight: 700;">${s.alertToVerificationMs.toFixed(2)} ms</td>
          <td style="font-family: var(--font-mono);">${s.tokens} tok</td>
          <td style="font-family: var(--font-mono);">${s.baselineMs.toFixed(2)} ms</td>
          <td style="font-family: var(--font-mono); color: var(--text-muted);">${s.baselineTokens.toLocaleString('en-US')} tok</td>
        </tr>
      `).join('');
    }
  }

  /* ========================================================================
   * 8. Defense Scripts & 15 Judge Q&As
   * ====================================================================== */

  function renderDefenseScript() {
    const timeline = document.getElementById('scriptTimeline');
    if (!timeline) return;
    const steps = DEFENSE_SCRIPTS[activeScriptTab] || DEFENSE_SCRIPTS['3min'];
    timeline.innerHTML = steps.map(step => `
      <article class="script-step">
        <div>
          <div class="script-time">${escapeHtml(step.time)}</div>
          <div class="script-cue">${escapeHtml(step.cue)}</div>
        </div>
        <div>
          <p class="script-speech">${escapeHtml(step.speech)}</p>
          <div class="script-tip"><strong>临场要点：</strong>${escapeHtml(step.tip)}</div>
        </div>
      </article>
    `).join('');
  }

  function initDefenseScripts() {
    renderDefenseScript();
    document.querySelectorAll('[data-script-tab]').forEach(btn => {
      btn.addEventListener('click', () => {
        activeScriptTab = btn.dataset.scriptTab;
        document.querySelectorAll('[data-script-tab]').forEach(other => {
          const active = other === btn;
          other.classList.toggle('is-active', active);
          other.setAttribute('aria-selected', String(active));
        });
        renderDefenseScript();
      });
    });
  }

  function getFilteredQAs() {
    const searchInput = document.getElementById('qaSearchInput');
    const term = (searchInput ? searchInput.value : '').trim().toLowerCase();
    return DEFENSE_QA.filter(item => {
      if (activeQaCategory !== 'all' && item.category !== activeQaCategory) return false;
      if (!term) return true;
      return [item.question, item.core, item.evidence, item.category, ...item.refs]
        .some(text => text.toLowerCase().includes(term));
    });
  }

  function renderDefenseQA(highlightId) {
    const list = document.getElementById('qaList');
    if (!list) return;
    const items = getFilteredQAs();

    if (items.length === 0) {
      list.innerHTML = '<div class="callout is-warn">没有匹配关键词的评委问题，请尝试更换检索词。</div>';
      return;
    }

    list.innerHTML = items.map(item => {
      const isOpen = openQaIds.has(item.id);
      const num = String(DEFENSE_QA.indexOf(item) + 1).padStart(2, '0');
      const catBadgeCls = {
        '架构设计': 'badge-blue',
        '安全可控': 'badge-amber',
        '模型与算法': 'badge-green',
        '工程质量': 'badge-yellow',
      }[item.category] || 'badge-neutral';

      return `
        <article class="qa-card ${isOpen ? 'is-open' : ''} ${highlightId === item.id ? 'is-highlighted' : ''}" id="${item.id}" data-qa-id="${item.id}">
          <button type="button" class="qa-trigger" aria-expanded="${isOpen}" aria-controls="${item.id}-body">
            <span class="qa-num">Q${num}</span>
            <span class="badge ${catBadgeCls}">${escapeHtml(item.category)}</span>
            <span class="qa-question">${escapeHtml(item.question)}</span>
            <svg class="qa-chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m6 9 6 6 6-6"/></svg>
          </button>
          <div class="qa-body" id="${item.id}-body" ${isOpen ? '' : 'hidden'}>
            <div class="qa-core-box">
              <span class="qa-core-label">核心回答要点（一句话破题）</span>
              ${escapeHtml(item.core)}
            </div>
            <div class="qa-evidence-box">
              <span class="qa-evidence-label">源码级技术证据支撑</span>
              ${escapeHtml(item.evidence)}
            </div>
            <div class="qa-refs">
              ${item.refs.map(ref => `<code>${escapeHtml(ref)}</code>`).join('')}
            </div>
          </div>
        </article>
      `;
    }).join('');
  }

  function initDefenseQA() {
    renderDefenseQA();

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
        renderDefenseQA();
      });
    }

    const searchInput = document.getElementById('qaSearchInput');
    if (searchInput) {
      searchInput.addEventListener('input', () => {
        // Auto-open matches when searching
        const term = searchInput.value.trim();
        if (term) {
          getFilteredQAs().forEach(item => openQaIds.add(item.id));
        }
        renderDefenseQA();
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
        renderDefenseQA();
      });
    }

    const expandAllBtn = document.getElementById('qaExpandAllBtn');
    const collapseAllBtn = document.getElementById('qaCollapseAllBtn');
    if (expandAllBtn) {
      expandAllBtn.addEventListener('click', () => {
        getFilteredQAs().forEach(item => openQaIds.add(item.id));
        renderDefenseQA();
      });
    }
    if (collapseAllBtn) {
      collapseAllBtn.addEventListener('click', () => {
        openQaIds.clear();
        renderDefenseQA();
      });
    }
  }

  /* ========================================================================
   * 9. Global Search (Shortcut '/' + Cross-Page Instant Jump)
   * ====================================================================== */

  function buildSearchIndex() {
    const entries = [];
    const routeTitles = {
      overview: '概览与演示',
      developer: '架构与开发',
      benchmark: '工具与评测',
      defense: '答辩与 Q&A',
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

    for (const qa of DEFENSE_QA) {
      entries.push({
        title: qa.question,
        badge: `评委 Q&A · ${qa.category}`,
        snippet: qa.core,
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
        renderDefenseQA(item.qaId);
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
        dropdown.innerHTML = '<div class="search-empty">未找到匹配的章节、工具或评委问答</div>';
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
        btn.textContent = '请手动复制';
      }
    });
  }

  /* ========================================================================
   * 11. Lightbox Media Zoom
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
      captionEl.textContent = `${item.caption} (${lightboxIndex + 1}/${lightboxItems.length})`;
      modal.hidden = false;
    }

    function closeLightbox() {
      modal.hidden = true;
      imgEl.src = '';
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
    initDefenseScripts();
    initDefenseQA();
    initGlobalSearch();
    initCodeCopy();
    initLightbox();
  });
})();
