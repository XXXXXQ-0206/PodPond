import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type FormEvent } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  Clock,
  ExternalLink,
  FileCode2,
  FileText,
  GitBranch,
  Image as ImageIcon,
  LoaderCircle,
  Settings2,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { useConsole } from '../../state/ConsoleContext';
import type { AuthorizationMode, RelayModelOption, RemediationRequest, RouterTimelineItem, SessionHistory, ThinkingLevel, Thread } from '../../types/domain';
import {
  assignedWorkerName, displayTimestamp, getThreadStatusPresentation, incidentOption, incidentTitle, observationLabels, sessionLookupIntent,
  threadDisplayStatus, userFacingText, workerName,
} from '../../types/presentation';
import { ROUTER_MESSAGE_LIMIT, routerClarifications } from '../../types/routerMessage';
import { RoleAvatar } from '../brand/RoleAvatar';
import { ThinkingLogo } from '../brand/ThinkingLogo';
import { DEFAULT_MODEL_ID, mergeModelCatalog, setPreferredModel, usePreferredModel } from '../brand/modelPreference';
import { buildOptimizerRequest, cleanOptimizedPromptOutput, cleanPartialOptimizedPromptOutput, useOptimizerSettings } from '../brand/promptOptimizer';
import { setThinkingLevel, useThinkingLevel } from '../brand/thinkingPreference';
import { ModelEffortPicker } from './ModelEffortPicker';
import { ApprovalDiffPanel } from '../incidents/ApprovalDiffPanel';
import {
  AgentActivityGroup,
  AgentTeamCollapseList,
  AgentThoughtBlock,
} from '../incidents/AgentStream';
import {
  extractStepActivities,
  type NormalizedActivity,
} from '../incidents/agentStreamModel';
import { Button } from '../shared/Button';
import { MarkdownContent } from '../shared/MarkdownContent';
import { StatusBadge } from '../shared/StatusBadge';
import {
  type DraftAttachment,
  MAX_ATTACHMENTS,
  formatAttachmentSize,
  inferTargetFromAttachments,
  readFilesAsDraftAttachments,
} from './routerAttachments';

export interface RouterLocation {
  threadId: string;
  proposalId?: string;
}

interface Props {
  location: RouterLocation | null;
  scope?: Thread;
  onScope: (threadId: string) => void;
  onOpenWorker: (threadId: string) => void;
  onOpenIncident: (threadId: string) => void;
  onOpenSession: (history: SessionHistory) => void;
  workerNames: ReadonlyMap<string, string>;
}

type ComposerMenu = 'model' | 'policy' | null;

const emptyTimeline: RouterTimelineItem[] = [];
const quickPrompts = [
  '全面排查 order-api',
  '检查 order-api 的日志和近期事件',
  '查看 redis-store 状态与端点',
  '为 order-api 准备扩容到 2 个副本的方案',
];

const slashCommands = [
  { id: 'diagnose', command: '/diagnose', title: '全面排查服务', prompt: '全面排查 order-api', keywords: ['排查', 'order', 'check', 'diagnose'] },
  { id: 'logs', command: '/logs', title: '查看日志与事件', prompt: '检查 order-api 的日志和近期事件', keywords: ['日志', '事件', 'logs', 'events'] },
  { id: 'redis', command: '/redis', title: '检查 Redis 链路', prompt: '查看 redis-store 状态与端点', keywords: ['redis', 'store', '端点', 'cache'] },
  { id: 'scale', command: '/scale', title: '准备副本扩容方案', prompt: '为 order-api 准备扩容到 2 个副本的方案', keywords: ['扩容', '副本', 'scale', 'replicas'] },
] as const;

const permissionChoices: Array<{
  mode: AuthorizationMode;
  shortLabel: string;
  title: string;
  desc: string;
}> = [
  { mode: 'manual', shortLabel: '手动审批', title: '手动审批', desc: '高危变更挂起等待人工批准' },
  { mode: 'timeout_auto', shortLabel: '超时自动', title: '无人应答自动审批', desc: '超时后交由在线模型安全复核' },
  { mode: 'full_auto', shortLabel: '全自动', title: '全自动模型审批', desc: 'Dry-Run 后立即交由模型复核执行' },
];
const timeoutPresets = [15, 30, 60, 180] as const;
type ProposalInput = RemediationRequest | { kind: 'scale'; replicas: 2 | 3 };

function permissionLabel(mode: AuthorizationMode, timeoutSeconds: number): string {
  if (mode === 'manual') return '手动审批';
  if (mode === 'timeout_auto') return `超时 ${timeoutSeconds}s`;
  return '全自动';
}

function PermissionIcon({ mode, size = 16 }: { mode: AuthorizationMode; size?: number }) {
  if (mode === 'manual') return <ShieldCheck size={size} />;
  if (mode === 'timeout_auto') return <Clock size={size} />;
  return <Bot size={size} />;
}

function CodexPlusLg({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="currentColor" aria-hidden="true" focusable="false">
      <path d="M10.0005 2.66846C10.3675 2.66872 10.6655 2.96639 10.6655 3.3335V9.33545H16.6665C17.0338 9.33545 17.3315 9.63322 17.3315 10.0005C17.3313 10.3675 17.0336 10.6655 16.6665 10.6655H10.6655V16.6665C10.6655 17.0336 10.3675 17.3313 10.0005 17.3315C9.63322 17.3315 9.33545 17.0338 9.33545 16.6665V10.6655H3.3335C2.96639 10.6655 2.66872 10.3675 2.66846 10.0005C2.66846 9.63322 2.96623 9.33545 3.3335 9.33545H9.33545V3.3335C9.33545 2.96623 9.63322 2.66846 10.0005 2.66846Z" />
    </svg>
  );
}

