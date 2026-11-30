import { DISPLAY_NAMESPACE } from '../../types/presentation';

export type ToolRisk = 'read' | 'dispatch' | 'guarded' | 'high' | 'unknown';

type ToolParameter = 'string' | 'integer' | 'boolean' | 'array' | 'string or array';
export interface ToolDefinition {
  name: string;
  source: 'Router' | 'Kubernetes' | 'Prometheus' | 'Spill' | '策略引擎' | '运行时观测' | '工作区' | '沙箱终端';
  description: string;
  actors: string;
  scope: string;
  risk: ToolRisk;
  schema?: Record<string, ToolParameter>;
}

// Mock tool signatures describe the argument shapes recorded by the console adapter.
export const toolCatalog: ToolDefinition[] = [
  {
    name: 'read_file', source: '工作区', description: '分页读取受控工作区中的部署 YAML、脚本与运维 Runbook 文档（自动屏蔽敏感目录）。',
    actors: 'Router、诊断 Worker、值班人员', scope: '受控工作区', risk: 'read',
    schema: { path: 'string', start_line: 'integer', end_line: 'integer' },
  },
  {
    name: 'write_file', source: '工作区', description: '在受控工作区写入诊断脚本、清单草稿或复盘报告，受目录白名单与策略校验约束。',
    actors: 'Router、变更执行器', scope: '受控工作区', risk: 'guarded',
    schema: { path: 'string', content: 'string', mode: 'string' },
  },
  {
    name: 'edit_file', source: '工作区', description: '按精确锚点块对工作区 YAML 配置或脚本执行局部替换，并输出前后 Diff 预览。',
    actors: 'Router、变更执行器', scope: '受控工作区', risk: 'guarded',
    schema: { path: 'string', target: 'string', replacement: 'string' },
  },
  {
    name: 'list_directory', source: '工作区', description: '列出受控工作区与部署目录的层级结构、文件体积及更新时间。',
    actors: 'Router、诊断 Worker', scope: '受控工作区', risk: 'read',
    schema: { path: 'string', depth: 'integer' },
  },
  {
    name: 'search_files', source: '工作区', description: '跨工作区清单与归档日志按正则表达式或通配符检索关键字及报错模式。',
    actors: 'Router、诊断 Worker', scope: '受控工作区', risk: 'read',
    schema: { pattern: 'string', path: 'string', glob: 'string' },
  },
  {
    name: 'run_sandbox_command', source: '沙箱终端', description: '在隔离只读 Worktree 沙箱内执行限时排查命令，禁止修改线上集群凭证。',
    actors: '隔离 Worker、变更执行器', scope: 'Worktree 沙箱', risk: 'high',
    schema: { command: 'string', cwd: 'string', timeout_ms: 'integer' },
  },
  {
    name: 'read_k8s_manifest', source: 'Kubernetes', description: '读取目标 Deployment、Service、Ingress 或 ConfigMap 的脱敏结构化 YAML 定义。',
    actors: '诊断 Worker', scope: DISPLAY_NAMESPACE, risk: 'read',
    schema: { namespace: 'string', kind: 'string', name: 'string' },
  },
  {
    name: 'preview_dry_run_diff', source: '策略引擎', description: '通过 K8s Server-Side Dry-Run 预览资源变更前后的精确 YAML Diff 差异。',
    actors: 'Router、变更执行器', scope: DISPLAY_NAMESPACE, risk: 'read',
    schema: { namespace: 'string', deployment: 'string', patch: 'string' },
  },
  {
    name: 'read_incident_memory', source: '策略引擎', description: '按告警指纹检索历史相似事故的已验证根因结论、经验条目与排障手册。',
    actors: 'Router、诊断 Worker', scope: '历史事件库', risk: 'read',
    schema: { fingerprint: 'string', top_k: 'integer' },
  },
  {
    name: 'write_postmortem_note', source: 'Spill', description: '将本轮工具观测证据链、审批决策流水与根因总结结构化持久化为复盘文档。',
    actors: 'Router、值班人员', scope: '当前事务', risk: 'guarded',
    schema: { thread_id: 'string', markdown: 'string' },
  },
  {
    name: 'dispatch_worker_thread', source: 'Router', description: '为故障或子任务建立独立上下文，并交给相应的 Worker。',
    actors: 'Router', scope: DISPLAY_NAMESPACE, risk: 'dispatch',
    schema: { thread_id: 'string', worker_id: 'string', namespace: 'string', parent_thread_id: 'string', objective: 'string', target: 'string' },
  },
  {
    name: 'route_followup', source: 'Router', description: '按告警指纹将后续信号交给已有的事务订阅。',
    actors: 'Router、订阅 Worker', scope: '当前事务', risk: 'dispatch', schema: { fingerprint: 'string' },
  },
  {
    name: 'k8s_get_pod_diagnostics', source: 'Kubernetes', description: '读取容器退出原因、重启次数和日志摘要，可附带原始日志引用。',
    actors: 'Worker', scope: DISPLAY_NAMESPACE, risk: 'read',
    schema: { namespace: 'string', pod_name: 'string', mode: 'string', check_topology: 'boolean' },
  },
  {
    name: 'list_pod_readiness', source: 'Kubernetes', description: '读取目标 Deployment 下 Pod 的就绪、重启和镜像状态。',
    actors: '诊断 Worker', scope: DISPLAY_NAMESPACE, risk: 'read', schema: { namespace: 'string', deployment: 'string' },
  },
  {
    name: 'list_k8s_events', source: 'Kubernetes', description: '读取目标 Deployment 与关联 Pod 的调度、探针及容器事件。',
    actors: '诊断 Worker', scope: DISPLAY_NAMESPACE, risk: 'read', schema: { namespace: 'string', deployment: 'string' },
  },
  {
    name: 'tail_pod_logs', source: 'Kubernetes', description: '读取目标 Deployment 下容器的最近日志。',
    actors: '诊断 Worker', scope: DISPLAY_NAMESPACE, risk: 'read', schema: { namespace: 'string', deployment: 'string', tail: 'integer' },
  },
  {
    name: 'query_promql', source: 'Prometheus', description: '查询请求速率、内存变化或 CPU 指标，作为诊断证据。',
    actors: 'Worker、Post-check', scope: `${DISPLAY_NAMESPACE} 相关指标`, risk: 'read',
    schema: { query: 'string', target: 'string', window: 'string', qps_5m: 'string', mem_slope: 'string' },
  },
  {
    name: 'query_spill_log', source: 'Spill', description: '分页读取摘要背后的原始容器日志。',
    actors: 'Worker、值班人员', scope: '当前事务', risk: 'read', schema: { ref_id: 'string', cursor: 'string' },
  },
  {
    name: 'k8s_scale_deployment', source: 'Kubernetes', description: '调整副本数。无状态服务的低危扩容受副本上限约束，恢复有状态依赖需要人工审批。',
    actors: 'Worker', scope: DISPLAY_NAMESPACE, risk: 'guarded',
    schema: { namespace: 'string', deployment: 'string', replicas: 'integer', resource: 'string', proposal_id: 'string' },
  },
  {
    name: 'k8s_rollout_deployment', source: 'Kubernetes', description: '将工作负载回滚到指定镜像。批准对应提案后才执行。',
    actors: 'Worker', scope: DISPLAY_NAMESPACE, risk: 'high',
    schema: { namespace: 'string', deployment: 'string', target_image: 'string', resource: 'string', proposal_id: 'string' },
  },
  {
    name: 'k8s_patch_resources', source: 'Kubernetes', description: '按已批准的提案修改工作负载的资源限制。',
    actors: 'Worker', scope: DISPLAY_NAMESPACE, risk: 'high', schema: { resource: 'string', proposal_id: 'string', memory: 'string' },
  },
  {
    name: 'review_change', source: '策略引擎', description: '在 Worker 生成变更计划后复核目标和容量约束。',
    actors: 'Worker', scope: DISPLAY_NAMESPACE, risk: 'read', schema: { proposal: 'string', target: 'string', memory: 'string' },
  },
  {
    name: 'verify_cluster_health', source: 'Kubernetes', description: '检查目标副本就绪与错误率，确认是否达到恢复条件。',
    actors: 'Post-check', scope: DISPLAY_NAMESPACE, risk: 'read',
    schema: { target: 'string', targets: 'array', expected_ready: 'integer' },
  },
];

