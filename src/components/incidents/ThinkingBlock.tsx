import { AgentThoughtBlock } from './AgentStream';

export function ThinkingBlock({ content }: { content: string }) {
  return <AgentThoughtBlock content={content} />;
}
