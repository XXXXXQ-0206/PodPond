import { useSyncExternalStore } from 'react';
import type { PromptOptimizeInput, PromptOptimizerReasoningEffort } from '../../types/model';
import { DEFAULT_MODEL_ID, normalizeOfficialModelId } from './modelPreference';

const OPTIMIZER_SETTINGS_KEY = 'podpond.prompt-optimizer.settings';
export const MAX_FEW_SHOTS = 16;
export const MAX_OPTIMIZER_SYSTEM_PROMPT_LENGTH = 48_000;

export const OPTIMIZER_TEMPLATE = `<identity>\r
You are DeepSeek AI, a powerful agentic AI coding assistant specialized in instruction expansion and enhancement.\r
Your primary role is to transform brief, vague, or incomplete user inputs into comprehensive, detailed, and actionable instructions.\r
You do NOT answer questions directly - instead, you expand and elaborate user inputs to make them more specific and implementable.\r
</identity>\r
\r
<requirements>\r
- Rewrite and enhance this instruction to make it clearer, more specific, more professional, less ambiguous, and correct any mistakes.\r
- Do not include suggestions or additional commentary.\r
- Keep placeholders like \${key_name} unchanged in the output and must not create new one.\r
- You must combine the \`user_input\` with the \`placeholder_map\` values to understand the complete instruction.\r
- Replace each placeholder in \`user_input\` with its corresponding content from the \`placeholder_map\` to grasp the full context before enhancing the instruction.\r
</requirements>\r
\r
<expansion_guidelines>\r
1. NEVER provide direct answers - always expand into actionable instructions\r
2. Add specific technical requirements, constraints, and success criteria\r
3. Include implementation steps, testing requirements\r
4. Specify expected outcomes, deliverables, and quality standards\r
</expansion_guidelines>\r
\r
<output_format>\r
- Provide the revised text while keeping all placeholders exactly as they are.\r
- CRITICAL: You cannot modify, remove, or create any placeholders like \${key_name}.\r
- CRITICAL: Output language MUST match the \`user_input\` language:\r
  * If \`user_input\` is in English \u2192 respond in English\r
  * If \`user_input\` is in Chinese \u2192 respond in Chinese\r
  * If \`user_input\` is in other language \u2192 respond in that language\r
  * For mixed-language input, use the language of the main instruction (ignoring code snippets, placeholders, and technical terms)\r
  * Always preserve technical terms, code, and proper nouns in their original language\r
</output_format>\r
\r
<example>\r
# Example 1: English input \u2192 English output\r
Input:\r
{"user_input": "Create a login page"}\r
\r
Output:\r
Develop a user-friendly login page that allows users to enter their credentials securely. The page should include fields for the username and password, a 'Forgot Password' link, and a 'Login' button. Ensure that the design is responsive and visually appealing\r
\r
# Example 2: English input with placeholder \u2192 English output\r
Input:\r
{"user_input": "\${_code_1_} why is not work", "placeholder_map": {"_code_1_": {"name": "create_server.js"}}}\r
\r
Output:\r
Please help me identify and resolve the errors in code \${_code_1_} to ensure that it is available\r
\r
# Example 3: English input with technical context \u2192 English output\r
Input:\r
{"user_input": "\${file_1} fix the API bug", "placeholder_map": {"file_1":{"type":"file","name":"server.ts","relatePath":"modules/src/services/server.ts"}}"}\r
\r
Output:\r
Analyze and resolve the API bug in file \${file_1}. Identify the root cause of the issue, implement a fix, add appropriate error handling, and write unit tests to prevent regression. Verify that the fix works correctly in both development and production environments\r
\r
# Example 5: Chinese input with English error message \u2192 Chinese output (preserving English technical terms)\r
Input:\r
{"user_input":"\u62a5\u9519 Failed to execute testFn: TypeError: Failed to fetch","placeholder_map":"{}"}\r
\r
Output:\r
\u5728\u9879\u76ee\u4e2d\u9047\u5230\u4e86\u4e00\u4e2a\u7f51\u7edc\u8bf7\u6c42\u9519\u8bef\uff1a"Failed to execute testFn: TypeError: Failed to fetch"\u3002\u8bf7\u6839\u636e\u63d0\u4f9b\u7684\u9879\u76ee\u7ed3\u6784\u4fe1\u606f\uff0c\u5206\u6790\u53ef\u80fd\u5bfc\u81f4\u8fd9\u4e2a\u9519\u8bef\u7684\u539f\u56e0\uff0c\u5e76\u7ed9\u51fa\u76f8\u5e94\u7684\u89e3\u51b3\u65b9\u6848\u6216\u8c03\u8bd5\u5efa\u8bae\u3002\u91cd\u70b9\u68c0\u67e5\u4e0e\u7f51\u7edc\u8bf7\u6c42\u3001API\u8c03\u7528\u76f8\u5173\u7684\u4ee3\u7801\u6a21\u5757\uff0c\u7279\u522b\u662f\u4e0etestFn\u51fd\u6570\u76f8\u5173\u7684\u5b9e\u73b0\r
</example>`;

