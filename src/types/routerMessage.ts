export const ROUTER_MESSAGE_LIMIT = 2000;

export const ROUTER_FOLLOW_UP_ERROR = '无法确定要跟进的事务，请在消息中指明工作负载或会话 ID。';
export const ROUTER_WORKLOAD_LIMIT_ERROR = '一次最多可分派 8 个工作负载，请拆成两条消息。';
export const routerClarifications = new Set([
  ROUTER_FOLLOW_UP_ERROR, ROUTER_WORKLOAD_LIMIT_ERROR,
  '没能定位要检查的工作负载，请确认名称。',
  '还需要知道要检查哪个服务，以及你想查看什么。',
  '一次最多可分派 8 项检查，请拆成两条消息。',
  '要准备变更方案，请说明目标和变更内容。执行前需要在对话中审批。',
  '扩容预览需要明确指定 2 或 3 个副本。',
  '扩容预览目前支持 order-api，请先完成并定位该服务的诊断事务。',
  '内存上限预览需要明确指定 128 至 2048 MiB 之间的整数（如 768Mi 或 1Gi）。',
  '内存调整预览目前支持 order-api，请先完成并定位该服务的诊断事务。',
  '镜像回滚预览目前支持 order-api，请先完成并定位该服务的诊断事务。',
  'Redis 恢复预览目前支持 redis-store，请先完成并定位该服务的诊断事务。',
  '请在对话中的审批卡片确认变更。',
]);
const routerPreviewErrors = new Set([
  '当前环境未启用变更审批。',
  '当前环境未启用该类变更审批。',
  '暂时无法生成扩容预览，请稍后重试。',
  '暂时无法生成变更预览，请稍后重试。',
  '当前事务无法生成扩容预览，请检查已有审批和副本状态。',
  '当前事务或工作负载状态无法生成该变更预览，请核对已有审批、副本数或版本历史。',
]);

export function routerMessageError(payload: unknown): string | undefined {
  if (typeof payload !== 'object' || payload === null || !('detail' in payload)) return undefined;
  const { detail } = payload;
  if (typeof detail === 'string' && (routerClarifications.has(detail) || routerPreviewErrors.has(detail))) return detail;
}
