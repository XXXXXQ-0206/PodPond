import { useId, useRef, useState, useSyncExternalStore } from 'react';
import { ChevronRight, ImagePlus, Microscope, X } from 'lucide-react';
import type { Thread } from '../../types/domain';
import type { ModelAnalysis } from '../../types/model';
import { hideSessionIds, userFacingText } from '../../types/presentation';
import { useConsole } from '../../state/ConsoleContext';
import { MarkdownContent } from '../shared/MarkdownContent';

type Run = { pending: boolean; result?: ModelAnalysis; attachment?: string; error?: string };
const MAX_DIAGNOSIS_RUNS = 50;
const runs = new Map<string, Run>();
const apiScopeIds = new WeakMap<object, number>();
let nextApiScopeId = 1;
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
function getApiScopeId(api: object): number {
  let id = apiScopeIds.get(api);
  if (id === undefined) {
    id = nextApiScopeId++;
    apiScopeIds.set(api, id);
  }
  return id;
}
function update(key: string, run: Run) {
  runs.delete(key);
  runs.set(key, run);
  if (runs.size > MAX_DIAGNOSIS_RUNS) {
    let evictKey: string | undefined;
    for (const [candidateKey, entry] of runs) {
      if (!entry.pending) {
        evictKey = candidateKey;
        break;
      }
    }
    evictKey ??= runs.keys().next().value;
    if (evictKey !== undefined) runs.delete(evictKey);
  }
  listeners.forEach(fn => fn());
}
function readImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('无法读取图片。'));
    reader.onload = () => resolve(String(reader.result));
    reader.readAsDataURL(file);
  });
}

export function ModelDiagnosis({ thread }: { thread: Thread }) {
  const { api, setPage, isMock, controlPlane } = useConsole();
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File>();
  const [error, setError] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const sectionId = useId();
  const scopeKey = `${getApiScopeId(api)}::${isMock ? 'mock' : (controlPlane?.config?.apiUrl ?? 'rest')}::${controlPlane?.session?.subject ?? ''}::${thread.namespace}::${thread.id}`;
  const run = useSyncExternalStore(subscribe, () => runs.get(scopeKey));
  async function analyze() {
    const bridge = window.modelApi;
    if (!bridge || runs.get(scopeKey)?.pending) return;
    const targetKey = scopeKey;
    update(targetKey, { pending: true, attachment: file?.name });
    try {
      const context = hideSessionIds(JSON.stringify({
        source: isMock ? '本地模拟集群' : '集群事件流', alert: thread.alertName,
        target: thread.namespace + '/' + thread.target, status: thread.status,
        resources: thread.resourceRefs, evidence: thread.steps.slice(-12).map(step => ({
          actor: step.role, tool: step.toolCall?.name, output: step.toolCall?.output,
        })), proposedChange: thread.pendingApproval?.yamlDiff,
      })).slice(0, 24000);
      const result = await bridge.analyze({ context, image: file && await readImage(file) });
      update(targetKey, { pending: false, result, attachment: file?.name });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : '分析失败。';
      update(targetKey, { pending: false, error: userFacingText(message, '分析未完成，请重试。') });
    }
  }
  return <section className="model-diagnosis">
    <button className="disclosure-trigger" aria-controls={sectionId} aria-expanded={open} onClick={() => setOpen(!open)}>
      <span className="trace-role"><Microscope size={14} />模型分析</span><ChevronRight size={14} style={{ transform: open ? 'rotate(90deg)' : undefined }} />
    </button>
    {open && <div id={sectionId} className="model-body">
      {window.modelApi ? <>
        <p className="muted">将当前任务的工具结果和所选图片发送至已启用的模型配置。</p>
        <input hidden ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp,image/gif" aria-label="选择诊断图片" onChange={event => {
          const selected = event.target.files?.[0];
          event.target.value = '';
          if (selected && (selected.size > 5 * 1024 * 1024 || !['image/png','image/jpeg','image/webp','image/gif'].includes(selected.type))) {
            setError('支持 5 MB 以内的 PNG、JPEG、WebP 或 GIF。'); return;
          }
          setError(''); setFile(selected);
        }} />
        <div className="model-actions"><button className="toolbar-button secondary" disabled={run?.pending} onClick={() => fileInput.current?.click()}><ImagePlus size={13} />{file ? hideSessionIds(file.name) : '添加图片'}</button>
          {file && <button className="icon-button" aria-label="移除图片" disabled={run?.pending} onClick={() => setFile(undefined)}><X size={13} /></button>}
          <button className="toolbar-button primary" disabled={run?.pending} onClick={() => void analyze()}>{run?.pending ? '分析中…' : '开始分析'}</button></div>
        {(error || run?.error) && <p className="action-error" role="alert">{error || run?.error}</p>}
        {run?.result && <div className="model-result" aria-live="polite">
          <p className="mono muted">
            {hideSessionIds(run.result.model)}
            {run.result.profileName && ` · ${run.result.profileName}${run.result.keyLabel ? '/' + run.result.keyLabel : ''}`}
            {' · ' + run.result.latencyMs + ' ms'}
            {run.result.tokens != null && ' · ' + run.result.tokens + ' tok'}
            {run.attachment && ' · ' + hideSessionIds(run.attachment)}
          </p>
          {run.result.switchedFrom && (
            <p className="muted" style={{ fontSize: 12, marginBottom: 6 }}>
              已从不可用密钥/通道 <code>{run.result.switchedFrom}</code> 自动切换继续完成分析。
            </p>
          )}
          {run.result.mcpToolsUsed && run.result.mcpToolsUsed.length > 0 && (
            <p className="muted" style={{ fontSize: 12, marginBottom: 6 }}>
              已协同调用只读 MCP 工具：
              {run.result.mcpToolsUsed.map((used, index) => (
                <code key={`${used.serverName}-${used.toolName}-${index}`} style={{ marginLeft: index ? 6 : 4 }}>
                  {used.serverName}/{used.toolName} ({used.durationMs} ms{used.isError ? ', error' : ''})
                </code>
              ))}
            </p>
          )}
          <MarkdownContent source={userFacingText(run.result.text)} variant="compact" /></div>}
      </> : <p className="muted">在桌面客户端中可使用模型配置分析此任务或图片。</p>}
      <button className="spill-button" onClick={() => setPage('settings')}>模型与 API 设置</button>
    </div>}
  </section>;
}