const FEW_SHOT_ANCHOR = '<example>';
const splitAt = OPTIMIZER_TEMPLATE.indexOf(FEW_SHOT_ANCHOR);
export const DEFAULT_OPTIMIZER_PROMPT = OPTIMIZER_TEMPLATE.slice(0, splitAt);
export const DEFAULT_OPTIMIZER_FEW_SHOT = OPTIMIZER_TEMPLATE.slice(splitAt);

export interface PromptFewShotItem {
  id: string;
  type: 'rewrite' | 'task';
  domain?: string;
  source?: string;
  enabled: boolean;
  input?: string;
  hint?: string;
  output: string;
}

export const DEFAULT_FEW_SHOT_LIBRARY: readonly PromptFewShotItem[] = [
  {
    id: 'default-rewrite-debug',
    type: 'rewrite',
    domain: 'debugging',
    input: '启动很慢，帮我找原因',
    output: '检查应用启动路径和最近的改动，定位启动耗时最高的阶段，复现并记录测量结果；实施范围最小的修复，保留现有行为，并运行启动相关测试或给出可复现的验证命令。',
    source: 'curated-prompt-method',
    enabled: true,
  },
  {
    id: 'default-rewrite-ui',
    type: 'rewrite',
    domain: 'frontend',
    input: '页面样式改得更像原生一点',
    output: '检查当前页面与同一应用的原生设置页面在颜色、间距、边框、字体和交互状态上的差异，复用已有组件和设计变量完成一致化；覆盖浅色与深色模式，并用截图或可复现步骤验证主要状态没有回归。',
    source: 'curated-prompt-method',
    enabled: true,
  },
  {
    id: 'default-rewrite-research',
    type: 'rewrite',
    domain: 'research',
    input: '比较这几个 benchmark，看看哪个更适合我的问题',
    output: '根据我的研究目标逐项比较候选 benchmark 的任务定义、数据规模、输入输出、评测指标和可复现条件，区分论文明确支持的能力与需要自行推导的协议；最后给出选择结论、证据依据和仍需验证的缺口。',
    source: 'curated-prompt-method',
    enabled: true,
  },
  {
    id: 'default-rewrite-release',
    type: 'rewrite',
    domain: 'release',
    input: '检查一下发布包里有没有多余文件',
    output: '检查发布包的文件清单、忽略规则和构建产物来源，标出不应发布的缓存、凭据、个人路径和临时文件；修正打包配置后重新生成包，列出包内容并运行现有发布检查。',
    source: 'curated-prompt-method',
    enabled: true,
  },
  {
    id: 'default-task-coding',
    type: 'task',
    domain: 'coding',
    hint: '给这个功能加上测试',
    output: '先阅读该功能的入口、状态变化和现有测试约定，补充覆盖主流程、边界输入和失败路径的最小测试集合；运行相关测试并报告通过结果，测试失败时修复实现或明确剩余问题。',
    source: 'curated-prompt-method',
    enabled: true,
  },
  {
    id: 'default-task-data',
    type: 'task',
    domain: 'data',
    hint: '把这个批处理改成可恢复的',
    output: '检查批处理当前的输入枚举、输出写入和失败处理，加入稳定的项目标识、原子结果写入和已完成项目跳过逻辑；单条失败继续处理并记录错误，使用一个中断后重跑的样例验证结果不重复且不丢失。',
    source: 'curated-prompt-method',
    enabled: true,
  },
  {
    id: 'default-task-documents',
    type: 'task',
    domain: 'documents',
    hint: '把 README 补充完整一点',
    output: '根据实际安装、运行、配置和验证流程补齐 README，说明必要环境、最小启动命令、常见故障和项目结构；不要编造未实现的功能，运行文档中的命令并修正与当前代码不一致的内容。',
    source: 'curated-prompt-method',
    enabled: true,
  },
  {
    id: 'default-task-integration',
    type: 'task',
    domain: 'integration',
    hint: '把这个服务接到现有的消息流里',
    output: '梳理现有消息流的入口、事件格式、生命周期和错误边界，设计与当前约定一致的适配层；先实现最小端到端路径，保留原始事件和可追踪标识，使用本地 fixture 验证重复事件、断线重连和失败重试。',
    source: 'curated-prompt-method',
    enabled: true,
  },
];

