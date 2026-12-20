// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { RestApiClient } from '../../services/apiClient';
import { initialSnapshot } from '../../services/mockData';
import { ConsoleContext, type ConsoleContextValue } from '../../state/ConsoleContext';
import { createInitialState } from '../../state/consoleReducer';
import { RouterConversation } from './RouterConversation';

it('uses one natural-language composer for dispatch, follow-ups and history', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear();
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const api = new RestApiClient('/api/v1');
  const submit = vi.spyOn(api, 'submitRouterTasks').mockResolvedValue({ threadIds: [] });
  const thread = initialSnapshot.threads[0];
  const history = { thread, relatedThreads: [], routerTimeline: [] };
  const getHistory = vi.spyOn(api, 'getSessionHistory').mockResolvedValue(history);
  const onOpenSession = vi.fn();
  const setAuthorizationPolicy = vi.fn().mockResolvedValue({ mode: 'full_auto', timeoutSeconds: 60 });
  const context: ConsoleContextValue = {
    api,
    state: createInitialState({ ...initialSnapshot, routerTimeline: [] }),
    isMock: false,
    connection: 'connected',
    controlPlane: undefined,
    setControlPlane: vi.fn(),
    page: 'agent',
    setPage: vi.fn(),
    selectThread: vi.fn(),
    runWatchdogDrill: vi.fn(),
    approve: vi.fn(),
    rejectAndReplan: vi.fn(),
    setAuthorizationPolicy,
  };
  try {
    await act(async () => root.render(createElement(ConsoleContext.Provider, { value: context },
      createElement(RouterConversation, {
        location: null, onScope: vi.fn(), onOpenWorker: vi.fn(), onOpenIncident: vi.fn(), onOpenSession, workerNames: new Map(),
      }))));
    const form = host.querySelector<HTMLFormElement>('.router-composer')!;
    const input = form.querySelector('textarea')!;
    const send = form.querySelector<HTMLButtonElement>('[aria-label="发送给 Router"]')!;
    expect(send).toBeTruthy();
    expect(send.disabled).toBe(true);
    expect(form.querySelector('[aria-label="添加上下文文件"]')).toBeTruthy();
    expect(form.querySelector('.cx-chip--model')?.textContent).toContain('deepseek-flash');
    expect(form.querySelector('.cx-effort__text[data-active="true"]')?.textContent).toBe('mid');
    expect(form.querySelector('.router-policy-chip')?.textContent).toContain('手动审批');

    async function type(value: string) {
      const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      await act(async () => {
        setValue.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }

    const message = '检查 order-api 和 Redis 的近期事件\n只整理问题证据';
    await type(message);
    await act(async () => {
      for (const options of [{ shiftKey: true }, { isComposing: true }]) {
        const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...options });
        input.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(false);
      }
    });
    expect(submit).not.toHaveBeenCalled();
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
    expect(submit).toHaveBeenLastCalledWith({ message, thinkingLevel: 'mid', model: 'deepseek-flash' });

    const followUp = `继续查看 ${thread.id} 的最新日志`;
    await type(followUp);
    await act(async () => send.click());
    expect(submit).toHaveBeenLastCalledWith({ message: followUp, thinkingLevel: 'mid', model: 'deepseek-flash' });

    await type(`回看会话 ${thread.id}`);
    await act(async () => send.click());
    expect(getHistory).toHaveBeenCalledOnce();
    expect(getHistory).toHaveBeenCalledWith(thread.id);
    expect(onOpenSession).toHaveBeenCalledWith(history);
    expect(submit).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('renders Router messages as safe GitHub-flavored Markdown', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const api = new RestApiClient('/api/v1');
  const timeline = [{ id: 'router-markdown', kind: 'message' as const, role: 'router' as const,
    timestamp: '22:00:00.000', text: '## 最新发现\n\n- Pod 就绪：**1/1**\n- `redis-store` 可达\n\n```yaml\nreplicas: 2\n```' }];
  const context: ConsoleContextValue = {
    api,
    state: createInitialState({ ...initialSnapshot, routerTimeline: timeline }),
    isMock: false,
    connection: 'connected',
    controlPlane: undefined,
    setControlPlane: vi.fn(),
    page: 'agent',
    setPage: vi.fn(),
    selectThread: vi.fn(),
    runWatchdogDrill: vi.fn(),
    approve: vi.fn(),
    rejectAndReplan: vi.fn(),
  };
  try {
    await act(async () => root.render(createElement(ConsoleContext.Provider, { value: context },
      createElement(RouterConversation, {
        location: null, onScope: vi.fn(), onOpenWorker: vi.fn(), onOpenIncident: vi.fn(),
        onOpenSession: vi.fn(), workerNames: new Map(),
      }))));

    expect(host.querySelector('.router-message-content h2')?.textContent).toBe('最新发现');
    expect(host.querySelector('.router-message-content li strong')?.textContent).toBe('1/1');
    expect(host.querySelector('.router-message-content li code')?.textContent).toBe('redis-store');
    expect(host.querySelector('.router-message-content pre code')?.textContent).toContain('replicas: 2');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('shows quick prompt chips when empty and guides unauthenticated desktop control-plane sessions', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const api = new RestApiClient('/api/v1');
  const setPage = vi.fn();
  const onScope = vi.fn();
  const baseContext: ConsoleContextValue = {
    api,
    state: createInitialState({ ...initialSnapshot, routerTimeline: [] }),
    isMock: false,
    connection: 'connected',
    controlPlane: undefined,
    setControlPlane: vi.fn(),
    page: 'agent',
    setPage,
    selectThread: vi.fn(),
    runWatchdogDrill: vi.fn(),
    approve: vi.fn(),
    rejectAndReplan: vi.fn(),
  };
  try {
    await act(async () => root.render(createElement(ConsoleContext.Provider, { value: baseContext },
      createElement(RouterConversation, {
        location: null, scope: initialSnapshot.threads[0], onScope, onOpenWorker: vi.fn(), onOpenIncident: vi.fn(),
        onOpenSession: vi.fn(), workerNames: new Map(),
      }))));

    const chip = host.querySelector<HTMLButtonElement>('.router-suggestion-chip')!;
    expect(chip).toBeTruthy();
    await act(async () => chip.click());
    expect(host.querySelector<HTMLTextAreaElement>('#router-draft')!.value).toBe(chip.textContent);

    const clearScope = host.querySelector<HTMLButtonElement>('.router-scope-bar button')!;
    await act(async () => clearScope.click());
    expect(onScope).toHaveBeenCalledWith('');

    await act(async () => root.render(createElement(ConsoleContext.Provider, {
      value: {
        ...baseContext,
        connection: 'disconnected',
        controlPlane: { config: { apiUrl: 'https://podpond.127.0.0.1.sslip.io:28443/api/v1', issuer: 'https://login.example', clientId: 'podpond-desktop' }, session: null, loopbackDevelopment: false },
      },
    }, createElement(RouterConversation, {
      location: null, onScope, onOpenWorker: vi.fn(), onOpenIncident: vi.fn(),
      onOpenSession: vi.fn(), workerNames: new Map(),
    }))));

    const settingsBtn = host.querySelector<HTMLButtonElement>('.router-auth-banner button')!;
    expect(settingsBtn).toBeTruthy();
    await act(async () => settingsBtn.click());
    expect(setPage).toHaveBeenCalledWith('settings');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('supports switching permission mode, thinking level with mascot logo, and attaching context files', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear();
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const api = new RestApiClient('/api/v1');
  const submit = vi.spyOn(api, 'submitRouterTasks').mockResolvedValue({ threadIds: ['T-attach'] });
  const setActiveRelayModel = vi.spyOn(api, 'setActiveRelayModel').mockResolvedValue({ activeModel: 'deepseek-pro' });
  let finishOptimize: ((val: { text: string; model: string; latencyMs: number }) => void) | null = null;
  let capturedOnDelta: ((delta: string, accumulated: string) => void) | undefined;
  let lastOptimizeReq: { userInput: string; model?: string } | null = null;
  const optimizePrompt = vi.spyOn(api, 'optimizePrompt').mockImplementation(
    (req, _signal, onDelta) => new Promise(resolve => {
      lastOptimizeReq = req;
      capturedOnDelta = onDelta;
      finishOptimize = resolve;
    }),
  );
  const setAuthorizationPolicy = vi.fn().mockResolvedValue({ mode: 'full_auto', timeoutSeconds: 60 });
  const baseContext: ConsoleContextValue = {
    api,
    state: createInitialState({
      ...initialSnapshot,
      routerTimeline: [{
        id: 'user-with-context',
        kind: 'message',
        role: 'user',
        timestamp: '22:01:00.000',
        text: '检查 order-api',
        thinkingLevel: 'high',
        model: 'deepseek-flash',
        attachments: [{ name: 'crash.log', kind: 'text', size: 120, preview: 'OOMKilled exit code 137' }],
      }],
    }),
    isMock: false,
    connection: 'connected',
    availability: {
      cluster: 'ready',
      modelRelay: 'online',
      activeModel: 'deepseek-flash',
      models: [
        { id: 'deepseek-flash', label: 'deepseek-flash' },
        { id: 'deepseek-pro', label: 'deepseek-pro' },
      ],
    },
    controlPlane: undefined,
    setControlPlane: vi.fn(),
    page: 'agent',
    setPage: vi.fn(),
    selectThread: vi.fn(),
    runWatchdogDrill: vi.fn(),
    approve: vi.fn(),
    rejectAndReplan: vi.fn(),
    setAuthorizationPolicy,
  };
  try {
    await act(async () => root.render(createElement(ConsoleContext.Provider, { value: baseContext },
      createElement(RouterConversation, {
        location: null, onScope: vi.fn(), onOpenWorker: vi.fn(), onOpenIncident: vi.fn(),
        onOpenSession: vi.fn(), workerNames: new Map(),
      }))));

    expect(host.querySelector('.router-msg-thinking-pill')?.textContent).toBe('deepseek-flash · high');
    const historyChip = host.querySelector<HTMLButtonElement>('.router-msg-attachment-chip')!;
    expect(historyChip.textContent).toContain('crash.log');
    await act(async () => historyChip.click());
    expect(host.querySelector('.router-attachment-preview')?.textContent).toContain('OOMKilled exit code 137');

    // 1. Open Codex-style picker, verify left thinking badge, outside click dismiss, and unified deepseek-flash/pro options
    await act(async () => host.querySelector<HTMLButtonElement>('.cx-chip--model')!.click());
    let picker = host.querySelector<HTMLElement>('.cx-mp')!;
    expect(picker).toBeTruthy();
    expect(picker.querySelector('.cx-mp__simple-badge')).toBeTruthy();
    expect(picker.textContent).not.toContain('思考强度');
    expect(picker.textContent).not.toContain('选择模型');
    expect(picker.textContent).not.toContain('标准');

    const slider = picker.querySelector<HTMLElement>('[role="slider"]')!;
    await act(async () => slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })));
    expect(localStorage.getItem('podpond.agent.thinking-level')).toBe('ultra');
    expect(host.querySelector('.cx-effort__text[data-active="true"]')?.textContent).toBe('ultra');

    // Clicking composer textarea or page background closes the popover immediately
    const draftTextarea = host.querySelector<HTMLTextAreaElement>('#router-draft')!;
    await act(async () => {
      draftTextarea.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(host.querySelector('.cx-mp')).toBeNull();

    // Re-open, expand unified models (only flash & pro), and select deepseek-pro
    await act(async () => host.querySelector<HTMLButtonElement>('.cx-chip--model')!.click());
    picker = host.querySelector<HTMLElement>('.cx-mp')!;
    const toggle = picker.querySelector<HTMLButtonElement>('.cx-mp__toggle')!;
    await act(async () => toggle.click());
    expect(picker.querySelector('.cx-mp__menu')?.getAttribute('data-expanded')).toBe('true');
    const modelItems = Array.from(picker.querySelectorAll<HTMLButtonElement>('.cx-mp__item'));
    expect(modelItems.map(btn => btn.textContent)).toEqual(['deepseek-flash', 'deepseek-pro']);
    const proBtn = modelItems.find(btn => btn.textContent === 'deepseek-pro')!;
    await act(async () => proBtn.click());
    expect(setActiveRelayModel).toHaveBeenCalledWith('deepseek-pro');
    expect(localStorage.getItem('podpond.agent.model')).toBe('deepseek-pro');
    expect(host.querySelector('.cx-chip__value--model')?.textContent).toBe('deepseek-pro');

    // 2. Switch permission mode using Focus-style permission menu
    await act(async () => host.querySelector<HTMLButtonElement>('.router-policy-chip')!.click());
    expect(host.querySelector('.cx-permission-menu__content')).toBeTruthy();
    const policyRadios = Array.from(host.querySelectorAll<HTMLButtonElement>('.router-policy-option'));
    await act(async () => policyRadios.find(btn => btn.textContent?.includes('全自动模型审批'))!.click());
    expect(setAuthorizationPolicy).toHaveBeenCalledWith({ mode: 'full_auto', timeoutSeconds: 60 });

    // 3. Test `/` slash command menu and keyboard navigation
    async function typeDraft(value: string) {
      const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      await act(async () => {
        setValue.call(draftTextarea, value);
        draftTextarea.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }
    await typeDraft('/');
    const slashMenu = host.querySelector<HTMLElement>('.cx-slash-menu')!;
    expect(slashMenu).toBeTruthy();
    expect(slashMenu.querySelectorAll('.cx-slash-menu__item').length).toBe(4);
    await act(async () => {
      draftTextarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    });
    await act(async () => {
      draftTextarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(submit).not.toHaveBeenCalled();
    expect(draftTextarea.value).toBe('检查 order-api 的日志和近期事件');
    expect(host.querySelector('.cx-slash-menu')).toBeNull();

    // 4. Test dsh-prompt-for-me Sparkles streaming optimize button & Ctrl+Z undo / Ctrl+Y redo
    await typeDraft('看下 order-api');
    const pfmButton = host.querySelector<HTMLButtonElement>('.dsh-pfm-button')!;
    const composerForm = host.querySelector<HTMLFormElement>('form.router-composer')!;
    expect(pfmButton.disabled).toBe(false);
    await act(async () => {
      pfmButton.click();
    });
    expect(optimizePrompt).toHaveBeenCalledOnce();
    expect(composerForm.classList.contains('is-optimizing')).toBe(true);
    await act(async () => {
      capturedOnDelta?.('```markdown\n全面检查 order-api', '```markdown\n全面检查 order-api');
    });
    expect(draftTextarea.value).toBe('全面检查 order-api');
    await act(async () => {
      finishOptimize?.({
        text: `全面检查 order-api 的 Pod 状态、容器日志及近期事件，确认是否存在重启或资源瓶颈。（基于：${lastOptimizeReq?.userInput ?? ''}）`,
        model: lastOptimizeReq?.model || 'deepseek-pro',
        latencyMs: 120,
      });
    });
    expect(composerForm.classList.contains('is-optimizing')).toBe(false);
    expect(draftTextarea.value).toContain('全面检查 order-api 的 Pod 状态');
    await act(async () => {
      draftTextarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
    });
    expect(draftTextarea.value).toBe('看下 order-api');
    await act(async () => {
      draftTextarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', ctrlKey: true, bubbles: true, cancelable: true }));
    });
    expect(draftTextarea.value).toContain('全面检查 order-api 的 Pod 状态');

    // 5. Attach a YAML context file via Focus `+` button's hidden input and submit
    expect(host.querySelector('.cx-composer__icon-button')).toBeTruthy();
    await typeDraft('');
    const fileInput = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    const yamlFile = new File(['apiVersion: v1\nkind: Pod\nmetadata:\n  name: order-api-pod'], 'order-api.yaml', { type: 'application/yaml' });
    Object.defineProperty(yamlFile, 'text', { value: async () => 'apiVersion: v1\nkind: Pod\nmetadata:\n  name: order-api-pod' });
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [yamlFile] });
    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(host.querySelector('.router-attachment-chip')?.textContent).toContain('order-api.yaml');

    const sendBtn = host.querySelector<HTMLButtonElement>('[aria-label="发送给 Router"]')!;
    expect(sendBtn.disabled).toBe(false);
    await act(async () => sendBtn.click());

    expect(submit).toHaveBeenCalledWith({
      message: expect.stringContaining('order-api'),
      thinkingLevel: 'ultra',
      model: 'deepseek-pro',
      attachments: [{
        name: 'order-api.yaml',
        kind: 'text',
        mimeType: 'application/yaml',
        size: yamlFile.size,
        content: 'apiVersion: v1\nkind: Pod\nmetadata:\n  name: order-api-pod',
      }],
    });
    expect(host.querySelector('.router-attachment-chip')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('gates order-api task-group ProposalForm on API support and does not hijack native textarea undo after manual edits or submit', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear();
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const resolvedOrderTask = {
    ...structuredClone(initialSnapshot.threads[0]),
    id: 'T-order-done',
    target: 'order-api',
    status: 'resolved' as const,
    outcome: undefined,
    pendingApproval: null,
    routerTurnThreadId: 'T-order-done',
    routerResult: '诊断完成',
  };
  const snapshot = {
    ...structuredClone(initialSnapshot),
    capabilities: { scaleApproval: true, remediationApproval: true, normaWorker: true },
    threads: [resolvedOrderTask],
    routerTimeline: [{
      id: 'turn-1',
      kind: 'message' as const,
      role: 'user' as const,
      timestamp: '22:02:00.000',
      text: '排查 order-api',
      threadId: 'T-order-done',
      threadIds: ['T-order-done'],
    }],
  };
  const submitRouterTasks = vi.fn().mockResolvedValue({ threadIds: ['T-new'] });
  const api = {
    submitRouterTasks,
    createDiagnosticTask: vi.fn(),
    getConsoleSnapshot: vi.fn(),
    getThread: vi.fn(),
    getSessionHistory: vi.fn(),
    getPodLogs: vi.fn(),
    subscribeStream: vi.fn(() => () => undefined),
    approveAction: vi.fn(),
    rejectAndReplan: vi.fn(),
    getSpillLog: vi.fn(),
  };
  const context: ConsoleContextValue = {
    api,
    state: createInitialState(snapshot),
    isMock: false,
    connection: 'connected',
    controlPlane: undefined,
    setControlPlane: vi.fn(),
    page: 'agent',
    setPage: vi.fn(),
    selectThread: vi.fn(),
    runWatchdogDrill: vi.fn(),
    approve: vi.fn(),
    rejectAndReplan: vi.fn(),
  };

  try {
    await act(async () => root.render(createElement(ConsoleContext.Provider, { value: context },
      createElement(RouterConversation, {
        location: null, onScope: vi.fn(), onOpenWorker: vi.fn(), onOpenIncident: vi.fn(),
        onOpenSession: vi.fn(), workerNames: new Map(),
      }))));

    expect(host.querySelector('.router-proposal-form')).toBeNull();

    const textarea = host.querySelector<HTMLTextAreaElement>('#router-draft')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    async function type(val: string) {
      await act(async () => {
        setValue.call(textarea, val);
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }
    await type('/');
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(textarea.value).toBe('全面排查 order-api');

    await type('全面排查 order-api 内存泄漏细节');
    let undoEvent!: KeyboardEvent;
    await act(async () => {
      undoEvent = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true });
      textarea.dispatchEvent(undoEvent);
    });
    expect(undoEvent.defaultPrevented).toBe(false);
    expect(textarea.value).toBe('全面排查 order-api 内存泄漏细节');

    await type('/');
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(submitRouterTasks).toHaveBeenCalledTimes(1);
    expect(textarea.value).toBe('');
    let postSubmitUndo!: KeyboardEvent;
    await act(async () => {
      postSubmitUndo = new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true });
      textarea.dispatchEvent(postSubmitUndo);
    });
    expect(postSubmitUndo.defaultPrevented).toBe(false);
    expect(textarea.value).toBe('');
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