function CodexPermissions({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="currentColor" aria-hidden="true" focusable="false">
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M9.06543 1.95123C9.66107 1.69076 10.3389 1.69071 10.9346 1.95123L15.9346 4.13873C16.7832 4.51008 17.3311 5.34917 17.3311 6.27545V10.5528C17.3309 14.6017 14.0489 17.8847 10 17.8848C5.95108 17.8846 2.66813 14.6017 2.66797 10.5528V6.27545C2.66797 5.34924 3.21695 4.51012 4.06543 4.13873L9.06543 1.95123ZM10.4014 3.16998C10.1456 3.05814 9.85444 3.05819 9.59863 3.16998L4.59863 5.35748C4.23427 5.51708 3.99805 5.87764 3.99805 6.27545V10.5528C3.99821 13.8671 6.68563 16.5546 10 16.5547C13.3144 16.5546 16.0008 13.8671 16.001 10.5528V6.27545C16.001 5.87756 15.7658 5.51703 15.4014 5.35748L10.4014 3.16998Z"
      />
      <path d="M10.8883 13.1116C10.8883 13.6025 10.4903 14.0005 9.99936 14.0005C9.50844 14.0005 9.11047 13.6025 9.11047 13.1116C9.11047 12.6207 9.50844 12.2227 9.99936 12.2227C10.4903 12.2227 10.8883 12.6207 10.8883 13.1116Z" />
      <path d="M10.5169 10.8949L11.1135 7.31519C11.2283 6.62672 10.6974 6 9.99941 6C9.30145 6 8.77053 6.62672 8.88528 7.31519L9.4819 10.8949C9.52406 11.1479 9.74294 11.3333 9.99941 11.3333C10.2559 11.3333 10.4748 11.1479 10.5169 10.8949Z" />
    </svg>
  );
}

function CodexChevronDown({ size = 15, className }: { size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" focusable="false">
      <path d="M11.6289 6.29537C11.8339 6.09035 12.166 6.09035 12.3711 6.29537C12.5761 6.5004 12.5761 6.83253 12.3711 7.03756L8.60641 10.8022C8.27129 11.1369 7.72863 11.1369 7.39352 10.8022L3.62887 7.03756C3.42384 6.83253 3.42384 6.5004 3.62887 6.29537C3.83389 6.09035 4.16603 6.09035 4.37105 6.29537L7.99996 9.92428L11.6289 6.29537Z" />
    </svg>
  );
}

function CodexSend({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="currentColor" aria-hidden="true" focusable="false">
      <path d="M9.33467 16.6663V4.93978L4.6374 9.63704L4.1667 9.16634L3.69599 8.69661L9.52998 2.86263L9.63447 2.77767C9.8925 2.60753 10.2433 2.63564 10.4704 2.86263L16.3034 8.69661L16.3884 8.80111C16.5588 9.05922 16.5306 9.40982 16.3034 9.63704C16.0762 9.86414 15.7255 9.89242 15.4675 9.722L15.363 9.63704L10.6647 4.9388V16.6663C10.6647 17.0336 10.367 17.3314 9.99971 17.3314C9.63259 17.3312 9.33467 17.0335 9.33467 16.6663ZM4.6374 9.63704C4.3777 9.89674 3.95569 9.89674 3.69599 9.63704C3.43657 9.37744 3.43668 8.95628 3.69599 8.69661L4.6374 9.63704Z" />
    </svg>
  );
}

function SparklesOptimizeIcon() {
  return (
    <svg className="dsh-pfm-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 3l1.2 3.3L16.5 7.5l-3.3 1.2L12 12l-1.2-3.3-3.3-1.2 3.3-1.2L12 3z" />
      <path d="M18.5 13l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2z" />
      <path d="M5.5 14l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7.7-1.8z" />
    </svg>
  );
}

function ProposalForm({ orderApi, scale, remediation, disabled, onPreview }: {
  orderApi: boolean;
  scale: boolean;
  remediation: boolean;
  disabled: boolean;
  onPreview: (action: ProposalInput) => void;
}) {
  const [kind, setKind] = useState<ProposalInput['kind']>(scale ? 'scale' : orderApi ? 'increase_memory_limit' : 'recover_redis');
  if (!scale && !remediation) return null;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    if (kind === 'scale') onPreview({ kind, replicas: fields.get('replicas') === '3' ? 3 : 2 });
    else if (kind === 'increase_memory_limit') onPreview({ kind, memoryMiB: Number(fields.get('memory')) });
    else onPreview({ kind });
  }

  return <form className="router-message-actions router-proposal-form" onSubmit={submit}>
    <select aria-label="修复操作" value={kind} disabled={disabled} onChange={event => setKind(event.target.value as ProposalInput['kind'])}>
      {scale && <option value="scale">增加副本</option>}
      {remediation && (orderApi ? <>
        <option value="increase_memory_limit">提高内存上限</option>
        <option value="rollback_image">回滚到上一镜像</option>
      </> : <option value="recover_redis">恢复 Redis 副本</option>)}
    </select>
    {kind === 'scale' && <select name="replicas" aria-label="扩容副本数" disabled={disabled}>
      <option value="2">2 个副本</option><option value="3">3 个副本</option>
    </select>}
    {kind === 'increase_memory_limit' && <label className="router-proposal-memory">
      <input name="memory" type="number" aria-label="目标内存上限（MiB）" min={128} max={2048} step={1} defaultValue={1024} required disabled={disabled} /> MiB
    </label>}
    <Button type="submit" disabled={disabled}>预览提案</Button>
  </form>;
}

