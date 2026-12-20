import { identifier, record } from './control-plane-protocol';
import { readBoundedJson } from './http-utils';
import { isBlockedMutationName } from './mcp-protocol';

const toolName = 'observe_demo_app';
const mcpToolName = 'query_mcp_tool';
const legacyObservations = ['readiness', 'events', 'logs'] as const;
const observationKinds = [...legacyObservations, 'rollout', 'endpoints', 'metrics'] as const;
const maxCompletionTokens = 2400;
const maxDrilldownObservations = 3;
const maxMcpCalls = 2;
const maxContinuationTurns = 3;
const maxToolDescriptionChars = 2048;
const maxRelayMessages = 24;
const maxMessageChars = 64 * 1024;
const maxTotalChars = 128 * 1024;
const mcpToolNamePattern = /^[a-zA-Z0-9_.:/-]{1,128}$/;
export const maxRelayJsonBytes = 384 * 1024;
export const teamRelayScope = 'assigned-observation-v3';
export const drilldownRelayScope = 'assigned-observation-v4';
export const relayScope = drilldownRelayScope;

type Observation = typeof observationKinds[number];
type DelegationType = 'diagnostician' | 'recovery_reviewer';
type ToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } };
type RelayTool = { type: 'function'; function: {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
} };
type AgentDelegation = { agent_type: DelegationType; prompt: string };
type AgentResult = { agent_type: DelegationType; result: string };
type Message =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; content: string; tool_call_id: string };

const observationTool = (scope: readonly Observation[]) => ({
  type: 'function',
  function: {
    name: toolName,
    description: 'Read the assigned demo-app target using one bounded Kubernetes observation.',
    parameters: {
      type: 'object',
      properties: { observation: { type: 'string', enum: scope } },
      required: ['observation'],
      additionalProperties: false,
    },
  },
} as const);

export type RelayRequest = {
  messages: Message[];
  tools?: RelayTool[];
  max_tokens: number;
  requested_model?: string;
};

const maxDelegationPromptChars = 3000;
const delegationRoles: readonly DelegationType[] = ['diagnostician', 'recovery_reviewer'];
const delegationTool: RelayTool = {
  type: 'function',
  function: {
    name: 'delegate_sre_team',
    description: 'Run two fixed SRE review agents against the assigned observation. They have no cluster tools.',
    parameters: {
      type: 'object',
      properties: {
        delegations: {
          type: 'array', minItems: 2, maxItems: 2,
          items: {
            type: 'object',
            properties: {
              agent_type: { type: 'string', enum: delegationRoles },
              prompt: { type: 'string', minLength: 1, maxLength: maxDelegationPromptChars },
            },
            required: ['agent_type', 'prompt'], additionalProperties: false,
          },
        },
      },
      required: ['delegations'], additionalProperties: false,
    },
  },
};

function exactFields(value: Record<string, unknown>, fields: string[]) {
  if (Object.keys(value).some(key => !fields.includes(key))) throw new Error('Invalid relay fields');
}

function boundedText(value: unknown, max: number): string {
  if (typeof value !== 'string' || value.length > max || value.includes('\0')) throw new Error('Invalid relay text');
  return value;
}

function completedAgentResults(content: string): AgentResult[] {
  const envelope = record(JSON.parse(content));
  exactFields(envelope, ['delegations']);
  if (!Array.isArray(envelope.delegations) || envelope.delegations.length !== delegationRoles.length) {
    throw new Error('Invalid relay team result');
  }
  const results = envelope.delegations.map((item, index) => {
    const delegation = record(item);
    exactFields(delegation, ['agent_type', 'result']);
    const role = delegationRoles[index];
    if (delegation.agent_type !== role || typeof delegation.result !== 'string' ||
        !delegation.result.trim() || delegation.result.length > 4_000) {
      throw new Error('Invalid relay team result');
    }
    return { agent_type: role, result: delegation.result };
  });
  return results;
}

