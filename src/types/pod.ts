import type { PodStatus } from './domain';

export function isPodReady(pod: PodStatus): boolean {
  const [ready, total] = pod.ready.split('/').map(Number);
  return pod.status === 'Running' && total > 0 && ready === total;
}

const podStates: Record<string, string> = {
  Running: '运行中',
  Pending: '等待调度',
  ContainerCreating: '正在创建容器',
  Terminating: '正在终止',
  Succeeded: '已结束',
  Failed: '运行失败',
  Unknown: '状态未知',
  CrashLoopBackOff: '容器反复崩溃',
  OOMKilled: '内存超限终止',
  ImagePullBackOff: '镜像拉取重试',
  ErrImagePull: '镜像拉取失败',
  Completed: '已完成',
  Error: '发生错误',
};

export function podStatusLabel(status: string) {
  return podStates[status] ?? (/^[a-z]+$/i.test(status) ? '状态待确认' : status);
}