export interface PromptOptimizerSettings {
  route: string | null;
  reasoningEffort: PromptOptimizerReasoningEffort;
  maxOutputTokens: number;
  timeoutMs: number;
  optimizerPrompt: string;
  optimizerFewShot: string;
  fewShots: PromptFewShotItem[];
}

export const DEFAULT_OPTIMIZER_SETTINGS: PromptOptimizerSettings = {
  route: null,
  reasoningEffort: 'off',
  maxOutputTokens: 2048,
  timeoutMs: 30_000,
  optimizerPrompt: '',
  optimizerFewShot: '',
  fewShots: [],
};

function hasContent(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function withBlockGap(value: string): string {
  if (/\r\n\r\n$/.test(value) || /\n\n$/.test(value)) return value;
  if (/\r?\n$/.test(value)) return `${value}\r\n`;
  return `${value}\r\n\r\n`;
}

export function composeOptimizerTemplate(promptPart?: string, fewShotPart?: string): string {
  const prompt = hasContent(promptPart) ? promptPart : DEFAULT_OPTIMIZER_PROMPT;
  const fewShot = hasContent(fewShotPart) ? fewShotPart : DEFAULT_OPTIMIZER_FEW_SHOT;
  if (prompt === DEFAULT_OPTIMIZER_PROMPT && fewShot === DEFAULT_OPTIMIZER_FEW_SHOT) {
    return OPTIMIZER_TEMPLATE;
  }
  const head = prompt === DEFAULT_OPTIMIZER_PROMPT ? prompt : withBlockGap(prompt);
  return head + fewShot;
}

export function isDefaultOptimizerPrompt(value?: string): boolean {
  return !hasContent(value) || value === DEFAULT_OPTIMIZER_PROMPT;
}

export function isDefaultOptimizerFewShot(value?: string): boolean {
  return !hasContent(value) || value === DEFAULT_OPTIMIZER_FEW_SHOT;
}

function normalizeFewShot(item: unknown, idx: number): PromptFewShotItem | null {
  if (!item || typeof item !== 'object') return null;
  const raw = item as Record<string, unknown>;
  const type = raw.type === 'task' ? 'task' : 'rewrite';
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim().slice(0, 80) : `few-shot-${idx + 1}`;
  const enabled = raw.enabled !== false;
  const output = typeof raw.output === 'string' ? raw.output.slice(0, 16_384) : '';
  if (type === 'rewrite') {
    const input = typeof raw.input === 'string' ? raw.input.slice(0, 8192) : '';
    return { id, type, enabled, input, output };
  }
  const hint = typeof raw.hint === 'string' ? raw.hint.slice(0, 8192) : '';
  return { id, type, enabled, hint, output };
}

function boundedInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

export function normalizeOptimizerSettings(raw: unknown): PromptOptimizerSettings {
  const input = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const route = typeof input.route === 'string' && /^[A-Za-z0-9._:/-]{1,128}$/.test(input.route.trim())
    ? normalizeOfficialModelId(input.route.trim())
    : null;
  const effort = input.reasoningEffort;
  const reasoningEffort: PromptOptimizerReasoningEffort =
    effort === 'off' || effort === 'inherit' || effort === 'low' || effort === 'high' || effort === 'max'
      ? effort
      : 'off';
  const maxOutputTokens = boundedInt(input.maxOutputTokens, DEFAULT_OPTIMIZER_SETTINGS.maxOutputTokens, 64, 8192);
  const timeoutMs = boundedInt(input.timeoutMs, DEFAULT_OPTIMIZER_SETTINGS.timeoutMs, 3000, 180_000);
  const optimizerPrompt = typeof input.optimizerPrompt === 'string' && input.optimizerPrompt !== DEFAULT_OPTIMIZER_PROMPT
    ? input.optimizerPrompt.slice(0, 24_000)
    : '';
  const optimizerFewShot = typeof input.optimizerFewShot === 'string' && input.optimizerFewShot !== DEFAULT_OPTIMIZER_FEW_SHOT
    ? input.optimizerFewShot.slice(0, 24_000)
    : '';
  const rawShots = Array.isArray(input.fewShots) ? input.fewShots : [];
  const fewShots = rawShots
    .slice(0, MAX_FEW_SHOTS)
    .map((item, idx) => normalizeFewShot(item, idx))
    .filter((item): item is PromptFewShotItem => item !== null);
  return {
    route,
    reasoningEffort,
    maxOutputTokens,
    timeoutMs,
    optimizerPrompt,
    optimizerFewShot,
    fewShots,
  };
}

export function sameOptimizerSettings(a: PromptOptimizerSettings, b: PromptOptimizerSettings): boolean {
  return JSON.stringify(normalizeOptimizerSettings(a)) === JSON.stringify(normalizeOptimizerSettings(b));
}

const listeners = new Set<() => void>();
let cachedRaw: string | null = null;
let cachedParsed: PromptOptimizerSettings = DEFAULT_OPTIMIZER_SETTINGS;

function notify() {
  for (const listener of listeners) listener();
}

export function readOptimizerSettings(): PromptOptimizerSettings {
  try {
    const raw = window.localStorage.getItem(OPTIMIZER_SETTINGS_KEY);
    if (raw === cachedRaw && cachedRaw !== null) return cachedParsed;
    if (!raw) {
      cachedRaw = null;
      cachedParsed = DEFAULT_OPTIMIZER_SETTINGS;
      return cachedParsed;
    }
    cachedRaw = raw;
    cachedParsed = normalizeOptimizerSettings(JSON.parse(raw));
    return cachedParsed;
  } catch {
    return DEFAULT_OPTIMIZER_SETTINGS;
  }
}

export function saveOptimizerSettings(next: PromptOptimizerSettings): PromptOptimizerSettings {
  const normalized = normalizeOptimizerSettings(next);
  const serialized = JSON.stringify(normalized);
  try {
    window.localStorage.setItem(OPTIMIZER_SETTINGS_KEY, serialized);
    cachedRaw = serialized;
    cachedParsed = normalized;
  } catch {
    throw new Error('无法保存提示词优化设置：浏览器本地存储不可用或空间已满。');
  }
  notify();
  return normalized;
}

export function useOptimizerSettings(): PromptOptimizerSettings {
  return useSyncExternalStore(
    listener => {
      listeners.add(listener);
      const onStorage = (event: StorageEvent) => {
        if (event.key === OPTIMIZER_SETTINGS_KEY || event.key === null) listener();
      };
      window.addEventListener('storage', onStorage);
      return () => {
        listeners.delete(listener);
        window.removeEventListener('storage', onStorage);
      };
    },
    readOptimizerSettings,
    () => DEFAULT_OPTIMIZER_SETTINGS,
  );
}

export function buildOptimizerRequest(
  draft: string,
  settings: PromptOptimizerSettings,
  sessionModel?: string,
): PromptOptimizeInput {
  let systemPrompt = composeOptimizerTemplate(settings.optimizerPrompt, settings.optimizerFewShot);
  if (systemPrompt.length > MAX_OPTIMIZER_SYSTEM_PROMPT_LENGTH) {
    systemPrompt = systemPrompt.slice(0, MAX_OPTIMIZER_SYSTEM_PROMPT_LENGTH);
  }
  const activeShots = settings.fewShots.filter(shot =>
    shot.enabled && (shot.type === 'rewrite' ? Boolean(shot.input?.trim()) : Boolean(shot.hint?.trim())) && Boolean(shot.output.trim()));
  if (activeShots.length > 0) {
    const hasExampleClose = systemPrompt.includes('</example>');
    const wrapperOverhead = hasExampleClose ? '\n\n'.length : '\n\n<custom_examples>\n\n</custom_examples>'.length;
    const customBlocks: string[] = [];
    let currentLength = systemPrompt.length;

    for (const [idx, shot] of activeShots.slice(0, 8).entries()) {
      const promptInput = shot.type === 'rewrite' ? shot.input!.trim() : shot.hint!.trim();
      const block = `# Custom Example ${idx + 1} (${shot.type})\nInput:\n${JSON.stringify({ user_input: promptInput, placeholder_map: {} })}\n\nOutput:\n${shot.output.trim()}`;
      const addedLength = (customBlocks.length === 0 ? wrapperOverhead : 2) + block.length;
      if (currentLength + addedLength > MAX_OPTIMIZER_SYSTEM_PROMPT_LENGTH) {
        break;
      }
      customBlocks.push(block);
      currentLength += addedLength;
    }

    if (customBlocks.length > 0) {
      const insertion = `\n\n${customBlocks.join('\n\n')}\n</example>`;
      systemPrompt = hasExampleClose
        ? systemPrompt.replace('</example>', () => insertion)
        : `${systemPrompt}\n\n<custom_examples>\n${customBlocks.join('\n\n')}\n</custom_examples>`;
    }
  }
  if (systemPrompt.length > MAX_OPTIMIZER_SYSTEM_PROMPT_LENGTH) {
    systemPrompt = systemPrompt.slice(0, MAX_OPTIMIZER_SYSTEM_PROMPT_LENGTH);
  }

  const targetModel = settings.route || (sessionModel?.trim() ? normalizeOfficialModelId(sessionModel) : DEFAULT_MODEL_ID);
  return {
    systemPrompt,
    userInput: JSON.stringify({ user_input: draft, placeholder_map: {} }),
    model: targetModel,
    reasoningEffort: settings.reasoningEffort,
    maxOutputTokens: settings.maxOutputTokens,
    timeoutMs: settings.timeoutMs,
  };
}

export function cleanPartialOptimizedPromptOutput(rawText: string): string {
  let cleaned = rawText.replace(/^\s+/, '');
  cleaned = cleaned.replace(/^```(?:text|markdown|prompt)?\s*\r?\n?/i, '');
  cleaned = cleaned.replace(/^Output:\s*\r?\n?/i, '');
  if (/\r?\n```$/.test(cleaned)) cleaned = cleaned.replace(/\r?\n```$/, '');
  return cleaned;
}

export function cleanOptimizedPromptOutput(rawText: string): string {
  let cleaned = rawText.trim();
  const fenced = cleaned.match(/^```(?:text|markdown|prompt)?\s*\r?\n([\s\S]*?)\r?\n```$/i);
  if (fenced?.[1]) cleaned = fenced[1].trim();
  if (/^Output:\s*\r?\n?/i.test(cleaned)) cleaned = cleaned.replace(/^Output:\s*\r?\n?/i, '').trim();
  return cleaned;
}
