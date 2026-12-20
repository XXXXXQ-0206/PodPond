import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function readBoundedText(
  response: Response,
  maxBytes: number,
  options?: { fatal?: boolean; sizeError?: string },
): Promise<string> {
  const fatal = options?.fatal ?? true;
  const sizeError = options?.sizeError ?? '响应超出大小限制。';
  if (!response.body) {
    const fallback = await response.text();
    if (Buffer.byteLength(fallback, 'utf8') > maxBytes) {
      throw new Error(sizeError);
    }
    return fallback;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal });
  let size = 0;
  const chunks: string[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        throw new Error(sizeError);
      }
      chunks.push(decoder.decode(value, { stream: true }));
    }
    chunks.push(decoder.decode());
    return chunks.join('');
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function readBoundedJson(
  response: Response,
  maxBytes: number,
  options?: {
    requireJsonContentType?: boolean;
    contentTypeError?: string;
    sizeError?: string;
    fatal?: boolean;
  },
): Promise<unknown> {
  if (options?.requireJsonContentType) {
    if (!response.body || !response.headers.get('content-type')?.includes('application/json')) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(options.contentTypeError ?? 'JSON 响应格式无效。');
    }
  }
  const raw = await readBoundedText(response, maxBytes, {
    fatal: options?.fatal ?? true,
    sizeError: options?.sizeError,
  });
  return JSON.parse(raw);
}

export async function writeJsonAtomic(
  filePath: string,
  payload: unknown,
  options?: {
    spaces?: number;
    mode?: number;
    beforeRename?: () => void;
  },
): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${randomUUID()}.tmp`;
  const serialized = options?.spaces ? JSON.stringify(payload, null, options.spaces) : JSON.stringify(payload);
  try {
    await writeFile(tempPath, serialized, { mode: options?.mode ?? 0o600, flag: 'wx' });
    options?.beforeRename?.();
    await rename(tempPath, filePath);
  } finally {
    await rm(tempPath, { force: true }).catch(() => undefined);
  }
}
