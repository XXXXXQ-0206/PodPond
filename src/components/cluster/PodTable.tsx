import { ScrollText } from 'lucide-react';
import type { PodStatus } from '../../types/domain';
import { isPodReady, podStatusLabel } from '../../types/pod';
import { hideSessionIds, podDisplayName } from '../../types/presentation';
import { StatusBadge } from '../shared/StatusBadge';

export function PodTable({ pods, onOpenLogs }: { pods: PodStatus[]; onOpenLogs: (pod: PodStatus) => void }) {
  return (
    <div className="table-wrap"><table className="data-table"><thead><tr><th>实例</th><th>就绪容器</th><th>状态</th><th>重启次数</th><th>镜像</th><th /></tr></thead><tbody>
      {pods.map((pod) => {
        const tone = isPodReady(pod) ? 'healthy' : ['Running', 'Pending', 'ContainerCreating', 'Terminating'].includes(pod.status) ? 'warning' : 'critical';
        const name = podDisplayName(pod, pods);
        return <tr key={pod.name}>
          <td>{name}</td><td className="table-code">{pod.ready}</td>
          <td><StatusBadge tone={tone}>{podStatusLabel(pod.status)}</StatusBadge></td>
          <td className="table-code">{pod.restarts}</td><td className="table-code">{hideSessionIds(pod.image)}</td>
          <td><button className="icon-button table-action" title="查看容器日志" aria-label={`查看 ${name} 日志`}
            onClick={() => onOpenLogs(pod)}><ScrollText size={13} /></button></td>
        </tr>;
      })}
    </tbody></table></div>
  );
}
