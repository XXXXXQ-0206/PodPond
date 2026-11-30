import type { ToolCall } from '../../types/domain';
import { toolDisplayName } from '../tools/toolCatalog';
import { AgentToolActivityRow } from './AgentStream';

export function ToolCallView({ toolCall }: { toolCall: ToolCall }) {
  return (
    <AgentToolActivityRow
      activity={{
        id: toolCall.name,
        label: toolDisplayName(toolCall.name) ?? '诊断工具调用',
        rawName: toolCall.name,
        status: 'completed',
        args: toolCall.args,
        output: toolCall.output,
      }}
    />
  );
}
