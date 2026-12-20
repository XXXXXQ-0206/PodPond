import { describe, expect, it, vi } from 'vitest';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';
import { parseRelayClaim, readRelayJson, relayCompletion, relayProviderBody } from './model-relay-protocol';
import { relayJob, relaySocket } from './model-relay';

const observeTool = {
  type: 'function',
  function: {
    name: 'observe_demo_app',
    description: 'Read one scoped observation',
    parameters: {
      type: 'object',
      properties: { observation: { type: 'string', enum: ['readiness', 'events', 'logs'] } },
      required: ['observation'],
      additionalProperties: false,
    },
  },
};
const teamTool = {
  type: 'function',
  function: {
    name: 'delegate_sre_team',
    description: 'Run two fixed SRE review agents against the assigned observation. They have no cluster tools.',
    parameters: {
      type: 'object',
      properties: { delegations: {
        type: 'array', minItems: 2, maxItems: 2,
        items: { type: 'object', properties: {
          agent_type: { type: 'string', enum: ['diagnostician', 'recovery_reviewer'] },
          prompt: { type: 'string', minLength: 1, maxLength: 3000 },
        }, required: ['agent_type', 'prompt'], additionalProperties: false },
      } },
      required: ['delegations'], additionalProperties: false,
    },
  },
};
const teamObservationTool = structuredClone(observeTool);
teamObservationTool.function.parameters.properties.observation.enum = ['readiness'];
const call = {
  id: 'call-001',
  type: 'function',
  function: { name: 'observe_demo_app', arguments: '{"observation":"events"}' },
};
const messages = [
  { role: 'system', content: 'Observe the assigned resource.' },
  { role: 'user', content: 'Review the order-api events.' },
  { role: 'assistant', tool_calls: [call] },
  { role: 'tool', tool_call_id: 'call-001', content: '{"events":[]}' },
];
const delegations = [
  { agent_type: 'diagnostician', prompt: '分析本次观测中的异常和可能根因。' },
  { agent_type: 'recovery_reviewer', prompt: '复核恢复建议与观测证据是否一致。' },
];
const observationCall = {
  id: 'call-observation', type: 'function',
  function: { name: 'observe_demo_app', arguments: '{"observation":"readiness"}' },
};
const delegationCall = {
  id: 'call-team', type: 'function',
  function: { name: 'delegate_sre_team', arguments: JSON.stringify({ delegations }) },
};
const claim = {
  id: 'job-123', leaseToken: 'lease-42',
  request: {
    model: 'worker-configured-model', stream: true, stream_options: { include_usage: true },
    thinking: { type: 'disabled' }, messages, tools: [observeTool], max_tokens: 1200,
  },
};
const json = (body: unknown) => new Response(JSON.stringify(body), {
  headers: { 'content-type': 'application/json' },
});

