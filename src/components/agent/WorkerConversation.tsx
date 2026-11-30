import { ExternalLink, ShieldAlert } from 'lucide-react';
import type { AgentTeamMember, Thread } from '../../types/domain';
import { agentDisplayName, assignedWorkerName, hideSessionIds, incidentOption, incidentResource, incidentTitle, userFacingText } from '../../types/presentation';
import { avatarStateFor, workerAvatarRole } from '../brand/avatarRoles';
import { RoleAvatar } from '../brand/RoleAvatar';
import { AgentStepTimeline, AgentTeamCollapseList } from '../incidents/AgentStream';
import type { AgentTimelineStreamEntry } from '../incidents/agentStreamModel';
import { ModelDiagnosis } from '../incidents/ModelDiagnosis';
import { Button } from '../shared/Button';
import { MarkdownContent } from '../shared/MarkdownContent';
import type { RouterLocation } from './RouterConversation';
import { useConsole } from '../../state/ConsoleContext';

const agentStateLabels = {
  queued: '排队中',
  running: '执行中',
  completed: '已完成',
  failed: '未完成',
} as const;

export function WorkerConversation({ thread, assignments, workerNames, selectedAgent, onSelect, onOpenSpill, onOpenIncident, onOpenTool, onLocate }: {
  thread: Thread;
  assignments: Thread[];
  workerNames: ReadonlyMap<string, string>;
  selectedAgent?: AgentTeamMember;
  onSelect: (id: string) => void;
  onOpenSpill: (id: string) => void;
  onOpenIncident: (id: string) => void;
  onOpenTool: (name: string) => void;
  onLocate: (location: RouterLocation) => void;
}) {
  const { isMock } = useConsole();
  const objective = thread.objective ?? thread.diagnostic?.objective;
  const stepEntries: AgentTimelineStreamEntry[] = thread.steps.map((step, index) => ({
    key: step.id,
    time: index,
    owner: thread,
    step,
  }));
  const otherMembers = selectedAgent && thread.agentTeam
    ? thread.agentTeam.filter(member => member.id !== selectedAgent.id)
    : thread.agentTeam ?? [];

  return <div className="worker-conversation">
    <header className="worker-conversation-header">
      <div className="worker-identity">
        {!selectedAgent && <RoleAvatar role={workerAvatarRole(thread.workerId)}
          state={avatarStateFor(thread.status)} size={26} />}
        {selectedAgent && <RoleAvatar role={selectedAgent.role}
          state={selectedAgent.status === 'running' ? 'thinking' : selectedAgent.status === 'failed' ? 'alert' : 'idle'} size={26} />}
        <div>
          <h2>{selectedAgent ? `${agentDisplayName(selectedAgent.role)} · ${incidentTitle(thread)}` : incidentTitle(thread)}</h2>
          <p className="muted"><code>{incidentResource(thread)}</code> · {assignedWorkerName(thread, workerNames)}</p>
        </div>
      </div>
      {assignments.length > 1 && <label className="worker-assignment"><span>事务上下文</span>
        <select value={thread.id} aria-label="诊断事务上下文" onChange={event => onSelect(event.target.value)}>
          {assignments.map(item => <option key={item.id} value={item.id}>{incidentOption(item)}</option>)}
        </select>
      </label>}
      <Button icon={<ExternalLink size={13} />} onClick={() => onOpenIncident(thread.id)}>故障档案</Button>
    </header>

    <div className="worker-conversation-flow">
      <div className="ag-stream">
        {objective && (
          <div className="ag-prompt" aria-label="分派任务指令">
            <div className="ag-prompt__bubble">
              <MarkdownContent source={userFacingText(objective, '检查当前工作负载。')} variant="compact" />
            </div>
          </div>
        )}

        {thread.pendingApproval && (
          <div>
            <Button variant="secondary" icon={<ShieldAlert size={14} />}
              onClick={() => onLocate({ threadId: thread.id, proposalId: thread.pendingApproval?.id })}>
              前往 Router 审批 · {userFacingText(thread.pendingApproval.title, '工作负载变更')}
            </Button>
          </div>
        )}

        {selectedAgent && (
          <section className="ag-turn" aria-label={`${agentDisplayName(selectedAgent.role)}工作结果`}>
            <div className="ag-assistant__actor">
              <RoleAvatar
                role={selectedAgent.role}
                state={selectedAgent.status === 'running' ? 'thinking' : selectedAgent.status === 'failed' ? 'alert' : 'idle'}
                size={18}
              />
              <span>{agentDisplayName(selectedAgent.role)}</span>
              {typeof selectedAgent.totalTokens === 'number' && selectedAgent.totalTokens > 0 && (
                <span className="ag-assistant__stats">· {selectedAgent.totalTokens.toLocaleString('zh-CN')} tok</span>
              )}
              <span className="ag-team-member__status" data-status={selectedAgent.status}>
                {agentStateLabels[selectedAgent.status]}
              </span>
            </div>
            {selectedAgent.summary ? (
              <div className="ag-response">
                <MarkdownContent
                  source={hideSessionIds(userFacingText(selectedAgent.summary)).replaceAll(selectedAgent.id, '子智能体')}
                  variant="compact"
                />
              </div>
            ) : (
              <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
                {selectedAgent.status === 'running' ? '正在整理工作结果…' : '等待工作结果'}
              </p>
            )}
          </section>
        )}

        <AgentStepTimeline
          entries={stepEntries}
          rootThreadId={thread.id}
          workerNames={workerNames}
          threadRunning={thread.status === 'running'}
          onOpenSpill={onOpenSpill}
          onOpenTool={onOpenTool}
        >
          {!thread.steps.length && (
            <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>等待诊断结果</p>
          )}
          {thread.status === 'running' && (
            <p role="status" className="muted" style={{ margin: 0, fontSize: 12 }}>正在接收诊断进展…</p>
          )}
        </AgentStepTimeline>

        {!selectedAgent && otherMembers.length > 0 && (
          <AgentTeamCollapseList members={otherMembers} />
        )}

        {(isMock || Boolean(window.modelApi)) && <ModelDiagnosis key={thread.id} thread={thread} />}
      </div>
    </div>
  </div>;
}
