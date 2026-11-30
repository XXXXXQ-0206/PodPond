import { CircleAlert, CircleCheck } from 'lucide-react';
import type { K8sEvent } from '../../types/domain';
import { displayTimestamp, sanitizeDisplayText, userFacingText } from '../../types/presentation';

const eventLabels: Record<string, string> = {
  Scheduled: '实例已分配节点',
  SuccessfulCreate: '实例创建成功',
  SuccessfulDelete: '实例已删除',
  Started: '容器已启动',
  Created: '容器已创建',
  Pulling: '正在拉取镜像',
  Pulled: '镜像已就绪',
  ScalingReplicaSet: '已调整副本数',
  Killing: '正在终止容器',
  Unhealthy: '健康检查异常',
  FailedScheduling: '实例调度失败',
  FailedMount: '挂载存储失败',
  Failed: '操作失败',
  BackOff: '容器正在重试',
  OOMKilled: '容器内存超限',
};

export function K8sEventsFeed({ events }: { events: K8sEvent[] }) {
  return <div>{events.map((event) => {
    const Icon = event.type === 'Warning' ? CircleAlert : CircleCheck;
    const label = eventLabels[event.reason] ?? (event.type === 'Warning' ? '集群告警' : '集群事件');
    const object = userFacingText(event.object)
      .replace(/^pod\//i, '').replace(/^deployment\//i, '');
    return <article className="event-row" key={event.id}>
      <span className="event-time mono muted">{displayTimestamp(event.time)}</span>
      <div className="event-body">
        <div className="event-title"><Icon size={12} color={event.type === 'Warning' ? 'var(--warning)' : 'var(--success)'} />
          {label}<span className="muted">{object}</span>
        </div>
        {/\p{Script=Han}/u.test(event.message) && <div className="event-message">{userFacingText(event.message)}</div>}
        <details className="event-message">
          <summary>原始事件</summary>
          <code>{sanitizeDisplayText(event.reason)} · {sanitizeDisplayText(event.object)}</code>
          <div>{sanitizeDisplayText(event.message)}</div>
        </details>
      </div>
    </article>;
  })}</div>;
}
