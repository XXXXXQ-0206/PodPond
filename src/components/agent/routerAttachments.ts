import type { RouterAttachment } from '../../types/domain';

export const MAX_ATTACHMENTS = 4;
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_TEXT_ATTACHMENT_CHARS = 6000;

export interface DraftAttachment {
  id: string;
  attachment: RouterAttachment;
  previewUrl?: string;
  dimensions?: string;
  lines?: number;
}

const IMAGE_EXTENSIONS = /\.(png|jpe?g|gif|webp|bmp|svg)$/i;
const TEXT_EXTENSIONS = /\.(txt|log|ya?ml|json|md|csv|conf|ini|toml|xml|sh|ps1|py|ts|tsx|js|go|env)$/i;

export function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function isImageFile(file: File): boolean {
  return file.type.startsWith('image/') || IMAGE_EXTENSIONS.test(file.name);
}

function readImageDimensions(url: string): Promise<string | undefined> {
  return new Promise(resolve => {
    if (typeof Image === 'undefined') {
      resolve(undefined);
      return;
    }
    const img = new Image();
    const timer = setTimeout(() => resolve(undefined), 1500);
    img.onload = () => {
      clearTimeout(timer);
      resolve(img.naturalWidth && img.naturalHeight ? `${img.naturalWidth}×${img.naturalHeight}` : undefined);
    };
    img.onerror = () => {
      clearTimeout(timer);
      resolve(undefined);
    };
    img.src = url;
  });
}

function looksBinary(sample: string): boolean {
  if (!sample) return false;
  if (sample.includes('\0')) return true;
  let bad = 0;
  const checkLen = Math.min(sample.length, 1024);
  for (let i = 0; i < checkLen; i++) {
    const code = sample.charCodeAt(i);
    if (code === 0xFFFD || (code < 32 && code !== 9 && code !== 10 && code !== 13)) bad += 1;
  }
  return bad / checkLen > 0.12;
}

export async function readFilesAsDraftAttachments(
  files: FileList | File[],
  existingCount: number,
): Promise<{ items: DraftAttachment[]; error?: string }> {
  const list = Array.from(files);
  const remaining = MAX_ATTACHMENTS - existingCount;
  if (remaining <= 0) {
    return { items: [], error: `每次对话最多附带 ${MAX_ATTACHMENTS} 个文件。` };
  }

  const items: DraftAttachment[] = [];
  const errors: string[] = [];
  for (const file of list.slice(0, remaining)) {
    if (file.size > MAX_ATTACHMENT_BYTES) {
      errors.push(`“${file.name}”超过 10 MB 上限`);
      continue;
    }
    const safeName = file.name.replace(/[\r\n\0]+/g, ' ').trim().slice(0, 120) || 'attachment';
    const mimeType = file.type ? file.type.slice(0, 80) : undefined;
    if (isImageFile(file)) {
      const previewUrl = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
        ? URL.createObjectURL(file)
        : undefined;
      const dimensions = previewUrl ? await readImageDimensions(previewUrl) : undefined;
      const summaryParts = [
        `[图片附件: ${safeName}`,
        mimeType || 'image',
        ...(dimensions ? [dimensions] : []),
        `${formatAttachmentSize(file.size)}]`,
      ];
      items.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        attachment: {
          name: safeName,
          kind: 'image',
          size: file.size,
          ...(mimeType ? { mimeType } : {}),
          content: summaryParts.join(' · '),
        },
        previewUrl,
        dimensions,
      });
      continue;
    }

    const rawText = await file.text();
    if (!TEXT_EXTENSIONS.test(safeName) && file.type && !file.type.startsWith('text/') && looksBinary(rawText)) {
      errors.push(`“${safeName}”为不支持的二进制文件（支持 YAML/日志/JSON/文本或图片）`);
      continue;
    }
    const sanitized = rawText.replace(/\0/g, '');
    const lines = sanitized ? sanitized.split(/\r\n|\r|\n/).length : 0;
    const clipped = sanitized.length > MAX_TEXT_ATTACHMENT_CHARS
      ? `${sanitized.slice(0, MAX_TEXT_ATTACHMENT_CHARS - 36)}\n…[已截断，原始共 ${sanitized.length} 字符]`
      : sanitized;
    items.push({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      attachment: {
        name: safeName,
        kind: 'text',
        size: file.size,
        ...(mimeType ? { mimeType } : {}),
        content: clipped,
      },
      lines,
    });
  }

  if (list.length > remaining) {
    errors.push(`已超过 ${MAX_ATTACHMENTS} 个文件上限，仅保留前 ${remaining} 个`);
  }
  return {
    items,
    ...(errors.length ? { error: errors.join('；') } : {}),
  };
}

export function inferTargetFromAttachments(attachments: DraftAttachment[]): string | null {
  const joined = attachments
    .map(item => `${item.attachment.name}\n${item.attachment.content}`)
    .join('\n')
    .toLowerCase();
  const targets = ['order-api', 'redis-store'].filter(name => joined.includes(name));
  return targets.length > 0 ? targets.join(' 和 ') : null;
}