const mcpTool = (description?: string): RelayTool => ({
  type: 'function',
  function: {
    name: mcpToolName,
    description: description ?? 'Query an authorized read-only desktop MCP tool after collecting primary Kubernetes observations.',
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
});

function parseSingleToolCall(
  rawCall: unknown,
  tools: readonly RelayTool[],
  allowedNames: readonly string[],
  observedKinds: readonly Observation[],
  expectedIndex: number,
): ToolCall {
  const call = record(rawCall);
  exactFields(call, ['id', 'type', 'function', 'index']);
  if (call.type !== 'function' || (call.index !== undefined && call.index !== expectedIndex)) {
    throw new Error('Invalid relay tool call');
  }
  const fn = record(call.function);
  exactFields(fn, ['name', 'arguments']);
  if (typeof fn.name !== 'string' || !allowedNames.includes(fn.name)) throw new Error('Invalid relay tool');
  const expectedName = fn.name;
  const maxArgChars = expectedName === delegationTool.function.name ? 8192 : 4096;
  const args = record(JSON.parse(boundedText(fn.arguments, maxArgChars)));
  let normalized: Record<string, unknown>;
  if (expectedName === toolName) {
    exactFields(args, ['observation']);
    const assigned = record(record(tools[0].function.parameters).properties).observation;
    const allowed = record(assigned).enum;
    if (typeof args.observation !== 'string' || !Array.isArray(allowed) || !allowed.includes(args.observation) ||
        observedKinds.includes(args.observation as Observation)) {
      throw new Error('Invalid relay observation');
    }
    normalized = { observation: args.observation };
  } else if (expectedName === delegationTool.function.name) {
    exactFields(args, ['delegations']);
    if (!Array.isArray(args.delegations) || args.delegations.length !== delegationRoles.length) {
      const count = Array.isArray(args.delegations) ? args.delegations.length : typeof args.delegations;
      throw new Error(`Invalid relay team delegation (count=${count})`);
    }
    const rawDelegations = args.delegations.map(item => {
      const delegation = record(item);
      exactFields(delegation, ['agent_type', 'prompt']);
      if (typeof delegation.agent_type !== 'string' ||
          !delegationRoles.includes(delegation.agent_type as DelegationType) ||
          typeof delegation.prompt !== 'string' || !delegation.prompt.trim() ||
          delegation.prompt.length > maxDelegationPromptChars) {
        const promptLen = typeof delegation.prompt === 'string' ? delegation.prompt.length : typeof delegation.prompt;
        throw new Error(`Invalid relay team delegation (role=${String(delegation.agent_type)}, promptLen=${promptLen})`);
      }
      return { agent_type: delegation.agent_type as DelegationType, prompt: delegation.prompt.trim() };
    });
    if (new Set(rawDelegations.map(item => item.agent_type)).size !== delegationRoles.length ||
        delegationRoles.some(role => !rawDelegations.some(item => item.agent_type === role))) {
      throw new Error('Incomplete relay team delegation');
    }
    const delegations = delegationRoles.map(role => rawDelegations.find(item => item.agent_type === role)!);
    normalized = { delegations };
  } else if (expectedName === mcpToolName) {
    exactFields(args, ['serverId', 'toolName', 'arguments']);
    const serverId = identifier(args.serverId);
    const targetTool = boundedText(args.toolName, 128).trim();
    if (!mcpToolNamePattern.test(targetTool) || isBlockedMutationName(targetTool)) {
      throw new Error('Invalid relay MCP tool call');
    }
    let mcpArgs: Record<string, unknown> | undefined;
    if (args.arguments !== undefined) {
      mcpArgs = record(args.arguments);
    }
    normalized = { serverId, toolName: targetTool, ...(mcpArgs !== undefined ? { arguments: mcpArgs } : {}) };
  } else throw new Error('Invalid relay tool');
  const id = identifier(call.id);
  if (id.length > 128) throw new Error('Invalid relay tool call identifier');
  return { id, type: 'function', function: {
    name: expectedName, arguments: JSON.stringify(normalized),
  } };
}

function toolCalls(
  input: unknown, tools: readonly RelayTool[] | undefined, allowedNames: readonly string[],
  observedKinds: readonly Observation[],
): ToolCall[] {
  if (!tools || !allowedNames.length || !Array.isArray(input) || !input.length) {
    const count = Array.isArray(input) ? input.length : typeof input;
    throw new Error(`Invalid relay tool calls (count=${count}, allowed=${allowedNames.join(',') || 'none'})`);
  }
  if (input.length === 1) {
    return [parseSingleToolCall(input[0], tools, allowedNames, observedKinds, 0)];
  }
  if (allowedNames.length <= 1 || input.length > 6) {
    throw new Error(`Invalid relay tool calls (count=${input.length}, allowed=${allowedNames.join(',')})`);
  }
  const validCalls = input.map((entry, idx) => parseSingleToolCall(entry, tools, allowedNames, observedKinds, idx));
  return [validCalls[0]];
}

function toolScope(tools: readonly RelayTool[] | undefined): Observation[] {
  if (!tools?.length) return [];
  const params = record(tools[0].function.parameters);
  const obs = record(record(params.properties).observation);
  return Array.isArray(obs.enum) ? (obs.enum as Observation[]) : [];
}

function checkedTools(input: unknown): RelayTool[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > 3) throw new Error('Invalid relay tools');
  const items = input.map(record);
  const item = items[0];
  exactFields(item, ['type', 'function']);
  const fn = record(item.function);
  exactFields(fn, ['name', 'description', 'parameters']);
  if (item.type !== 'function' || fn.name !== toolName) throw new Error('Invalid relay tool');
  if (fn.description !== undefined) boundedText(fn.description, maxToolDescriptionChars);
  const schema = record(fn.parameters);
  exactFields(schema, ['type', 'properties', 'required', 'additionalProperties']);
  const properties = record(schema.properties);
  exactFields(properties, ['observation']);
  const observation = record(properties.observation);
  exactFields(observation, ['type', 'enum']);
  const scope = observation.enum;
  if (schema.type !== 'object' || schema.additionalProperties !== false ||
      !Array.isArray(schema.required) || schema.required.length !== 1 || schema.required[0] !== 'observation' ||
      observation.type !== 'string' || !Array.isArray(scope) ||
      scope.length < 1 || scope.length > observationKinds.length ||
      new Set(scope).size !== scope.length ||
      !scope.every(kind => observationKinds.includes(kind))) {
    throw new Error('Invalid relay observation schema');
  }
  if (items.length === 1 && scope.length !== 1 &&
      !(scope.length === legacyObservations.length && legacyObservations.every(kind => scope.includes(kind)))) {
    throw new Error('Invalid relay observation schema');
  }
  const assignedObservationTool = observationTool(scope as Observation[]);
  if (items.length === 1) return [assignedObservationTool];

  const team = items[1];
  exactFields(team, ['type', 'function']);
  const teamFunction = record(team.function);
  exactFields(teamFunction, ['name', 'description', 'parameters']);
  if (team.type !== 'function' || teamFunction.name !== delegationTool.function.name ||
      teamFunction.description !== delegationTool.function.description) throw new Error('Invalid relay team tool');
  const teamSchema = record(teamFunction.parameters);
  exactFields(teamSchema, ['type', 'properties', 'required', 'additionalProperties']);
  const teamProperties = record(teamSchema.properties);
  exactFields(teamProperties, ['delegations']);
  const delegations = record(teamProperties.delegations);
  exactFields(delegations, ['type', 'minItems', 'maxItems', 'items']);
  const delegationSchema = record(delegations.items);
  exactFields(delegationSchema, ['type', 'properties', 'required', 'additionalProperties']);
  const delegationProperties = record(delegationSchema.properties);
  exactFields(delegationProperties, ['agent_type', 'prompt']);
  const role = record(delegationProperties.agent_type);
  exactFields(role, ['type', 'enum']);
  const prompt = record(delegationProperties.prompt);
  exactFields(prompt, ['type', 'minLength', 'maxLength']);
  if (teamSchema.type !== 'object' || teamSchema.additionalProperties !== false ||
      !Array.isArray(teamSchema.required) || teamSchema.required.length !== 1 || teamSchema.required[0] !== 'delegations' ||
      delegations.type !== 'array' || delegations.minItems !== 2 || delegations.maxItems !== 2 ||
      delegationSchema.type !== 'object' || delegationSchema.additionalProperties !== false ||
      !Array.isArray(delegationSchema.required) || delegationSchema.required.length !== 2 ||
      !delegationSchema.required.includes('agent_type') || !delegationSchema.required.includes('prompt') ||
      role.type !== 'string' || JSON.stringify(role.enum) !== JSON.stringify(delegationRoles) ||
      prompt.type !== 'string' || prompt.minLength !== 1 || prompt.maxLength !== maxDelegationPromptChars) {
    throw new Error('Invalid relay team schema');
  }
  if (items.length === 2) return [assignedObservationTool, delegationTool];

  const mcp = items[2];
  exactFields(mcp, ['type', 'function']);
  const mcpFunction = record(mcp.function);
  exactFields(mcpFunction, ['name', 'description', 'parameters']);
  if (mcp.type !== 'function' || mcpFunction.name !== mcpToolName) throw new Error('Invalid relay MCP tool');
  const mcpDesc = mcpFunction.description === undefined ? undefined : boundedText(mcpFunction.description, maxToolDescriptionChars);
  const mcpSchema = record(mcpFunction.parameters);
  exactFields(mcpSchema, ['type', 'properties', 'required', 'additionalProperties']);
  const mcpProps = record(mcpSchema.properties);
  exactFields(mcpProps, ['serverId', 'toolName', 'arguments']);
  const serverIdSchema = record(mcpProps.serverId);
  const toolNameSchema = record(mcpProps.toolName);
  const argumentsSchema = record(mcpProps.arguments);
  exactFields(serverIdSchema, ['type']);
  exactFields(toolNameSchema, ['type']);
  exactFields(argumentsSchema, ['type']);
  if (mcpSchema.type !== 'object' || mcpSchema.additionalProperties !== false ||
      !Array.isArray(mcpSchema.required) || mcpSchema.required.length !== 2 ||
      !mcpSchema.required.includes('serverId') || !mcpSchema.required.includes('toolName') ||
      serverIdSchema.type !== 'string' || toolNameSchema.type !== 'string' || argumentsSchema.type !== 'object') {
    throw new Error('Invalid relay MCP schema');
  }
  return [assignedObservationTool, delegationTool, mcpTool(mcpDesc)];
}

