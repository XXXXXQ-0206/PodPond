import { hideSessionIds, userFacingText } from '../../types/presentation';
import { toolDisplayName } from '../tools/toolCatalog';

const toolName = /`([a-z][a-z_\d]+)`/gi;
const listPrefix = /^(\s*(?:#{1,6}\s+|[-+*]\s+|\d+[.)]\s+|>\s*|[-*_]{3,}\s*$))/;

function redactLinks(source: string) {
  return source.replace(/\[([^\]\n]+)\]\(([^)\n]+)\)/g,
    (link, label: string, url: string) => hideSessionIds(url) === url ? link : label);
}

function humanizeToolNames(source: string) {
  return source.replace(toolName, (token, name: string) => {
    const label = toolDisplayName(name);
    return label ? '`' + label + '`' : token;
  });
}

export function reportMarkdownForDisplay(markdown: string) {
  let fence: string | undefined;
  const lines = redactLinks(markdown).split('\n');
  const visible = lines.filter(line => !/^\s*[-*]\s*提案[：:]\s*`?proposal-[\da-f]{32}`?\s*$/i.test(line));

  return visible.map(line => {
    const marker = line.match(/^\s{0,3}(`{3,}|~{3,})/)?.[1];
    if (marker) {
      if (!fence) fence = marker[0];
      else if (fence === marker[0]) fence = undefined;
      return hideSessionIds(line);
    }

    if (fence) return hideSessionIds(userFacingText(line));
    const prefixed = line.match(listPrefix)?.[0] ?? '';
    const body = line.slice(prefixed.length);
    const displayBody = userFacingText(humanizeToolNames(body));
    return hideSessionIds(prefixed + displayBody);
  }).join('\n');
}