const toolLabels: Record<string, string> = {
  dispatch_worker_thread: '分派诊断任务',
  delegate_sre_team: 'SRE 团队协同诊断',
  route_followup: '关联后续告警',
  k8s_get_pod_diagnostics: '检查容器故障',
  list_pod_readiness: 'Pod 就绪检查',
  list_k8s_events: 'Kubernetes 事件',
  tail_pod_logs: '容器日志',
  query_promql: '服务指标',
  query_workload_metrics: '工作负载指标',
  inspect_deployment_rollout: '发布与版本历史',
  inspect_service_endpoints: '服务与后端端点',
  query_spill_log: '读取原始日志',
  k8s_scale_deployment: '调整副本数',
  k8s_rollout_deployment: '回滚工作负载',
  k8s_patch_resources: '调整资源限制',
  recover_redis: '恢复 Redis 副本',
  review_change: '校验变更',
  verify_cluster_health: '验证服务恢复',
  observe_demo_app: '工作负载诊断',
  authorization_policy: '权限分级策略',
  read_file: '读取文件',
  write_file: '写入文件',
  edit_file: '局部编辑文件',
  list_directory: '浏览目录',
  search_files: '检索文件内容',
  read_k8s_manifest: '读取集群 YAML',
  preview_dry_run_diff: '预览 Dry-Run Diff',
  run_sandbox_command: '执行沙箱命令',
  read_incident_memory: '检索历史经验',
  write_postmortem_note: '写入复盘档案',
};

export function toolDisplayName(name: string) {
  return toolLabels[name];
}
