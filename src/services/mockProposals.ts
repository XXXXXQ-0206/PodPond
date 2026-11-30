import type { ApprovalDiff, DiffLine } from '../types/domain';
import { initialSnapshot } from './mockData';

export function rollback(id: string): ApprovalDiff {
  return { ...structuredClone(initialSnapshot.threads[0].pendingApproval!), id };
}

export function memoryPatch(id: string, instruction: string, memory: string, reason?: string): ApprovalDiff {
  const base = rollback(id);
  const yamlDiff: DiffLine[] = base.yamlDiff.filter(line => line.kind === 'context' && !line.text.includes('memory:'));
  yamlDiff.splice(10, 0, { kind: 'context', text: '        image: registry.local/order-api:v2.1-leak' });
  yamlDiff.push({ kind: 'delete', text: '            memory: "512Mi"' }, { kind: 'add', text: '            memory: "' + memory + '"' });
  return { ...base, yamlDiff, resolutionType: 'patch_limit', toolName: 'k8s_patch_resources', memoryLimit: memory,
    title: '临时调整内存上限（512Mi → ' + memory + '）',
    reason: reason ?? ('人工指令「' + instruction + '」。保留当前镜像，调整上限后复查就绪状态与内存水位。') };
}

export function redisRestore(id: string): ApprovalDiff {
  const context = ['apiVersion: apps/v1', 'kind: Deployment', 'metadata:', '  name: redis-store', '  namespace: demo-app', 'spec:'];
  return { id, title: '恢复 redis-store 副本', toolName: 'k8s_scale_deployment', resolutionType: 'restore_redis',
    targetResource: 'deployment/redis-store · demo-app', riskLevel: 'HIGH_RISK',
    reason: 'Redis 服务没有可用端点，业务日志记录连接拒绝。恢复有状态依赖须经人工批准。',
    yamlDiff: [...context.map(text => ({ kind: 'context' as const, text })), { kind: 'delete', text: '  replicas: 0' }, { kind: 'add', text: '  replicas: 1' }] };
}

export function scalePreview(id: string, current: number, replicas: 2 | 3): ApprovalDiff {
  return { id, title: `将 order-api 扩容到 ${replicas} 个副本`, toolName: 'k8s_scale_deployment',
    resolutionType: 'scale', targetResource: 'deployment/order-api', riskLevel: 'HIGH_RISK', replicas,
    reason: '预览稳定版本的副本数变更，批准后检查新增副本的就绪状态。',
    yamlDiff: [{ kind: 'context', text: 'spec:' }, { kind: 'delete', text: `  replicas: ${current}` },
      { kind: 'add', text: `  replicas: ${replicas}` }] };
}

export function memoryMi(quantity: string) {
  return parseFloat(quantity) * (quantity.endsWith('Gi') ? 1024 : 1);
}

export function replan(id: string, original: ApprovalDiff, instruction: string, currentReplicas = 1): ApprovalDiff {
  if (!instruction.trim()) throw new Error('请输入运维指令。');
  if (original.resolutionType === 'restore_redis') {
    const clauses = instruction.split(/[，,；;。]/);
    if (clauses.some(clause => /恢复|拉起|启动|重启|restore/i.test(clause) && !/不|禁止|别/.test(clause))) return { ...redisRestore(id), reason: instruction + '；复查端点和上游错误率。' };
    throw new Error('当前模拟器支持「检查端点后恢复 Redis」。请输入具体恢复指令。');
  }
  const quantity = [...instruction.matchAll(/(\d+(?:\.\d+)?)\s*(Gi|Mi)(?:B)?/gi)].at(-1);
  if (quantity) {
    const memory = Number(quantity[1]) + (quantity[2].toLowerCase() === 'gi' ? 'Gi' : 'Mi');
    if (memoryMi(memory) <= 512 || memoryMi(memory) > 4096) throw new Error('本次扩容需高于 512Mi，且不超过节点可用的 4Gi。');
    return memoryPatch(id, instruction, memory);
  }
  const scaleMatch = instruction.match(/(?:到|至|为|扩至|扩到|调到|调至|改为)\s*([23二两三])\s*个?\s*副本/i);
  if (scaleMatch && !/不|禁止|不要/.test(instruction)) {
    const replicas: 2 | 3 = /[3三]/.test(scaleMatch[1]) ? 3 : 2;
    return { ...scalePreview(id, Math.max(1, currentReplicas), replicas), reason: instruction };
  }
  if (/回滚|rollback/i.test(instruction) && !/不|禁止|不要/.test(instruction)) return { ...rollback(id), reason: instruction };
  if (original.resolutionType === 'scale') throw new Error('请在补充指令中指定 2 或 3 个副本，或要求调整内存/回滚镜像。');
  throw new Error('请输入目标内存上限（例如 1Gi、768Mi），或明确要求回滚镜像。');
}