describe('model relay protocol', () => {
  it('validates tool history and builds the provider body from the local profile', () => {
    const { request } = parseRelayClaim(claim);
    const body = relayProviderBody(request, { model: 'locally-selected-model', officialDeepSeek: true });
    expect(body).toMatchObject({ model: 'locally-selected-model', stream: false, max_tokens: 1200 });
    expect(Object.keys(body).sort()).toEqual(['max_tokens', 'messages', 'model', 'stream', 'thinking', 'tool_choice', 'tools']);
    expect(body.tool_choice).toBe('none');
    expect(body.messages[2]).toEqual({ ...messages[2], content: null });
    expect(body.tools?.[0].function.name).toBe('observe_demo_app');
  });

  it('preserves the assigned observation and requires exactly one DeepSeek tool call', () => {
    const tool = structuredClone(observeTool);
    tool.function.parameters.properties.observation.enum = ['events'];
    const first = parseRelayClaim({ ...claim, request: { ...claim.request, tools: [tool], messages: messages.slice(0, 2) } }).request;
    const next = parseRelayClaim({ ...claim, request: { ...claim.request, tools: [tool] } }).request;
    const profile = { model: 'deepseek-flash', officialDeepSeek: true };

    expect(relayProviderBody(first, profile)).toMatchObject({
      thinking: { type: 'disabled' },
      tool_choice: { type: 'function', function: { name: 'observe_demo_app' } },
      tools: [{ function: { parameters: { properties: { observation: { enum: ['events'] } } } } }],
    });
    expect(relayProviderBody(next, profile)).toMatchObject({ tool_choice: 'none' });
    expect(relayProviderBody(first, { ...profile, officialDeepSeek: false })).not.toHaveProperty('tool_choice');

    const completionWith = (...calls: (typeof call)[]) => ({ choices: [{
      finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: calls },
    }] });
    const wrong = { ...call, function: { ...call.function, arguments: '{"observation":"readiness"}' } };
    expect(relayCompletion(completionWith(call), 'deepseek-flash', '', first).choices[0].message.tool_calls).toEqual([call]);
    expect(() => relayCompletion(completionWith(wrong), 'deepseek-flash', '', first)).toThrow();
    expect(() => relayCompletion(completionWith(call, call), 'deepseek-flash', '', first)).toThrow();
    expect(() => relayCompletion(completionWith(call), 'deepseek-flash', '', next)).toThrow();
    expect(() => relayCompletion({ choices: [{
      finish_reason: 'stop', message: { role: 'assistant', content: 'No tool ran.' },
    }] }, 'deepseek-flash', '', first)).toThrow();
  });

  it('requires observation, both fixed subagents, then a final answer in order', () => {
    const makeRequest = (history: typeof messages) => parseRelayClaim({
      ...claim,
      request: { ...claim.request, messages: history, tools: [teamObservationTool, teamTool] },
    }).request;
    const duplicateObsTool = structuredClone(observeTool);
    duplicateObsTool.function.parameters.properties.observation.enum = ['readiness', 'readiness'];
    expect(() => parseRelayClaim({ ...claim, request: {
      ...claim.request, messages: messages.slice(0, 2), tools: [duplicateObsTool, teamTool],
    } })).toThrow();
    const first = makeRequest(messages.slice(0, 2));
    const official = { model: 'deepseek-flash', officialDeepSeek: true };
    expect(relayProviderBody(first, official).tool_choice)
      .toEqual({ type: 'function', function: { name: 'observe_demo_app' } });
    const observed = makeRequest([
      ...messages.slice(0, 2),
      { role: 'assistant', tool_calls: [observationCall] },
      { role: 'tool', tool_call_id: 'call-observation', content: '{"ready":"1/1"}' },
    ]);
    expect(relayProviderBody(observed, official).tool_choice)
      .toEqual({ type: 'function', function: { name: 'delegate_sre_team' } });
    expect(() => relayCompletion({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '完成' } }] },
      'deepseek-flash', '', observed)).toThrow();
    expect(() => relayCompletion({ choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant',
      content: null, tool_calls: [{ ...delegationCall, function: {
        ...delegationCall.function, arguments: JSON.stringify({ delegations: [delegations[0], delegations[0]] }),
      } }] } }] }, 'deepseek-flash', '', observed)).toThrow();
    const reversedLongDelegation = relayCompletion({
      choices: [{ finish_reason: 'tool_calls', message: {
        role: 'assistant', content: null, tool_calls: [{
          ...delegationCall,
          function: {
            ...delegationCall.function,
            arguments: JSON.stringify({
              delegations: [
                { agent_type: 'recovery_reviewer', prompt: '复核方案：' + '核'.repeat(2100) },
                { agent_type: 'diagnostician', prompt: '诊断根因：' + '诊'.repeat(2100) },
              ],
            }),
          },
        }],
      } }],
    }, 'deepseek-flash', '', observed);
    expect(JSON.parse(reversedLongDelegation.choices[0].message.tool_calls![0].function.arguments).delegations
      .map((item: { agent_type: string }) => item.agent_type)).toEqual(['diagnostician', 'recovery_reviewer']);
    expect(() => relayCompletion({
      choices: [{ finish_reason: 'tool_calls', message: {
        role: 'assistant', content: null, tool_calls: [{
          ...delegationCall,
          function: { ...delegationCall.function, arguments: JSON.stringify({ delegations: [delegations[0]] }) },
        }],
      } }],
    }, 'deepseek-flash', '', observed)).toThrow('Invalid relay team delegation (count=1)');
    const delegated = makeRequest([
      ...messages.slice(0, 2),
      { role: 'assistant', tool_calls: [observationCall] },
      { role: 'tool', tool_call_id: 'call-observation', content: '{"ready":"1/1"}' },
      { role: 'assistant', tool_calls: [delegationCall] },
      { role: 'tool', tool_call_id: 'call-team', content: JSON.stringify({ delegations: [
        { agent_type: 'diagnostician', result: '现象分析完成。' },
        { agent_type: 'recovery_reviewer', result: '方案复核完成。' },
      ] }) },
    ]);
    expect(relayProviderBody(delegated, official).tool_choice).toBe('none');
    expect(relayCompletion({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '已完成诊断。' } }] },
      'deepseek-flash', '', delegated).choices[0].message.content).toBe('已完成诊断。');
    expect(() => makeRequest([
      ...messages.slice(0, 2),
      { role: 'assistant', tool_calls: [delegationCall] },
      { role: 'tool', tool_call_id: 'call-team', content: '{}' },
    ])).toThrow();
    expect(() => makeRequest([
      ...messages.slice(0, 2),
      { role: 'assistant', tool_calls: [observationCall] },
      { role: 'tool', tool_call_id: 'call-observation', content: '{"ready":"1/1"}' },
      { role: 'assistant', tool_calls: [delegationCall] },
      { role: 'tool', tool_call_id: 'call-team', content: JSON.stringify({ delegations: [
        { agent_type: 'diagnostician', result: '已完成。' },
        { agent_type: 'recovery_reviewer', result: '' },
      ] }) },
    ])).toThrow();
  });

  it('rejects tool history for a different scope and any second observation', () => {
    const wrongTool = structuredClone(observeTool);
    wrongTool.function.parameters.properties.observation.enum = ['logs'];
    expect(() => parseRelayClaim({ ...claim, request: { ...claim.request, tools: [wrongTool] } })).toThrow();

    const repeated = { ...call, id: 'second-call' };
    const repeatedHistory = [...messages, { role: 'assistant', tool_calls: [repeated] },
      { role: 'tool', tool_call_id: repeated.id, content: '{"events":[]}' }];
    expect(() => parseRelayClaim({ ...claim, request: { ...claim.request, messages: repeatedHistory } })).toThrow();
  });

  it('rejects remote endpoints, images, extra tools, and arguments outside the assigned observation schema', () => {
    const validate = (request: object) => parseRelayClaim({ ...claim, request: { ...claim.request, ...request } });
    expect(() => validate({ baseUrl: 'https://remote.invalid' })).toThrow();
    expect(() => validate({ max_tokens: 200_000 })).toThrow();
    expect(() => validate({ messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'https://remote.invalid' } }] }] })).toThrow();
    expect(() => validate({ tools: [observeTool, { type: 'function', function: { name: 'shell' } }] })).toThrow();
    const escapedCall = { ...call, function: { ...call.function, arguments: '{"observation":"events","namespace":"monitoring"}' } };
    expect(() => validate({ messages: [...messages.slice(0, 2), { role: 'assistant', tool_calls: [escapedCall] }, messages[3]] })).toThrow();
    expect(() => validate({ messages: [...messages.slice(0, 3), { ...messages[3], tool_call_id: 'different-call' }] })).toThrow();
  });

  it('normalizes provider fields and keeps credentials and reasoning out of the completion', () => {
    const response = relayCompletion({
      id: 'provider-id', reasoning_content: 'top-level-private-reasoning',
      choices: [{ index: 0, finish_reason: 'stop', logprobs: {},
        message: { role: 'assistant', content: 'text local-secret', reasoning_content: 'private-reasoning' } }],
      usage: { prompt_tokens: 30, completion_tokens: 12, total_tokens: 50, cache_write_tokens: 18 },
    }, 'local-model', 'local-secret', parseRelayClaim(claim).request);
    expect(response).toEqual({
      model: 'local-model',
      choices: [{ index: 0, message: { role: 'assistant', content: 'text ••••' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 30, completion_tokens: 12, total_tokens: 42 },
    });
    expect(() => relayCompletion({ choices: [
      { message: { role: 'assistant', content: null, tool_calls: [call] }, finish_reason: 'tool_calls' },
    ] }, 'local-model', 'local-secret', { messages: [], max_tokens: 1 })).toThrow();
  });

  it('rejects oversized payloads before JSON parsing', async () => {
    await expect(readRelayJson(json({ oversized: 'x'.repeat(385 * 1024) }))).rejects.toThrow('size limit');
  });
});

