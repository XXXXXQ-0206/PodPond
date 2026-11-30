import { Activity, Boxes, CalendarClock } from 'lucide-react';
import type { K8sEvent, PodStatus, Thread } from '../../types/domain';

export const resourceTabs = [
  { id: 'pods', label: '实例', icon: Boxes },
  { id: 'events', label: '事件', icon: CalendarClock },
  { id: 'metrics', label: '指标', icon: Activity },
] as const;

export type ResourceTab = typeof resourceTabs[number]['id'];
export interface ResourceScope {
  threadId?: string;
}

export function threadPods(pods: PodStatus[], thread?: Thread) {
  const targetNamespace = thread?.namespace ?? pods[0]?.namespace;
  return pods.filter(pod => (!targetNamespace || pod.namespace === targetNamespace) &&
    (!thread || (thread.resourceRefs?.includes(pod.name) ??
      (pod.deployment === thread.target || thread.target === thread.namespace))));
}

export function refersToPodOrDeployment(event: K8sEvent, pods: PodStatus[]) {
  return pods.some(pod => event.object.endsWith('/' + pod.name) || event.object.endsWith('/' + pod.deployment));
}

export function threadEvents(events: K8sEvent[], pods: PodStatus[], thread?: Thread) {
  if (!thread) return events;
  return events.filter(event => event.threadId ? event.threadId === thread.id : refersToPodOrDeployment(event, pods));
}