function allowedNextTools(
  tools: readonly RelayTool[] | undefined,
  observedKinds: readonly Observation[],
  delegated: ReadonlySet<DelegationType>,
  mcpCalls: number,
  continuationTurns: number,
): string[] {
  if (!tools || continuationTurns > 0) return [];
  const scope = toolScope(tools);
  const teamEnabled = tools.some(tool => tool.function.name === delegationTool.function.name);
  const mcpEnabled = tools.some(tool => tool.function.name === mcpToolName);
  const maxObs = teamEnabled ? Math.min(maxDrilldownObservations, scope.length) : 1;
  if (!observedKinds.length) return [toolName];
  if (teamEnabled && delegationRoles.some(role => !delegated.has(role))) {
    const allowed: string[] = [];
    if (observedKinds.length < maxObs) allowed.push(toolName);
    if (mcpEnabled && mcpCalls < maxMcpCalls) allowed.push(mcpToolName);
    allowed.push(delegationTool.function.name);
    return allowed;
  }
  return [];
}

export function parseRelayClaim(raw: unknown) {
  const claim = record(raw);
  exactFields(claim, ['id', 'leaseToken', 'request']);
  const input = record(claim.request);
  exactFields(input, ['messages', 'tools', 'max_tokens', 'model', 'requested_model', 'stream', 'stream_options', 'thinking']);
  if (input.model !== undefined) boundedText(input.model, 128);
  let requestedModel: string | undefined;
  if (input.requested_model !== undefined) {
    const cleanModel = boundedText(input.requested_model, 128).trim();
    if (!/^[A-Za-z0-9._:/-]{1,128}$/.test(cleanModel)) throw new Error('Invalid requested model');
    requestedModel = cleanModel;
  }
  if (input.stream !== undefined && typeof input.stream !== 'boolean') throw new Error('Invalid relay stream flag');
  if (input.stream_options !== undefined) {
    const options = record(input.stream_options);
    exactFields(options, ['include_usage']);
    if (options.include_usage !== true) throw new Error('Invalid relay stream options');
  }
  if (input.thinking !== undefined) {
    const thinking = record(input.thinking);
    exactFields(thinking, ['type']);
    if (thinking.type !== 'disabled') throw new Error('Invalid relay thinking mode');
  }
  if (!Array.isArray(input.messages) || input.messages.length < 1 || input.messages.length > maxRelayMessages) throw new Error('Invalid relay messages');
  const tools = input.tools === undefined ? undefined : checkedTools(input.tools);

  const messages: Message[] = [];
  let totalChars = 0;
  let expectedToolResult: string | undefined;
  const observedKinds: Observation[] = [];
  let mcpCalls = 0;
  let continuationTurns = 0;
  let expectingContinuationUser = false;
  let pendingObservationKind: Observation | undefined;
  let expectedResultName: string | undefined;
  let expectedDelegations: AgentDelegation[] = [];
  const delegated = new Set<DelegationType>();
  for (const [index, rawMessage] of input.messages.entries()) {
    const message = record(rawMessage);
    exactFields(message, ['role', 'content', 'tool_calls', 'tool_call_id']);
    const content = message.content === null || message.content === undefined
      ? null : boundedText(message.content, maxMessageChars);
    totalChars += content?.length ?? 0;
    if (totalChars > maxTotalChars) throw new Error('Relay messages exceed size limit');
    if (message.role === 'tool') {
      const id = identifier(message.tool_call_id);
      if (id !== expectedToolResult || message.tool_calls !== undefined || content === null) throw new Error('Invalid relay tool result');
      messages.push({ role: 'tool', content, tool_call_id: id });
      expectedToolResult = undefined;
      const completedTool = expectedResultName;
      if (completedTool === toolName && pendingObservationKind) observedKinds.push(pendingObservationKind);
      if (completedTool === mcpToolName) mcpCalls += 1;
      if (completedTool === delegationTool.function.name) {
        completedAgentResults(content);
        for (const delegation of expectedDelegations) delegated.add(delegation.agent_type);
      }
      expectedResultName = undefined;
      pendingObservationKind = undefined;
      expectedDelegations = [];
    } else if (!expectedToolResult && message.tool_call_id === undefined) {
      if (message.role === 'assistant') {
        if (expectingContinuationUser) throw new Error('Invalid relay assistant message');
        const nextAllowed = allowedNextTools(tools, observedKinds, delegated, mcpCalls, continuationTurns);
        const calls = message.tool_calls === undefined ? undefined : toolCalls(message.tool_calls, tools, nextAllowed, observedKinds);
        if ((nextAllowed.length && !calls) || (!calls && (!content || !content.trim()))) throw new Error('Invalid relay assistant message');
        if (!calls) {
          continuationTurns += 1;
          if (continuationTurns > maxContinuationTurns) throw new Error('Invalid relay continuation limit');
          expectingContinuationUser = true;
        }
        messages.push({ role: 'assistant', content, ...(calls && { tool_calls: calls }) });
        expectedToolResult = calls?.[0].id;
        expectedResultName = calls?.[0].function.name;
        if (calls?.[0].function.name === toolName) {
          const args = record(JSON.parse(calls[0].function.arguments));
          pendingObservationKind = args.observation as Observation;
        } else if (calls?.[0].function.name === delegationTool.function.name) {
          const args = record(JSON.parse(calls[0].function.arguments));
          expectedDelegations = args.delegations as AgentDelegation[];
        }
      } else if ((message.role === 'user' || (message.role === 'system' && index === 0)) &&
                 message.tool_calls === undefined && content !== null && content.trim()) {
        if (expectingContinuationUser && message.role !== 'user') throw new Error('Invalid relay message sequence');
        if (expectingContinuationUser) expectingContinuationUser = false;
        messages.push({ role: message.role, content });
      } else throw new Error('Invalid relay message role or content');
    } else throw new Error('Invalid relay message sequence');
  }
  if (expectedToolResult || expectingContinuationUser || !messages.some(message => message.role === 'user')) {
    throw new Error('Incomplete relay messages');
  }
  const maxTokens = input.max_tokens ?? 1200;
  if (typeof maxTokens !== 'number' || !Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > maxCompletionTokens) {
    throw new Error('Invalid relay completion budget');
  }
  const request: RelayRequest = { messages, max_tokens: maxTokens };
  if (tools) request.tools = tools;
  if (requestedModel) request.requested_model = requestedModel;
  return { id: identifier(claim.id), leaseToken: identifier(claim.leaseToken), request };
}