export function RouterConversation({ location, scope, onScope, onOpenWorker, onOpenIncident, onOpenSession, workerNames }: Props) {
  const {
    state, api, approve, rejectAndReplan, holdApproval, connection, availability, isMock,
    controlPlane, setPage, setSettingsGroup, setAuthorizationPolicy,
  } = useConsole();
  const timeline = state.snapshot.routerTimeline ?? emptyTimeline;
  const savedPolicy = state.snapshot.authorizationPolicy ?? { mode: 'manual' as AuthorizationMode, timeoutSeconds: 60 };
  const thinkingLevel = useThinkingLevel();
  const activeModel = usePreferredModel(availability?.activeModel || DEFAULT_MODEL_ID);
  const [localProfileModels, setLocalProfileModels] = useState<RelayModelOption[]>([]);
  const [localActiveModel, setLocalActiveModel] = useState<string | null>(null);

  useEffect(() => {
    const modelApi = window.modelApi;
    if (!modelApi?.list) return;
    let disposed = false;
    void modelApi.list().then(dir => {
      if (disposed || !dir?.profiles?.length) return;
      const mapped: RelayModelOption[] = dir.profiles.map(profile => ({
        id: profile.model,
        label: profile.model,
        profileId: profile.id,
        provider: profile.name,
      }));
      setLocalProfileModels(mapped);
      const activeProf = dir.profiles.find(p => p.id === dir.activeId) ?? dir.profiles[0];
      if (activeProf?.model) setLocalActiveModel(activeProf.model);
    }).catch(() => undefined);
    return () => { disposed = true; };
  }, [availability?.modelRelay]);

  const effectiveModel = activeModel || localActiveModel || DEFAULT_MODEL_ID;
  const modelOptions = useMemo(
    () => mergeModelCatalog(availability?.models, localProfileModels, effectiveModel),
    [availability?.models, localProfileModels, effectiveModel],
  );

  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [policyBusy, setPolicyBusy] = useState(false);
  const [optimizing, setOptimizing] = useState(false);
  const [optimizeError, setOptimizeError] = useState('');
  const [error, setError] = useState('');
  const [clarification, setClarification] = useState('');
  const [proposing, setProposing] = useState(false);
  const [openMenu, setOpenMenu] = useState<ComposerMenu>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashDismissedFor, setSlashDismissedFor] = useState<string | null>(null);
  const [draftAttachments, setDraftAttachments] = useState<DraftAttachment[]>([]);
  const [previewingAttachmentId, setPreviewingAttachmentId] = useState<string | null>(null);
  const [expandedTimelinePreview, setExpandedTimelinePreview] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const feed = useRef<HTMLDivElement>(null);
  const composerBox = useRef<HTMLFormElement>(null);
  const policyAnchorRef = useRef<HTMLDivElement>(null);
  const slashMenuRef = useRef<HTMLDivElement>(null);
  const draftInput = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const attachmentUrls = useRef<Set<string>>(new Set());
  const optimizeAbortRef = useRef<AbortController | null>(null);
  const optimizeOriginalDraftRef = useRef<string>('');
  const draftHistoryRef = useRef<{ stack: string[]; index: number; active: boolean }>({ stack: [], index: -1, active: false });
  const follow = useRef(true);
  const focused = useRef<RouterLocation | null>(null);

  const optimizerSettings = useOptimizerSettings();
  const canSend = !busy && connection === 'connected' && Boolean(draft.trim() || draftAttachments.length > 0);
  const needsLogin = !isMock && connection !== 'connected' && Boolean(controlPlane?.config && !controlPlane?.session);
  const relayOffline = !isMock && availability?.modelRelay !== 'online';
  const canChangePolicy = Boolean(setAuthorizationPolicy) && connection === 'connected' && !policyBusy;

  const slashQueryMatch = !busy && !optimizing ? /^\/([^\s\n]*)$/.exec(draft) : null;
  const slashQuery = slashQueryMatch ? slashQueryMatch[1].toLowerCase() : null;
  const filteredSlashCommands = useMemo(() => {
    if (slashQuery === null) return [];
    if (!slashQuery) return [...slashCommands];
    return slashCommands.filter(item =>
      item.command.slice(1).toLowerCase().includes(slashQuery) ||
      item.title.toLowerCase().includes(slashQuery) ||
      item.prompt.toLowerCase().includes(slashQuery) ||
      item.keywords.some(k => k.toLowerCase().includes(slashQuery)));
  }, [slashQuery]);
  const slashMenuOpen = slashQuery !== null && slashDismissedFor !== draft && filteredSlashCommands.length > 0;

  useEffect(() => {
    setSlashIndex(0);
  }, [slashQuery]);

  useEffect(() => {
    const urls = attachmentUrls.current;
    return () => {
      for (const url of urls) URL.revokeObjectURL?.(url);
      urls.clear();
      optimizeAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (openMenu !== 'policy') return;
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node | null;
      if (policyAnchorRef.current && target && policyAnchorRef.current.contains(target)) return;
      setOpenMenu(null);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpenMenu(null);
    }
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [openMenu]);

  useEffect(() => {
    if (!slashMenuOpen) return;
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node | null;
      if (target && (slashMenuRef.current?.contains(target) || draftInput.current?.contains(target))) return;
      setSlashDismissedFor(draft);
    }
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [slashMenuOpen, draft]);

  function resetDraftHistory() {
    draftHistoryRef.current = { stack: [], index: -1, active: false };
  }

  function recordProgrammaticDraftTransition(before: string, after: string) {
    if (before === after) return;
    const hist = draftHistoryRef.current;
    if (hist.active && hist.index >= 0 && hist.stack[hist.index] === before) {
      hist.stack = [...hist.stack.slice(0, hist.index + 1), after].slice(-16);
    } else {
      hist.stack = [before, after];
    }
    hist.index = hist.stack.length - 1;
    hist.active = true;
  }

  function updateDraftValue(next: string) {
    resetDraftHistory();
    setDraft(next);
    if (slashDismissedFor && next !== slashDismissedFor) setSlashDismissedFor(null);
    if (optimizeError) setOptimizeError('');
  }

  async function handleOptimizePrompt() {
    if (optimizing) {
      optimizeAbortRef.current?.abort();
      optimizeAbortRef.current = null;
      setOptimizing(false);
      if (optimizeOriginalDraftRef.current) {
        setDraft(optimizeOriginalDraftRef.current);
      }
      return;
    }
    const sourceDraft = draft;
    if (!sourceDraft.trim() || busy) return;
    optimizeOriginalDraftRef.current = sourceDraft;
    const controller = new AbortController();
    optimizeAbortRef.current = controller;
    setOptimizing(true);
    setOptimizeError('');
    setError('');
    setOpenMenu(null);
    try {
      const request = buildOptimizerRequest(sourceDraft, optimizerSettings, effectiveModel);
      const applyStreamingDraft = (rawAccumulated: string) => {
        if (controller.signal.aborted) return;
        const partial = cleanPartialOptimizedPromptOutput(rawAccumulated);
        if (!partial) return;
        setDraft(partial);
        const el = draftInput.current;
        if (el) {
          requestAnimationFrame(() => {
            el.scrollTop = el.scrollHeight;
          });
        }
      };

      let optimizedRaw = '';
      if (window.modelApi?.optimizePromptStream && window.modelApi?.onOptimizePromptDelta) {
        const requestId = `opt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        let streamedAccumulated = '';
        const unsubscribe = window.modelApi.onOptimizePromptDelta(payload => {
          if (payload.requestId !== requestId || controller.signal.aborted) return;
          streamedAccumulated = payload.accumulated;
          applyStreamingDraft(streamedAccumulated);
        });
        const onAbort = () => {
          void window.modelApi?.cancelOptimizePrompt?.(requestId);
        };
        controller.signal.addEventListener('abort', onAbort, { once: true });
        try {
          const res = await window.modelApi.optimizePromptStream({ ...request, requestId, stream: true });
          if (controller.signal.aborted) return;
          optimizedRaw = res.text || streamedAccumulated;
        } finally {
          controller.signal.removeEventListener('abort', onAbort);
          unsubscribe();
        }
      } else if (window.modelApi?.optimizePrompt) {
        const res = await window.modelApi.optimizePrompt(request);
        if (controller.signal.aborted) return;
        optimizedRaw = res.text;
      } else if (api.optimizePrompt && !isMock) {
        const res = await api.optimizePrompt(request, controller.signal, (_delta, accumulated) => {
          applyStreamingDraft(accumulated);
        });
        if (controller.signal.aborted) return;
        optimizedRaw = res.text;
      } else {
        throw new Error(isMock ? '模拟模式下无法调用模型，请先连接桌面模型中继。' : '桌面模型中继未连接或不可用。');
      }
      const improved = cleanOptimizedPromptOutput(optimizedRaw);
      if (!improved) throw new Error('模型未返回有效的优化结果。');
      recordProgrammaticDraftTransition(sourceDraft, improved);
      setDraft(improved);
      draftInput.current?.focus();
    } catch (cause) {
      if (controller.signal.aborted || (cause instanceof DOMException && cause.name === 'AbortError')) {
        return;
      }
      if (optimizeOriginalDraftRef.current) {
        setDraft(optimizeOriginalDraftRef.current);
      }
      const msg = cause instanceof Error ? userFacingText(cause.message, '提示词优化失败。') : '提示词优化失败。';
      setOptimizeError(msg);
      setError(msg);
    } finally {
      if (optimizeAbortRef.current === controller) {
        optimizeAbortRef.current = null;
        setOptimizing(false);
      }
    }
  }

  function applyPrompt(prompt: string) {
    recordProgrammaticDraftTransition(draft, prompt);
    setDraft(prompt);
    setSlashDismissedFor(null);
    setError('');
    setOptimizeError('');
    setClarification('');
    setOpenMenu(null);
    draftInput.current?.focus();
  }

  async function ingestFiles(files: FileList | File[]) {
    if (!files || files.length === 0) return;
    setError('');
    const result = await readFilesAsDraftAttachments(files, draftAttachments.length);
    if (result.items.length > 0) {
      for (const item of result.items) {
        if (item.previewUrl) attachmentUrls.current.add(item.previewUrl);
      }
      setDraftAttachments(prev => [...prev, ...result.items].slice(0, MAX_ATTACHMENTS));
    }
    if (result.error) setError(result.error);
  }

  function removeDraftAttachment(id: string) {
    setDraftAttachments(prev => {
      const target = prev.find(item => item.id === id);
      if (target?.previewUrl) {
        URL.revokeObjectURL?.(target.previewUrl);
        attachmentUrls.current.delete(target.previewUrl);
      }
      return prev.filter(item => item.id !== id);
    });
    if (previewingAttachmentId === id) setPreviewingAttachmentId(null);
  }

  function clearDraftAttachments() {
    setDraftAttachments(prev => {
      for (const item of prev) {
        if (item.previewUrl) {
          URL.revokeObjectURL?.(item.previewUrl);
          attachmentUrls.current.delete(item.previewUrl);
        }
      }
      return [];
    });
    setPreviewingAttachmentId(null);
  }

  async function switchPolicy(nextMode: AuthorizationMode, nextTimeout = savedPolicy.timeoutSeconds) {
    if (!setAuthorizationPolicy || policyBusy) return;
    setPolicyBusy(true);
    setError('');
    try {
      await setAuthorizationPolicy({ mode: nextMode, timeoutSeconds: nextTimeout });
      if (nextMode !== 'timeout_auto') setOpenMenu(null);
    } catch (cause) {
      setError(cause instanceof Error ? userFacingText(cause.message, '切换审批权限失败。') : '切换审批权限失败。');
    } finally {
      setPolicyBusy(false);
    }
  }

  function selectThinking(level: ThinkingLevel) {
    setThinkingLevel(level);
  }

  function selectModel(modelId: string) {
    setPreferredModel(modelId);
    const matchedProfile = localProfileModels.find(item => item.id === modelId && item.profileId);
    if (matchedProfile?.profileId) {
      void window.modelApi?.activate(matchedProfile.profileId).catch(() => undefined);
    }
    void api.setActiveRelayModel?.(modelId).catch(() => undefined);
    draftInput.current?.focus();
  }

  useLayoutEffect(() => {
    const box = feed.current;
    if (!box || !box.getClientRects().length) return;
    if (location && location !== focused.current) {
      const matching = [...box.querySelectorAll<HTMLElement>('[data-thread-id]')].filter(node => node.dataset.threadId === location.threadId);
      const target = location.proposalId ? matching.find(node => node.dataset.proposalId === location.proposalId) : matching.at(-1);
      if (target) {
        focused.current = location;
        box.scrollTop += target.getBoundingClientRect().top - box.getBoundingClientRect().top - 14;
        target.focus({ preventScroll: true });
        follow.current = false;
        return;
      }
    }
    if (follow.current) box.scrollTop = box.scrollHeight;
  }, [timeline, location, clarification]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSend) return;
    let message = draft.trim();
    if (!message && draftAttachments.length > 0) {
      const inferred = inferTargetFromAttachments(draftAttachments);
      const names = draftAttachments.map(item => item.attachment.name).join('、');
      if (inferred) {
        message = `结合附带文件（${names}）检查 ${inferred} 状态并排查异常`;
      } else if (scope) {
        message = `结合附带文件（${names}）继续排查`;
      } else {
        setError('已添加文件，请输入需要排查的目标工作负载名称或具体问题（如 order-api）。');
        draftInput.current?.focus();
        return;
      }
    }
    const historyId = sessionLookupIntent(message);
    setBusy(true);
    setError('');
    setClarification('');
    setOpenMenu(null);
    try {
      if (historyId) {
        onOpenSession(await api.getSessionHistory(historyId));
      } else {
        follow.current = true;
        await api.submitRouterTasks({
          message,
          thinkingLevel,
          model: effectiveModel,
          ...(scope && { contextThreadId: scope.id }),
          ...(draftAttachments.length > 0 && { attachments: draftAttachments.map(item => item.attachment) }),
        });
      }
      setDraft('');
      resetDraftHistory();
      clearDraftAttachments();
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : '';
      if (historyId) {
        setError(/\b404\b|session not found|找不到会话/i.test(detail) ? '未找到此会话，请检查复制的 ID。' : '暂时无法打开会话记录，请稍后重试。');
      } else if (routerClarifications.has(detail)) {
        setClarification(detail);
      } else {
        setError(detail ? userFacingText(detail, '发送失败，请重试。') : '发送失败，请重试。');
      }
    } finally { setBusy(false); }
  }

  async function previewProposal(threadId: string, action: ProposalInput) {
    if (proposing || connection !== 'connected') return;
    setProposing(true);
    setError('');
    try {
      follow.current = true;
      if (action.kind === 'scale') await api.proposeScale?.(threadId, action.replicas);
      else await api.proposeRemediation?.(threadId, action);
    } catch (cause) {
      setError(cause instanceof Error ? userFacingText(cause.message, '生成修复提案失败。') : '生成修复提案失败。');
    } finally {
      setProposing(false);
    }
  }

  function handlePaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const files = event.clipboardData?.files;
    if (files && files.length > 0) {
      event.preventDefault();
      void ingestFiles(files);
    }
  }

  function handleDragOver(event: DragEvent<HTMLFormElement>) {
    if (event.dataTransfer?.types?.includes('Files')) {
      event.preventDefault();
      if (!dragging) setDragging(true);
    }
  }

  function handleDrop(event: DragEvent<HTMLFormElement>) {
    if (event.dataTransfer?.files?.length) {
      event.preventDefault();
      setDragging(false);
      void ingestFiles(event.dataTransfer.files);
    } else {
      setDragging(false);
    }
  }

function formatLatencySeconds(ms: number): string {
  return ms > 0 ? `${(ms / 1000).toFixed(1)}s` : '';
}

function buildTaskPreview(task: Thread): {
  latestThought?: { content: string; latencyMs: number; running: boolean };
  activities: NormalizedActivity[];
} {
  const running = task.status === 'running';
  let latestThought: { content: string; latencyMs: number; running: boolean } | undefined;
  const activities: NormalizedActivity[] = [];
  task.steps.forEach((step, idx) => {
    if (step.thinking) {
      latestThought = {
        content: step.thinking,
        latencyMs: step.latencyMs,
        running: running && idx === task.steps.length - 1,
      };
    }
    activities.push(...extractStepActivities(step));
  });
  return { latestThought, activities };
}

  const threadsById = useMemo(
    () => new Map(state.snapshot.threads.map(candidate => [candidate.id, candidate])),
    [state.snapshot.threads],
  );

  function renderItem(item: RouterTimelineItem) {
    const thread = item.threadId ? threadsById.get(item.threadId) : undefined;
    const isUser = item.kind === 'message' && item.role === 'user';
    const isApproval = item.kind === 'approval';
    const itemThinking = isUser ? item.thinkingLevel : undefined;
    const itemModel = isUser ? item.model : undefined;
    const itemAttachments = isUser ? (item.attachments ?? []) : [];
    const taskGroup = isUser && item.threadIds ? item.threadIds.flatMap(id => {
      const task = threadsById.get(id);
      return task ? [task] : [];
    }) : [];
    const worker = 'workerId' in item ? item.workerId : undefined;
    const workerLabel = worker ? workerNames.has(worker) || !thread
      ? workerName(worker, workerNames) : assignedWorkerName(thread, workerNames) : undefined;
    const canSuggest = (thread?.namespace === 'demo-app' || thread?.namespace === 'orders-prod' || thread?.namespace === 'production') && thread.status === 'resolved' && !thread.outcome && item.kind === 'dispatch';
    const orderApi = thread?.target === 'order-api';
    const showScale = Boolean(canSuggest && orderApi && state.snapshot.capabilities?.scaleApproval && api.proposeScale);
    const showRepair = Boolean(canSuggest && (orderApi || thread?.target === 'redis-store') &&
      state.snapshot.capabilities?.remediationApproval && api.proposeRemediation);

    if (isUser) {
      const doneCount = taskGroup.filter(task => task.routerResult || task.status === 'resolved').length;
      return <article className="router-message is-user" key={item.id} tabIndex={-1}
        data-thread-id={item.threadId}>
        <div className="router-message-content">
          <div className="router-user-turn">
            <div className="router-copy"><MarkdownContent source={userFacingText(item.text)} variant="compact" /></div>
            {itemAttachments.length > 0 && <div className="router-msg-attachments" aria-label="附带上下文文件">
              {itemAttachments.map((att, index) => {
                const key = `${item.id}:${index}:${att.name}`;
                const expanded = expandedTimelinePreview === key;
                return <div key={key} className="router-msg-attachment-wrap">
                  <button
                    type="button"
                    className="router-msg-attachment-chip"
                    aria-expanded={att.preview ? expanded : undefined}
                    onClick={() => att.preview && setExpandedTimelinePreview(expanded ? null : key)}
                  >
                    {att.kind === 'image' ? <ImageIcon size={12} /> : <FileText size={12} />}
                    <span>{att.name}</span>
                    <small>{formatAttachmentSize(att.size)}</small>
                  </button>
                  {expanded && att.preview && <pre className="router-attachment-preview">{att.preview}</pre>}
                </div>;
              })}
            </div>}
            <div className="router-user-meta">
              {(itemThinking || itemModel) && (
                <span className="router-msg-thinking-pill">
                  {itemThinking && <ThinkingLogo level={itemThinking} size={14} />}
                  <span>{[itemModel, itemThinking].filter(Boolean).join(' · ')}</span>
                </span>
              )}
              {thread && !taskGroup.length && <>
                <button type="button" className="router-thread-link" title={incidentOption(thread)} aria-pressed={scope?.id === thread.id}
                  onClick={() => onScope(thread.id)}><code>{userFacingText(thread.target)}</code></button>
                <button type="button" className="icon-button router-link-icon" aria-label={'查看故障档案 ' + incidentOption(thread)} title="查看故障档案" onClick={() => onOpenIncident(thread.id)}><ExternalLink size={12} /></button>
              </>}
              {item.timestamp && <time className="mono muted">{displayTimestamp(item.timestamp)}</time>}
            </div>
          </div>

          {taskGroup.length > 0 && <section className="router-task-group" aria-label="Router 分派与结论">
            <header>
              <RoleAvatar role="router" state={doneCount < taskGroup.length ? 'thinking' : 'idle'} size={18} />
              <strong>Router</strong>
              <span className="muted">
                {doneCount < taskGroup.length
                  ? `协调中 · ${doneCount}/${taskGroup.length} 项完成`
                  : `${taskGroup.length} 项诊断已完成`}
              </span>
            </header>
            <ul>{taskGroup.map(task => {
              const status = getThreadStatusPresentation(threadDisplayStatus(task, availability));
              const check = task.diagnostic ? (observationLabels[task.diagnostic.observation] ?? '只读检查') : '只读检查';
              const diagnosis = task.routerResult && userFacingText(task.routerResult);
              const { latestThought, activities } = buildTaskPreview(task);
              const taskLatency = formatLatencySeconds(task.durationMs);
              return <li key={task.id} data-thread-id={task.id} tabIndex={-1}>
                <div className="router-task-meta">
                  <button type="button" className="router-thread-link" aria-pressed={scope?.id === task.id}
                    onClick={() => onScope(task.id)}>{userFacingText(task.target)} · {check}</button>
                  {taskLatency && <span className="ag-assistant__stats">{taskLatency}</span>}
                  {task.totalTokens > 0 && <span className="ag-assistant__stats">· {task.totalTokens.toLocaleString()} tok</span>}
                  <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
                </div>

                {(latestThought || activities.length > 0) && (
                  <div className="router-task-trace">
                    {latestThought && (
                      <AgentThoughtBlock
                        content={latestThought.content}
                        running={latestThought.running}
                        latencyMs={latestThought.latencyMs}
                      />
                    )}
                    {activities.length > 0 && (
                      <AgentActivityGroup
                        summary={`执行了 ${activities.length} 项工具调用`}
                        activities={activities}
                        running={task.status === 'running'}
                      />
                    )}
                  </div>
                )}

                {task.agentTeam && task.agentTeam.length > 0 && (
                  <div style={{ marginTop: 6 }}>
                    <AgentTeamCollapseList members={task.agentTeam} />
                  </div>
                )}

                {diagnosis && <div className="router-copy ag-response"><MarkdownContent source={diagnosis} variant="compact" /></div>}

                <div className="router-task-actions">
                  <button type="button" className="router-thread-link" onClick={() => onOpenWorker(task.id)}>查看完整轨迹</button>
                  {task.pendingApproval && <span className="muted">待审批提案已在对话中生成</span>}
                  {(() => {
                    const canTaskScale = Boolean(state.snapshot.capabilities?.scaleApproval && api.proposeScale);
                    const canTaskRemediation = Boolean(state.snapshot.capabilities?.remediationApproval && api.proposeRemediation);
                    return task.status === 'resolved' && task.target === 'order-api' && !task.outcome && !task.pendingApproval &&
                      (canTaskScale || canTaskRemediation) &&
                      <ProposalForm orderApi scale={canTaskScale} remediation={canTaskRemediation}
                        disabled={proposing || connection !== 'connected'} onPreview={action => void previewProposal(task.id, action)} />;
                  })()}
                  {task.status === 'resolved' && task.target === 'redis-store' && !task.outcome && !task.pendingApproval &&
                    state.snapshot.capabilities?.remediationApproval && api.proposeRemediation &&
                    <ProposalForm orderApi={false} scale={false} remediation disabled={proposing || connection !== 'connected'}
                      onPreview={action => void previewProposal(task.id, action)} />}
                </div>
              </li>;
            })}</ul>
          </section>}
        </div>
      </article>;
    }

    const dispatchPreview = item.kind === 'dispatch' && thread ? buildTaskPreview(thread) : null;

    return <article className="router-message is-assistant" key={item.id} tabIndex={-1}
      data-thread-id={item.threadId} data-proposal-id={isApproval ? item.proposal.id : undefined}>
      <RoleAvatar role="router"
        state={isApproval ? 'alert' : item.kind === 'dispatch' ? 'thinking' : 'idle'} size={24} />
      <div className="router-message-content">
        <header>
          <strong>Router</strong>
          {workerLabel && <span className="muted">{isApproval ? '审批 · ' : '分派 · '}{workerLabel}</span>}
          {item.timestamp && <time className="mono muted">{displayTimestamp(item.timestamp)}</time>}
        </header>
        {thread && <div className="router-message-links">
          <button type="button" className="router-thread-link" title={incidentOption(thread)} aria-pressed={scope?.id === thread.id}
            onClick={() => onScope(thread.id)}><code>{userFacingText(thread.target)}</code> · {incidentTitle(thread)}</button>
          <button type="button" className="icon-button router-link-icon" aria-label={'查看故障档案 ' + incidentOption(thread)} title="查看故障档案" onClick={() => onOpenIncident(thread.id)}><ExternalLink size={12} /></button>
        </div>}
        {isApproval && thread ? <ApprovalDiffPanel thread={thread} proposal={item.proposal} disposition={item.status}
          instructionHistory={item.instruction && userFacingText(item.instruction)} onApprove={approve} onReject={rejectAndReplan} onHoldAutoReview={holdApproval} /> :
          isApproval ? <div className="router-copy ag-response"><MarkdownContent source={userFacingText(item.proposal.title, '工作负载变更')} variant="compact" /></div> :
            <div className="router-copy ag-response"><MarkdownContent source={userFacingText(item.text)} variant="compact" /></div>}
        {dispatchPreview && (dispatchPreview.latestThought || dispatchPreview.activities.length > 0) && (
          <div className="router-task-trace">
            {dispatchPreview.latestThought && (
              <AgentThoughtBlock
                content={dispatchPreview.latestThought.content}
                running={dispatchPreview.latestThought.running}
                latencyMs={dispatchPreview.latestThought.latencyMs}
              />
            )}
            {dispatchPreview.activities.length > 0 && (
              <AgentActivityGroup
                summary={`执行了 ${dispatchPreview.activities.length} 项工具调用`}
                activities={dispatchPreview.activities}
                running={thread?.status === 'running'}
              />
            )}
          </div>
        )}
        {(item.kind === 'dispatch' || isApproval) && thread && <div className="router-message-actions">
          <Button onClick={() => onOpenWorker(thread.id)} icon={<GitBranch size={13} />}>查看诊断任务</Button>
          {item.kind === 'dispatch' && item.reused && <span className="muted">已复用诊断助手</span>}
          {(showScale || showRepair) && <ProposalForm orderApi={orderApi} scale={showScale} remediation={showRepair}
            disabled={proposing || connection !== 'connected'} onPreview={action => void previewProposal(thread.id, action)} />}
        </div>}
      </div>
    </article>;
  }

  const previewingAttachment = draftAttachments.find(item => item.id === previewingAttachmentId);

  return <>
    <div className="router-feed" ref={feed} aria-label="Router 对话" onScroll={event => {
      const box = event.currentTarget;
      follow.current = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    }}>
      <div className="router-conversation">
        {timeline.length ? timeline.map(renderItem) : <div className="router-empty-guide">
          <p className="empty-state">{connection === 'connecting' ? '正在连接 Router…' : needsLogin ? '控制面会话尚未登录' : '暂无事务'}</p>
          {connection === 'connected' && <div className="router-suggestions" aria-label="常用诊断指令">
            <span><Sparkles size={12} />向 Router 发起排查，输入 / 调出常用指令，或直接附带配置文件</span>
            <div>{quickPrompts.map(prompt => <button key={prompt} type="button" className="router-suggestion-chip"
              onClick={() => applyPrompt(prompt)}>{prompt}</button>)}</div>
          </div>}
        </div>}
        {clarification && <article className="router-message" role="status">
          <RoleAvatar role="router" size={24} />
          <div className="router-message-content"><header><strong>Router</strong></header><p className="router-copy">{clarification}</p></div>
        </article>}
      </div>
    </div>
    <div className="router-composer-area">
      {needsLogin && <div className="router-auth-banner" role="status">
        <span>已配置控制面地址，需先完成登录认证后才能派发实时诊断与审批。</span>
        <Button type="button" icon={<Settings2 size={13} />} onClick={() => setPage('settings')}>打开控制面设置</Button>
      </div>}
      {scope && <div className="router-scope-bar">
        <span>当前上下文：<code>{userFacingText(scope.target)}</code> · {incidentTitle(scope)}</span>
        <button type="button" className="icon-button" aria-label="取消上下文定位" title="切回全局视角" onClick={() => onScope('')}><X size={12} /></button>
      </div>}
      {error && <p className="action-error" role="alert">{error}</p>}
      <form
        ref={composerBox}
        className={'router-composer' + (dragging ? ' is-dragging' : '') + (optimizing ? ' is-optimizing' : '')}
        aria-busy={busy}
        onSubmit={event => void submit(event)}
        onDragOver={handleDragOver}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
      >
        <input
          ref={fileInput}
          type="file"
          className="sr-only"
          aria-label="选择上下文文件"
          multiple
          accept=".txt,.log,.yaml,.yml,.json,.md,.csv,.conf,.ini,.toml,.xml,image/*"
          onChange={event => {
            if (event.target.files) void ingestFiles(event.target.files);
            event.target.value = '';
          }}
        />

        {draftAttachments.length > 0 && (
          <div className="router-attachments-bar" aria-label="已附加上下文文件">
            <div className="router-attachment-list">
              {draftAttachments.map(item => (
                <div key={item.id} className={'router-attachment-chip' + (previewingAttachmentId === item.id ? ' is-active' : '')}>
                  <button
                    type="button"
                    className="router-attachment-main"
                    title="点击预览文件内容摘要"
                    onClick={() => setPreviewingAttachmentId(previewingAttachmentId === item.id ? null : item.id)}
                  >
                    {item.previewUrl ? (
                      <img className="router-attachment-thumb" src={item.previewUrl} alt="" />
                    ) : item.attachment.name.match(/\.(ya?ml|json|sh|py|ts|go)$/i) ? (
                      <FileCode2 size={14} />
                    ) : (
                      <FileText size={14} />
                    )}
                    <span className="router-attachment-meta">
                      <strong>{item.attachment.name}</strong>
                      <small>
                        {formatAttachmentSize(item.attachment.size)}
                        {item.lines ? ` · ${item.lines} 行` : item.dimensions ? ` · ${item.dimensions}` : ''}
                      </small>
                    </span>
                  </button>
                  <button
                    type="button"
                    className="router-attachment-remove"
                    aria-label={`移除文件 ${item.attachment.name}`}
                    onClick={() => removeDraftAttachment(item.id)}
                  >
                    <X size={12} />
                  </button>
                </div>
              ))}
            </div>
            {previewingAttachment && (
              <div className="router-attachment-inspector">
                <header>
                  <span>{previewingAttachment.attachment.name}</span>
                  <button type="button" className="icon-button" aria-label="关闭文件预览" onClick={() => setPreviewingAttachmentId(null)}>
                    <X size={12} />
                  </button>
                </header>
                <pre>{previewingAttachment.attachment.content.slice(0, 600)}</pre>
              </div>
            )}
          </div>
        )}

        {slashMenuOpen && (
          <div ref={slashMenuRef} className="cx-overlay cx-slash-menu" role="listbox" aria-label="常用排查斜杠指令">
            <div className="cx-slash-menu__header">
              <span>常用指令</span>
              <span className="cx-slash-menu__hint">Enter / ↑↓ 选择</span>
            </div>
            <div className="cx-slash-menu__list">
              {filteredSlashCommands.map((item, idx) => {
                const active = idx === Math.min(slashIndex, filteredSlashCommands.length - 1);
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    aria-selected={active}
                    className={'cx-slash-menu__item' + (active ? ' is-active' : '')}
                    onMouseEnter={() => setSlashIndex(idx)}
                    onClick={() => applyPrompt(item.prompt)}
                  >
                    <span className="cx-slash-menu__cmd mono">{item.command}</span>
                    <span className="cx-slash-menu__body">
                      <strong>{item.title}</strong>
                      <small>{item.prompt}</small>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <label className="sr-only" htmlFor="router-draft">给 Router 发消息</label>
        <textarea ref={draftInput} id="router-draft" rows={2} maxLength={ROUTER_MESSAGE_LIMIT} readOnly={busy || optimizing} value={draft}
          onChange={event => updateDraftValue(event.target.value)}
          onPaste={handlePaste}
          placeholder={scope
            ? `继续排查 ${userFacingText(scope.target)}…（输入 / 调出常用指令）`
            : '给 Router 发消息（如「全面排查 order-api」），输入 / 调出常用指令，或拖入文件…'}
          onKeyDown={event => {
            if (slashMenuOpen) {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setSlashIndex(prev => (prev + 1) % filteredSlashCommands.length);
                return;
              }
              if (event.key === 'ArrowUp') {
                event.preventDefault();
                setSlashIndex(prev => (prev - 1 + filteredSlashCommands.length) % filteredSlashCommands.length);
                return;
              }
              if ((event.key === 'Enter' || event.key === 'Tab') && !shiftOrAltOrIme(event)) {
                event.preventDefault();
                const picked = filteredSlashCommands[Math.min(slashIndex, filteredSlashCommands.length - 1)];
                if (picked) applyPrompt(picked.prompt);
                return;
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                setSlashDismissedFor(draft);
                return;
              }
            }
            if ((event.ctrlKey || event.metaKey) && !event.altKey) {
              const hist = draftHistoryRef.current;
              if (hist.active && hist.index >= 0 && hist.stack[hist.index] === draft) {
                const lowerKey = event.key.toLowerCase();
                if (lowerKey === 'z' && !event.shiftKey && hist.index > 0) {
                  event.preventDefault();
                  hist.index -= 1;
                  setDraft(hist.stack[hist.index]);
                  return;
                }
                if ((lowerKey === 'y' || (lowerKey === 'z' && event.shiftKey)) && hist.index < hist.stack.length - 1) {
                  event.preventDefault();
                  hist.index += 1;
                  setDraft(hist.stack[hist.index]);
                  return;
                }
              }
            }
            if (event.key === 'Enter' && !shiftOrAltOrIme(event)) {
              event.preventDefault();
              if (canSend) event.currentTarget.form?.requestSubmit();
            }
          }} />

        <div className="router-composer-toolbar">
          <div className="router-composer-tools">
            <button
              type="button"
              className={'cx-composer__icon-button' + (draftAttachments.length > 0 ? ' is-active' : '')}
              aria-label="添加上下文文件"
              title="添加图片或上下文文件（YAML、日志、JSON，支持拖拽与粘贴，最多 4 个）"
              disabled={busy || draftAttachments.length >= MAX_ATTACHMENTS}
              onClick={() => fileInput.current?.click()}
            >
              <CodexPlusLg size={20} />
              {draftAttachments.length > 0 && (
                <span className="cx-composer__attach-badge" aria-hidden="true">{draftAttachments.length}</span>
              )}
            </button>

            <div ref={policyAnchorRef} className="cx-policy-anchor">
              <button
                type="button"
                className={
                  'cx-chip router-policy-chip is-' + savedPolicy.mode +
                  (savedPolicy.mode === 'full_auto' ? ' is-warning' : '') +
                  (openMenu === 'policy' ? ' is-open' : '')
                }
                aria-haspopup="menu"
                aria-expanded={openMenu === 'policy'}
                aria-label={`审批权限 ${permissionLabel(savedPolicy.mode, savedPolicy.timeoutSeconds)}`}
                title={setAuthorizationPolicy ? '更改审批权限' : '当前仅支持只读展示'}
                disabled={busy || policyBusy || !setAuthorizationPolicy}
                onClick={() => setOpenMenu(openMenu === 'policy' ? null : 'policy')}
              >
                <CodexPermissions size={17} />
                <span className={savedPolicy.mode === 'full_auto' ? 'cx-chip__value is-warning' : ''}>
                  {permissionLabel(savedPolicy.mode, savedPolicy.timeoutSeconds)}
                </span>
                <CodexChevronDown size={15} className="cx-chip__chevron" />
              </button>

              {openMenu === 'policy' && (
                <div className="cx-overlay cx-permission-menu__content" role="menu" aria-label="切换审批权限模式">
                  <div className="cx-permission-menu__header">
                    <span>审批权限</span>
                    <button type="button" className="router-popover-link" onClick={() => {
                      setOpenMenu(null);
                      setSettingsGroup?.('policy');
                      setPage('settings');
                    }}>策略设置</button>
                  </div>
                  <div className="cx-permission-menu__items" role="radiogroup" aria-label="权限模式">
                    {permissionChoices.map(choice => {
                      const selected = savedPolicy.mode === choice.mode;
                      return (
                        <button
                          key={choice.mode}
                          type="button"
                          role="menuitemradio"
                          aria-checked={selected}
                          disabled={!canChangePolicy}
                          className={'cx-permission-menu__item router-policy-option' + (selected ? ' is-selected' : '')}
                          onClick={() => void switchPolicy(choice.mode)}
                        >
                          <span className={'cx-permission-menu__leading-icon is-' + choice.mode}>
                            <PermissionIcon mode={choice.mode} size={15} />
                          </span>
                          <span className="cx-permission-menu__item-content">
                            <span className="cx-permission-menu__item-title">{choice.title}</span>
                            <span className="cx-permission-menu__item-description">{choice.desc}</span>
                          </span>
                          {selected && <Check size={14} className="cx-permission-menu__check" />}
                        </button>
                      );
                    })}
                  </div>
                  {savedPolicy.mode === 'timeout_auto' && (
                    <div className="router-policy-timeouts" aria-label="无人应答自动等待时间">
                      <span>自动接管等待</span>
                      <div>
                        {timeoutPresets.map(sec => (
                          <button
                            key={sec}
                            type="button"
                            disabled={!canChangePolicy}
                            aria-pressed={savedPolicy.timeoutSeconds === sec}
                            onClick={() => void switchPolicy('timeout_auto', sec)}
                          >{sec < 60 ? `${sec}s` : `${sec / 60}m`}</button>
                        ))}
                      </div>
                    </div>
                  )}
                  {savedPolicy.mode !== 'manual' && relayOffline && (
                    <p className="router-popover-note"><AlertTriangle size={12} />模型中继离线时自动安全降级为人工确认</p>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="router-composer-actions">
            {draft.length >= 1600 && <span className="router-char-count mono">{draft.length}/{ROUTER_MESSAGE_LIMIT}</span>}
            <ModelEffortPicker
              model={effectiveModel}
              models={modelOptions}
              effort={thinkingLevel}
              open={openMenu === 'model'}
              disabled={busy}
              onToggleOpen={() => setOpenMenu(openMenu === 'model' ? null : 'model')}
              onClose={() => setOpenMenu(null)}
              onSelectEffort={selectThinking}
              onSelectModel={selectModel}
            />
            <button
              type="button"
              className="dsh-pfm-button"
              aria-label={optimizing ? '取消提示词优化' : optimizeError ? '优化失败，点击重试' : '优化提示词'}
              title={
                optimizing
                  ? '正在优化…（点击取消并恢复原文）'
                  : !draft.trim()
                    ? '请先输入草稿内容（或输入 / 选择常用指令）'
                    : optimizeError
                      ? `${optimizeError}（点击重试）`
                      : '优化提示词（支持 Ctrl+Z / Ctrl+Y 撤销重做）'
              }
              data-loading={String(optimizing)}
              data-error={String(Boolean(optimizeError))}
              disabled={!optimizing && (busy || !draft.trim())}
              onClick={() => void handleOptimizePrompt()}
            >
              <SparklesOptimizeIcon />
            </button>
            <button className="router-send" type="submit" aria-label={busy ? '正在发送' : '发送给 Router'}
              title={connection === 'connected' ? '发送 · Enter' : 'Router 暂未连接'} disabled={!canSend}>
              {busy ? <LoaderCircle size={15} /> : <CodexSend size={18} />}
            </button>
          </div>
        </div>
      </form>
    </div>
  </>;
}

function shiftOrAltOrIme(event: React.KeyboardEvent<HTMLTextAreaElement>): boolean {
  return event.shiftKey || event.altKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;
}
