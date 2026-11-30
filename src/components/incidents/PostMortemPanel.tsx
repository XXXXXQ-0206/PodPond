import { FileDown, FileText, ShieldAlert } from 'lucide-react';
import type { Thread, ThreadStatus } from '../../types/domain';
import { assignedWorkerName, incidentResource, incidentTitle, userFacingText } from '../../types/presentation';
import { Button } from '../shared/Button';
import { MarkdownContent } from '../shared/MarkdownContent';
import { StatusBadge } from '../shared/StatusBadge';
import { toolDisplayName } from '../tools/toolCatalog';
import { reportMarkdownForDisplay } from './reportMarkdown';

function text(value: string) {
  return value.replace(/[\\`*_{}[\]()<>#+.!|~-]/g, '\\$&').replace(/\s+/g, ' ');
}

function draftFor(thread: Thread, relatedThreads: Thread[], workerNames: ReadonlyMap<string, string>) {
  const workerTools = thread.steps.filter(step => step.roleType === 'worker').flatMap(step => step.toolCall ? [step.toolCall.name] : []);
  const proposal = thread.pendingApproval;
  return [
    '# ' + text(incidentTitle(thread)),
    '## 已记录',
    '- 目标 ' + text(incidentResource(thread)) + '。',
    '- ' + text(assignedWorkerName(thread, workerNames)) + ' 已记录 ' + thread.steps.length + ' 个步骤' +
      (relatedThreads.length ? '，含 ' + relatedThreads.length + ' 个关联子任务' : '') + '。',
    ...workerTools.slice(-3).map(name => '- 已收到「' + text(toolDisplayName(name) ?? '只读检查') + '」的结果。'),
    ...(proposal ? ['', '## 待审提案', '- ' + text(userFacingText(proposal.title)), '- 提案依据：' + text(userFacingText(proposal.reason))] : []),
    '',
    '## 待确认',
    thread.status === 'resolved' ? '- 正式复盘等待归档。' : '- 故障根因、验证和恢复结论以最终复盘为准。',
  ].join('\n');
}

function download(thread: Thread, markdown: string, draft: boolean) {
  const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  const name = userFacingText(thread.target + '-' + incidentTitle(thread)).replace(/[\\/:*?"<>|]/g, '-').slice(0, 100);
  anchor.download = name + (draft ? '-复盘草稿.md' : '-复盘.md');
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function PostMortemPanel({ thread, status, relatedThreads, workerNames, onOpenApproval }: {
  thread?: Thread;
  status?: ThreadStatus;
  relatedThreads: Thread[];
  workerNames: ReadonlyMap<string, string>;
  onOpenApproval: (threadId: string, proposalId?: string) => void;
}) {
  const draft = !thread?.postMortem || (status ?? thread.status) !== 'resolved';
  const markdown = thread
    ? reportMarkdownForDisplay(thread.postMortem || draftFor(thread, relatedThreads, workerNames))
    : '';
  const pending = [thread, ...relatedThreads].filter((item): item is Thread => Boolean(item?.pendingApproval));

  return <>
    <div className="pane-heading">
      <span className="trace-role"><FileText size={15} />故障复盘</span>
      {thread && <div className="events-report-select">
        <StatusBadge tone={draft ? 'info' : 'healthy'}>{draft ? (thread.postMortem ? '更新中' : '草稿') : '已归档'}</StatusBadge>
        <Button aria-label={draft ? '下载复盘草稿' : '下载复盘 Markdown'} title={draft ? '下载复盘草稿' : '下载复盘 Markdown'}
          icon={<FileDown size={15} />} onClick={() => download(thread, markdown, draft)} />
      </div>}
    </div>
    {thread ? <div className="events-markdown" key={thread.id}>
      <MarkdownContent source={markdown} variant="report" className="events-markdown-content" />
      {pending.map(item => <Button key={item.id} className="events-approval-link" icon={<ShieldAlert size={14} />}
        onClick={() => onOpenApproval(item.id, item.pendingApproval?.id)}>审阅 {userFacingText(item.pendingApproval?.title ?? '')}</Button>)}
    </div> : <div className="empty-state">选择一项故障查看复盘</div>}
  </>;
}