function relayProgress(request: RelayRequest) {
  const observedKinds: Observation[] = [];
  const delegated = new Set<DelegationType>();
  let mcpCalls = 0;
  let continuationTurns = 0;
  let pending: ToolCall | undefined;
  for (const message of request.messages) {
    if (message.role === 'assistant') {
      if (message.tool_calls) {
        pending = message.tool_calls[0];
      } else {
        continuationTurns += 1;
      }
      continue;
    }
    if (message.role !== 'tool' || !pending || message.tool_call_id !== pending.id) continue;
    if (pending.function.name === toolName) {
      const args = record(JSON.parse(pending.function.arguments));
      observedKinds.push(args.observation as Observation);
    } else if (pending.function.name === mcpToolName) {
      mcpCalls += 1;
    } else if (pending.function.name === delegationTool.function.name) {
      for (const delegation of completedAgentResults(message.content)) delegated.add(delegation.agent_type);
    }
    pending = undefined;
  }
  return { observedKinds, delegated, mcpCalls, continuationTurns };
}

export function relayProviderBody(request: RelayRequest, profile: { model: string; officialDeepSeek: boolean }) {
  const progress = relayProgress(request);
  const nextTools = allowedNextTools(request.tools, progress.observedKinds, progress.delegated, progress.mcpCalls, progress.continuationTurns);
  const toolChoice = nextTools.length === 1
    ? { type: 'function', function: { name: nextTools[0] } }
    : nextTools.length > 1 ? 'required' : 'none';
  return {
    model: profile.model,
    stream: false,
    messages: request.messages,
    max_tokens: request.max_tokens,
    ...(request.tools && { tools: request.tools }),
    ...(request.tools && nextTools.length > 0 && { parallel_tool_calls: false }),
    ...(profile.officialDeepSeek && { thinking: { type: 'disabled' } }),
    ...(profile.officialDeepSeek && request.tools && { tool_choice: toolChoice }),
  };
}

