import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Check, Copy, X } from 'lucide-react';
import { hideSessionIds } from '../../types/presentation';
import './markdown.css';

type MarkdownVariant = 'compact' | 'report';

function safeHref(href: string | undefined) {
  if (!href || !/^https?:\/\//i.test(href)) return undefined;
  try {
    const url = new URL(href);
    const decoded = decodeURIComponent(href);
    if (!url.username && !url.password && hideSessionIds(decoded) === decoded) return href;
  } catch {
    return undefined;
  }
}

function CodeBlock({ children }: { children: ReactNode }) {
  const code = useRef<HTMLPreElement>(null);
  const [feedback, setFeedback] = useState<'copied' | 'error'>();

  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(undefined), 1600);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(code.current?.textContent ?? '');
      setFeedback('copied');
    } catch {
      setFeedback('error');
    }
  }

  const Icon = feedback === 'copied' ? Check : feedback === 'error' ? X : Copy;
  const message = feedback === 'copied' ? '代码已复制' : feedback === 'error' ? '复制失败，可选中代码手动复制' : '';
  return <div className="markdown-code-block">
    <button className="markdown-copy-code" type="button" aria-label={message || '复制代码块'}
      title={message || '复制代码'} onClick={() => void copyCode()}>
      <Icon size={13} />
    </button>
    <span className="sr-only" role="status">{message}</span>
    <pre ref={code} tabIndex={0}>{children}</pre>
  </div>;
}

const components: Components = {
  a: ({ href, children }) => {
    const url = safeHref(href);
    if (!url) return <span>{children}</span>;
    return <a href={url} target="_blank" rel="noopener noreferrer" onClick={event => {
      const desktop = window.podpondDesktop ?? window.superAiopsDesktop;
      if (!desktop) return;
      event.preventDefault();
      void desktop.openExternal(url).catch(() => undefined);
    }}>{children}</a>;
  },
  img: ({ alt }) => alt ? <span>{alt}</span> : null,
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  table: ({ children }) => <div className="markdown-table-wrap" tabIndex={0}><table>{children}</table></div>,
  input: ({ type, checked }) => type === 'checkbox' ? <input type="checkbox" checked={Boolean(checked)} disabled readOnly /> : null,
};

export const MarkdownContent = memo(function MarkdownContent({ source, className = '', variant = 'compact' }: {
  source: string;
  className?: string;
  variant?: MarkdownVariant;
}) {
  return <div className={`markdown-content markdown-content--${variant} ${className}`.trim()}>
    <Markdown skipHtml remarkPlugins={[remarkGfm]} components={components}>{source}</Markdown>
  </div>;
});