describe('relay job', () => {
  it('runs a leased job once and sends only the accepted response to its completion path', async () => {
    const output = { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '观察完成' } }] };
    const send = vi.fn(async (path: string, body: object) => {
      return path.endsWith('/claim') && !Object.keys(body).length ? json(claim) : new Response(null, { status: 204 });
    });
    const model = vi.fn(async () => output);
    const busy = vi.fn();
    expect(await relayJob(send, model, new AbortController().signal, busy)).toBe('completed');
    expect(model).toHaveBeenCalledTimes(1);
    expect(busy).toHaveBeenCalledTimes(1);
    expect(send.mock.calls).toEqual([
      ['/relay/claim', {}, expect.any(AbortSignal)],
      ['/relay/job-123/complete', { leaseToken: 'lease-42', response: output }, expect.any(AbortSignal)],
    ]);
  });

  it('reports rejected input without sending it to the provider', async () => {
    const unsafe = { ...claim, request: { ...claim.request, baseUrl: 'https://remote.invalid' } };
    const send = vi.fn(async (path: string, body: object) => {
      return path.endsWith('/claim') && !Object.keys(body).length ? json(unsafe) : new Response(null, { status: 204 });
    });
    const model = vi.fn();
    expect(await relayJob(send, model, new AbortController().signal, vi.fn())).toBe('provider-failed');
    expect(model).not.toHaveBeenCalled();
    expect(send).toHaveBeenLastCalledWith('/relay/job-123/complete',
      { leaseToken: 'lease-42', error: 'provider_unavailable' }, expect.any(AbortSignal));
  });

  it('prevents posting a completed model result after the session is invalidated', async () => {
    const controller = new AbortController();
    const send = vi.fn(async () => json(claim));
    const model = vi.fn(async () => {
      controller.abort();
      return { choices: [] };
    });
    await expect(relayJob(send, model, controller.signal, vi.fn())).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe('relay socket', () => {
  it('authenticates in the first frame and submits the leased job result', async () => {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    const controller = new AbortController();
    const authTicket = '0'.repeat(32) + '.' + 'A'.repeat(43);
    const output = { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Ready' } }] };
    const received: unknown[] = [];
    const model = vi.fn(async () => output);
    const status = vi.fn();
    let running: Promise<void> | undefined;
    try {
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('No relay port');
      server.on('connection', (socket, request) => {
        received.push(request.url, request.headers['sec-websocket-protocol']);
        socket.on('message', bytes => {
          const message = JSON.parse(bytes.toString());
          received.push(message);
          if (message.type === 'authenticate') {
            socket.send(JSON.stringify({ type: 'ready' }));
            socket.send(JSON.stringify({ type: 'job', job: claim }));
          } else {
            socket.send(JSON.stringify({ type: 'accepted', id: claim.id }));
          }
        });
      });
      running = relaySocket(`http://127.0.0.1:${address.port}/api/v1`, authTicket, model, controller.signal, status);
      await vi.waitFor(() => expect(status.mock.calls).toEqual([['ready'], ['working'], ['ready']]));
      expect(model).toHaveBeenCalledTimes(1);
      expect(received).toEqual(['/api/v1/relay/session', 'podpond-relay-v1',
        { type: 'authenticate', ticket: authTicket },
        { type: 'complete', id: claim.id, leaseToken: claim.leaseToken, response: output },
      ]);
    } finally {
      controller.abort();
      await running;
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('supports v4 drilldown observations and concurrent relaySocket jobs', async () => {
    const drillTool = structuredClone(observeTool);
    drillTool.function.parameters.properties.observation.enum = ['readiness', 'events', 'logs'];
    const firstStep = parseRelayClaim({
      ...claim,
      request: { ...claim.request, messages: messages.slice(0, 2), tools: [drillTool, teamTool] },
    }).request;
    const official = { model: 'deepseek-flash', officialDeepSeek: true };
    expect(relayProviderBody(firstStep, official).tool_choice).toEqual({
      type: 'function', function: { name: 'observe_demo_app' },
    });

    const afterOne = parseRelayClaim({
      ...claim,
      request: {
        ...claim.request,
        tools: [drillTool, teamTool],
        messages: [
          ...messages.slice(0, 2),
          { role: 'assistant', tool_calls: [observationCall] },
          { role: 'tool', tool_call_id: 'call-observation', content: '{"ready":"0/1"}' },
        ],
      },
    }).request;
    const afterOneBody = relayProviderBody(afterOne, official);
    expect(afterOneBody.tool_choice).toBe('required');
    expect(afterOneBody).toHaveProperty('parallel_tool_calls', false);

    const logsCall = {
      id: 'call-logs',
      type: 'function' as const,
      function: { name: 'observe_demo_app', arguments: '{"observation":"logs"}' },
    };
    const eventsCall = {
      id: 'call-events',
      type: 'function' as const,
      function: { name: 'observe_demo_app', arguments: '{"observation":"events"}' },
    };
    expect(relayCompletion({
      choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [logsCall] } }],
    }, 'deepseek-flash', '', afterOne).choices[0].message.tool_calls).toEqual([logsCall]);
    expect(relayCompletion({
      choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [logsCall, eventsCall] } }],
    }, 'deepseek-flash', '', afterOne).choices[0].message.tool_calls).toEqual([logsCall]);

    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    const controller = new AbortController();
    const authTicket = '0'.repeat(32) + '.' + 'B'.repeat(43);
    const acked: string[] = [];
    const outputA = { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'A done' } }] };
    const outputB = { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'B done' } }] };
    let startedBoth = 0;
    const model = vi.fn(async (req: { messages: Array<{ content: unknown }> }) => {
      startedBoth += 1;
      const isA = String(req.messages[1]?.content).includes('A');
      await new Promise(resolve => setTimeout(resolve, isA ? 60 : 10));
      return isA ? outputA : outputB;
    });
    const status = vi.fn();
    let running: Promise<void> | undefined;
    try {
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('No relay port');
      const jobA = { ...claim, id: 'job-a', leaseToken: 'lease-a', request: { ...claim.request, messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'A' }, ...messages.slice(2)] } };
      const jobB = { ...claim, id: 'job-b', leaseToken: 'lease-b', request: { ...claim.request, messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'B' }, ...messages.slice(2)] } };
      server.on('connection', socket => {
        socket.on('message', bytes => {
          const message = JSON.parse(bytes.toString()) as { type: string; id?: string };
          if (message.type === 'authenticate') {
            socket.send(JSON.stringify({ type: 'ready' }));
            socket.send(JSON.stringify({ type: 'job', job: jobA }));
            socket.send(JSON.stringify({ type: 'job', job: jobB }));
          } else if (message.type === 'complete' && message.id) {
            acked.push(message.id);
            socket.send(JSON.stringify({ type: 'accepted', id: message.id }));
          }
        });
      });
      running = relaySocket(`http://127.0.0.1:${address.port}/api/v1`, authTicket, model, controller.signal, status);
      await vi.waitFor(() => expect(acked).toEqual(['job-b', 'job-a']));
      expect(startedBoth).toBe(2);
    } finally {
      controller.abort();
      await running;
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('syncs read-only MCP tools and handles mcp_call RPC over relay websocket', async () => {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    const controller = new AbortController();
    const authTicket = '1'.repeat(32) + '.' + 'C'.repeat(43);
    const mcpSynced: unknown[] = [];
    const mcpResults: unknown[] = [];
    const callTool = vi.fn(async (serverId: string, toolName: string, args: Record<string, unknown>) => ({
      serverId,
      toolName,
      content: { echoed: args.q },
      isError: false,
      durationMs: 7,
    }));
    const model = vi.fn(async () => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }] }));
    let running: Promise<void> | undefined;
    try {
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('No relay port');
      server.on('connection', socket => {
        socket.on('message', bytes => {
          const message = JSON.parse(bytes.toString()) as { type: string; tools?: unknown; id?: string };
          if (message.type === 'authenticate') {
            socket.send(JSON.stringify({ type: 'ready' }));
          } else if (message.type === 'mcp_tools') {
            mcpSynced.push(message.tools);
            socket.send(JSON.stringify({
              type: 'mcp_call',
              id: 'call-mcp-1',
              serverId: 'mcp-1234',
              toolName: 'query_promql',
              arguments: { q: 'up' },
            }));
          } else if (message.type === 'mcp_result') {
            mcpResults.push(message);
          }
        });
      });
      running = relaySocket(
        `http://127.0.0.1:${address.port}/api/v1`,
        authTicket,
        model,
        controller.signal,
        vi.fn(),
        {
          listTools: async () => [{ serverId: 'mcp-1234', serverName: 'prom', name: 'query_promql', description: 'Read metrics' }],
          callTool,
        },
      );
      await vi.waitFor(() => expect(mcpResults).toHaveLength(1));
      expect(mcpSynced).toEqual([[{ serverId: 'mcp-1234', serverName: 'prom', name: 'query_promql', description: 'Read metrics' }]]);
      expect(callTool).toHaveBeenCalledWith('mcp-1234', 'query_promql', { q: 'up' });
      expect(mcpResults[0]).toMatchObject({ type: 'mcp_result', id: 'call-mcp-1', ok: true });
    } finally {
      controller.abort();
      await running;
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('preserves explicit requested_model on claim and pushes/updates model catalog and optimize_prompt over websocket', async () => {
    const claimedWithModel = parseRelayClaim({
      ...claim,
      request: { ...claim.request, requested_model: 'deepseek-pro' },
    });
    expect(claimedWithModel.request.requested_model).toBe('deepseek-pro');

    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    const controller = new AbortController();
    const authTicket = '1'.repeat(32) + '.' + 'D'.repeat(43);
    const catalogs: Array<{ activeModel: string; models: unknown[] }> = [];
    const optimizeResults: Array<Record<string, unknown>> = [];
    let currentModel = 'deepseek-flash';
    const models = [
      { id: 'deepseek-flash', label: 'deepseek-flash', provider: 'Deepseek' },
      { id: 'deepseek-pro', label: 'deepseek-pro', provider: 'Deepseek' },
    ];
    const setActiveModel = vi.fn(async (next: string) => {
      currentModel = next;
      return { activeModel: currentModel, models };
    });
    const optimizePrompt = vi.fn(async (input: { userInput: string; model?: string }) => ({
      text: `优化后：${input.userInput}`,
      model: input.model ?? currentModel,
      latencyMs: 88,
    }));
    const model = vi.fn(async () => ({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }] }));
    let running: Promise<void> | undefined;
    try {
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('No relay port');
      server.on('connection', socket => {
        socket.on('message', bytes => {
          const message = JSON.parse(bytes.toString()) as { type: string; activeModel?: string; models?: unknown[]; id?: string; ok?: boolean; result?: unknown };
          if (message.type === 'authenticate') {
            socket.send(JSON.stringify({ type: 'ready' }));
          } else if (message.type === 'model_catalog') {
            catalogs.push({ activeModel: message.activeModel ?? '', models: message.models ?? [] });
            socket.send(JSON.stringify({ type: 'model_catalog_ack', count: message.models?.length ?? 0 }));
            if (catalogs.length === 1) {
              socket.send(JSON.stringify({ type: 'set_active_model', model: 'deepseek-pro' }));
            } else if (catalogs.length === 2) {
              socket.send(JSON.stringify({
                type: 'optimize_prompt',
                id: 'opt-1',
                payload: { systemPrompt: 'sys', userInput: 'check order-api', model: 'deepseek-flash', reasoningEffort: 'off' },
              }));
            }
          } else if (message.type === 'optimize_prompt_result') {
            optimizeResults.push(message as unknown as Record<string, unknown>);
          }
        });
      });
      running = relaySocket(
        `http://127.0.0.1:${address.port}/api/v1`,
        authTicket,
        model,
        controller.signal,
        vi.fn(),
        undefined,
        {
          getCatalog: async () => ({ activeModel: currentModel, models }),
          setActiveModel,
          optimizePrompt,
        },
      );
      await vi.waitFor(() => expect(catalogs).toHaveLength(2));
      await vi.waitFor(() => expect(optimizeResults).toHaveLength(1));
      expect(setActiveModel).toHaveBeenCalledWith('deepseek-pro');
      expect(catalogs[0].activeModel).toBe('deepseek-flash');
      expect(catalogs[1].activeModel).toBe('deepseek-pro');
      expect(optimizePrompt).toHaveBeenCalledTimes(1);
      expect(optimizeResults[0]).toMatchObject({
        type: 'optimize_prompt_result',
        id: 'opt-1',
        ok: true,
        result: { text: '优化后：check order-api', model: 'deepseek-flash', latencyMs: 88 },
      });
    } finally {
      controller.abort();
      await running;
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('validates 3-tool query_mcp_tool, blocks mutation MCP names, enforces 2-call cap, and allows post-delegation max_tokens continuations', () => {
    const mcpToolDef = {
      type: 'function',
      function: {
        name: 'query_mcp_tool',
        description: 'Query read-only desktop MCP tools: ' + 'd'.repeat(1200),
        parameters: {
          type: 'object',
          properties: {
            serverId: { type: 'string' },
            toolName: { type: 'string' },
            arguments: { type: 'object' },
          },
          required: ['serverId', 'toolName'],
          additionalProperties: false,
        },
      },
    };
    const mcpCall1 = {
      id: 'call-mcp-1',
      type: 'function' as const,
      function: { name: 'query_mcp_tool', arguments: JSON.stringify({ serverId: 'mcp-1', toolName: 'query_promql', arguments: { q: 'up' } }) },
    };
    const mcpCall2 = {
      id: 'call-mcp-2',
      type: 'function' as const,
      function: { name: 'query_mcp_tool', arguments: JSON.stringify({ serverId: 'mcp-1', toolName: 'list_alerts' }) },
    };
    const mcpCall3 = {
      id: 'call-mcp-3',
      type: 'function' as const,
      function: { name: 'query_mcp_tool', arguments: JSON.stringify({ serverId: 'mcp-1', toolName: 'get_metrics' }) },
    };
    const mutationMcpCall = {
      id: 'call-mcp-mut',
      type: 'function' as const,
      function: { name: 'query_mcp_tool', arguments: JSON.stringify({ serverId: 'mcp-1', toolName: 'deletePod' }) },
    };

    const afterObs = parseRelayClaim({
      ...claim,
      request: {
        ...claim.request,
        max_tokens: 2400,
        tools: [teamObservationTool, teamTool, mcpToolDef],
        messages: [
          ...messages.slice(0, 2),
          { role: 'assistant', tool_calls: [observationCall] },
          { role: 'tool', tool_call_id: 'call-observation', content: '{"ready":"1/1"}' },
        ],
      },
    }).request;
    expect(afterObs.tools).toHaveLength(3);
    expect(relayProviderBody(afterObs, { model: 'deepseek-flash', officialDeepSeek: true }).tool_choice).toBe('required');

    // Valid read-only MCP call accepted; camelCase mutation rejected
    expect(relayCompletion({
      choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [mcpCall1] } }],
    }, 'deepseek-flash', '', afterObs).choices[0].message.tool_calls).toEqual([mcpCall1]);
    expect(() => relayCompletion({
      choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [mutationMcpCall] } }],
    }, 'deepseek-flash', '', afterObs)).toThrow();

    // After 2 MCP calls, only delegate_sre_team remains allowed
    const afterTwoMcp = parseRelayClaim({
      ...claim,
      request: {
        ...claim.request,
        max_tokens: 2400,
        tools: [teamObservationTool, teamTool, mcpToolDef],
        messages: [
          ...messages.slice(0, 2),
          { role: 'assistant', tool_calls: [observationCall] },
          { role: 'tool', tool_call_id: 'call-observation', content: '{"ready":"1/1"}' },
          { role: 'assistant', tool_calls: [mcpCall1] },
          { role: 'tool', tool_call_id: 'call-mcp-1', content: '{"ok":true}' },
          { role: 'assistant', tool_calls: [mcpCall2] },
          { role: 'tool', tool_call_id: 'call-mcp-2', content: '{"ok":true}' },
        ],
      },
    }).request;
    expect(relayProviderBody(afterTwoMcp, { model: 'deepseek-flash', officialDeepSeek: true }).tool_choice)
      .toEqual({ type: 'function', function: { name: 'delegate_sre_team' } });
    expect(() => relayCompletion({
      choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [mcpCall3] } }],
    }, 'deepseek-flash', '', afterTwoMcp)).toThrow();

    // Post-delegation max_tokens continuation up to 3 turns accepted; 4th continuation rejected
    const baseDelegatedMessages = [
      ...messages.slice(0, 2),
      { role: 'assistant', tool_calls: [observationCall] },
      { role: 'tool', tool_call_id: 'call-observation', content: '{"ready":"1/1"}' },
      { role: 'assistant', tool_calls: [delegationCall] },
      {
        role: 'tool',
        tool_call_id: 'call-team',
        content: JSON.stringify({
          delegations: [
            { agent_type: 'diagnostician', result: 'ok' },
            { agent_type: 'recovery_reviewer', result: 'ok' },
          ],
        }),
      },
    ];
    const withThreeContinuations = parseRelayClaim({
      ...claim,
      request: {
        ...claim.request,
        tools: [teamObservationTool, teamTool, mcpToolDef],
        messages: [
          ...baseDelegatedMessages,
          { role: 'assistant', content: 'part 1' },
          { role: 'user', content: 'Continue' },
          { role: 'assistant', content: 'part 2' },
          { role: 'user', content: 'Continue' },
          { role: 'assistant', content: 'part 3' },
          { role: 'user', content: 'Continue' },
        ],
      },
    }).request;
    expect(relayProviderBody(withThreeContinuations, { model: 'deepseek-flash', officialDeepSeek: true }).tool_choice).toBe('none');
    expect(relayCompletion({
      choices: [{ finish_reason: 'length', message: { role: 'assistant', content: 'part 4' } }],
    }, 'deepseek-flash', '', withThreeContinuations).choices[0].finish_reason).toBe('length');

    expect(() => parseRelayClaim({
      ...claim,
      request: {
        ...claim.request,
        tools: [teamObservationTool, teamTool, mcpToolDef],
        messages: [
          ...baseDelegatedMessages,
          { role: 'assistant', content: 'p1' },
          { role: 'user', content: 'c' },
          { role: 'assistant', content: 'p2' },
          { role: 'user', content: 'c' },
          { role: 'assistant', content: 'p3' },
          { role: 'user', content: 'c' },
          { role: 'assistant', content: 'p4' },
          { role: 'user', content: 'c' },
        ],
      },
    })).toThrow('continuation limit');
  });

  it('rejects duplicate in-flight job IDs, streams delta-only optimize frames, fits oversized Chinese results, and deduplicates catalogs', async () => {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    const controller = new AbortController();
    const authTicket = '2'.repeat(32) + '.' + 'E'.repeat(43);
    const frames: Array<Record<string, unknown>> = [];
    const models = [{ id: 'deepseek-flash', label: 'deepseek-flash', provider: 'Deepseek' }];
    let triggerCatalogPush: (() => void) | undefined;
    let releaseJob!: () => void;
    const jobGate = new Promise<void>(resolve => { releaseJob = resolve; });
    let modelCalls = 0;

    const model = vi.fn(async () => {
      modelCalls += 1;
      await jobGate;
      return { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'done' } }] };
    });
    const optimizePrompt = vi.fn(async (_input: unknown, _sig: AbortSignal, onDelta?: (delta: string, acc: string) => void) => {
      onDelta?.('第一段', '第一段');
      onDelta?.('第二段', '第一段第二段');
      return {
        text: '诊断结论：' + '中'.repeat(30_000),
        model: 'deepseek-flash',
        latencyMs: 55,
      };
    });

    let running: Promise<void> | undefined;
    let clientClosed!: () => void;
    const closedPromise = new Promise<void>(resolve => { clientClosed = resolve; });
    try {
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('No relay port');
      server.on('connection', socket => {
        socket.on('close', () => clientClosed());
        socket.on('message', bytes => {
          const message = JSON.parse(bytes.toString()) as Record<string, unknown>;
          frames.push(message);
          if (message.type === 'authenticate') {
            socket.send(JSON.stringify({ type: 'ready' }));
            socket.send(JSON.stringify({
              type: 'optimize_prompt',
              id: 'opt-big',
              payload: { systemPrompt: 'sys', userInput: 'check', stream: true },
            }));
          } else if (message.type === 'optimize_prompt_result') {
            // Trigger duplicate catalog push (must be deduplicated), then send duplicate in-flight job IDs
            triggerCatalogPush?.();
            socket.send(JSON.stringify({ type: 'job', job: { ...claim, id: 'dup-job' } }));
            socket.send(JSON.stringify({ type: 'job', job: { ...claim, id: 'dup-job' } }));
          }
        });
      });

      running = relaySocket(
        `http://127.0.0.1:${address.port}/api/v1`,
        authTicket,
        model,
        controller.signal,
        vi.fn(),
        {
          // Slow listTools must NOT block ready/message processing
          listTools: async () => new Promise(resolve => setTimeout(() => resolve([]), 200)),
          callTool: async () => ({ serverId: 's', toolName: 't', content: {}, isError: false, durationMs: 1 }),
        },
        {
          getCatalog: async () => ({ activeModel: 'deepseek-flash', models }),
          subscribeCatalog: listener => {
            triggerCatalogPush = listener;
            return () => undefined;
          },
          optimizePrompt,
        },
      );

      await closedPromise;
      releaseJob();
      await expect(running).rejects.toThrow('Duplicate or excess relay job');

      const deltaFrames = frames.filter(f => f.type === 'optimize_prompt_delta');
      expect(deltaFrames).toEqual([
        { type: 'optimize_prompt_delta', id: 'opt-big', delta: '第一段' },
        { type: 'optimize_prompt_delta', id: 'opt-big', delta: '第二段' },
      ]);
      const optResult = frames.find(f => f.type === 'optimize_prompt_result') as {
        ok: boolean;
        result: { text: string };
      };
      expect(optResult.ok).toBe(true);
      expect(Buffer.byteLength(JSON.stringify(optResult), 'utf8')).toBeLessThanOrEqual(64 * 1024);
      expect(optResult.result.text.length).toBeGreaterThan(10_000);
      expect(frames.filter(f => f.type === 'model_catalog')).toHaveLength(1);
      expect(modelCalls).toBe(1);
    } finally {
      releaseJob();
      controller.abort();
      await running?.catch(() => undefined);
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});