export function relayCompletion(raw: unknown, model: string, providerKey: string, request: RelayRequest) {
  const response = record(raw);
  if (!Array.isArray(response.choices) || response.choices.length !== 1) throw new Error('Invalid relay completion');
  const choice = record(response.choices[0]);
  const message = record(choice.message);
  if (message.role !== 'assistant') throw new Error('Invalid provider role');
  const safe = (text: string) => providerKey ? text.replaceAll(providerKey, '••••') : text;
  const content = message.content == null ? null : safe(boundedText(message.content, maxMessageChars)).slice(0, 12_000);
  const progress = relayProgress(request);
  const nextTools = allowedNextTools(request.tools, progress.observedKinds, progress.delegated, progress.mcpCalls, progress.continuationTurns);
  const calls = message.tool_calls == null
    ? undefined
    : toolCalls(message.tool_calls, request.tools, nextTools, progress.observedKinds);
  if ((nextTools.length && !calls) || (!nextTools.length && calls) ||
      (calls && providerKey && calls.some(call => JSON.stringify(call).includes(providerKey)))) {
    throw new Error('Provider returned an unauthorized tool call');
  }
  const finish = choice.finish_reason;
  if ((calls && finish !== 'tool_calls') || (!calls && (finish !== 'stop' && finish !== 'length')) ||
      (!calls && !content?.trim())) throw new Error('Invalid relay completion result');
  const usage = response.usage == null ? {} : record(response.usage);
  const count = (key: string) => {
    const value = usage[key];
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 1_000_000 ? value : 0;
  };
  const input = count('prompt_tokens');
  const output = count('completion_tokens');
  return {
    model: safe(model),
    choices: [{
      index: 0, message: { role: 'assistant' as const, content, ...(calls && { tool_calls: calls }) },
      finish_reason: calls ? 'tool_calls' as const : finish as 'stop' | 'length',
    }],
    usage: { prompt_tokens: input, completion_tokens: output, total_tokens: input + output },
  };
}

export async function readRelayJson(response: Response): Promise<unknown> {
  return readBoundedJson(response, maxRelayJsonBytes, {
    requireJsonContentType: true,
    contentTypeError: 'Invalid relay JSON response',
    sizeError: 'Relay JSON exceeds size limit',
  });
}
