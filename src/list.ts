import { INDENT } from './format.js';
import { getContentStart } from './scanner.js';
import type { ArrayNode, InlineTableNode, ListItem } from './tree.js';

/** What becomes an item of the edited list. */
export interface ListEntry {
  /** The index of the current item to keep, with the comments next to it. */
  from?: number;
  /** Formats a new item, or what replaces the current item, for a line with the given indentation. */
  format?: (indent: string) => string;
  /** The comment after the item. `undefined` keeps the current one, and an empty string removes it. */
  comment?: string;
}

/** An item with the text around it. The chunks of a list, its opening, and its tail divide its text without gaps. */
interface Chunk {
  /** Comments that a blank line separates from the item. They stay when the item is deleted. */
  detached: string;
  lead: string;
  startsLine: boolean;
  text: string;
  beforeComma: string;
  hasComma: boolean;
  afterComma: string;
}

interface List {
  chunks: Chunk[];
  opening: string;
  tail: string;
  isOnLines: boolean;
}

const LINE_REST = /[\t ]*(?:#[^\n]*)?\r?\n/y;
const LINE_INDENT = /[\t ]*/y;

export function rewriteList(
  text: string,
  node: ArrayNode | InlineTableNode,
  entries: readonly ListEntry[],
  eol: string
): string {
  const list = splitList(text, node);
  const indent = getLineIndent(text, node.start);
  const needsLines = list.isOnLines || entries.some((entry) => entry.comment?.trim());
  const body = needsLines ? writeLines(list, node, entries, indent, eol) : writeLine(list, node, entries, indent);
  const [opening, closing] = node.kind === 'array' ? '[]' : '{}';
  const isEmptied = list.chunks.length > 0 && entries.length === 0;
  return isEmptied && body.trim() === opening ? `${opening}${closing}` : body + closing;
}

function writeLine(
  { chunks, opening, tail }: List,
  node: ArrayNode | InlineTableNode,
  entries: readonly ListEntry[],
  indent: string
): string {
  const padding = node.kind === 'array' ? '' : ' ';
  const pieces = entries.map(({ format, from }, index) => {
    const chunk = from === undefined ? undefined : chunks[from];
    // The space of the first item is the one after the opening bracket.
    const lead = index === 0 ? (chunks[0]?.lead ?? padding) : (chunks[from || 1]?.lead ?? ' ');
    const hasComma = index < entries.length - 1 || chunks.at(-1)?.hasComma;
    return lead + (format?.(indent) ?? chunk?.text ?? '') + (hasComma ? `${chunk?.beforeComma ?? ''},` : '');
  });
  return opening + pieces.join('') + (chunks.length === 0 && entries.length > 0 ? padding : tail);
}

function writeLines(
  { chunks, opening, tail, isOnLines }: List,
  node: ArrayNode | InlineTableNode,
  entries: readonly ListEntry[],
  indent: string,
  eol: string
): string {
  const firstOnLine = chunks.find((chunk) => chunk.startsLine);
  const itemIndent = firstOnLine ? getLastLine(firstOnLine.lead) : indent + INDENT;
  // TOML 1.0 allows no comma at the end of an inline table.
  const hasTrailingComma = !isOnLines || (chunks.at(-1)?.hasComma ?? node.kind === 'array');
  const { orphans, tailOrphans } = collectOrphans(chunks, entries);
  const pieces = entries.map(({ comment, format, from }, index) => {
    const chunk = from === undefined ? undefined : chunks[from];
    const lead = chunk?.startsLine ? chunk.lead : itemIndent;
    const hasComma = index < entries.length - 1 || hasTrailingComma;
    return (
      (orphans.get(from) ?? '') +
      (chunk?.detached ?? '') +
      lead +
      (format?.(getLastLine(lead)) ?? chunk?.text ?? '') +
      (hasComma ? `${isOnLines ? (chunk?.beforeComma ?? '') : ''},` : '') +
      replaceComment(chunk?.afterComma || eol, comment?.trim(), eol)
    );
  });
  const start = opening.endsWith('\n') ? opening : opening + eol;
  const end = (chunks.at(-1)?.afterComma ?? opening).endsWith('\n') ? tail : indent;
  return start + pieces.join('') + tailOrphans + end;
}

/** Returns the end of what belongs to the item before the index, or to the opening bracket. */
export function getChunkStart(text: string, node: ArrayNode | InlineTableNode, index: number): number {
  const previous = (node.kind === 'array' ? node.items : node.statements)[index - 1];
  return skipLineRest(text, previous ? getCommaEnd(previous) : node.start + 1);
}

function getCommaEnd({ comma, end }: ListItem): number {
  return comma === undefined ? end : comma + 1;
}

function splitList(text: string, node: ArrayNode | InlineTableNode): List {
  let position = getChunkStart(text, node, 0);
  const opening = text.slice(node.start, position);
  const chunks = (node.kind === 'array' ? node.items : node.statements).map((item): Chunk => {
    const startsLine = text[position - 1] === '\n';
    const leadLines = text.slice(position, item.start).split('\n');
    const attachedIndex = leadLines.findLastIndex((line, i) => i < leadLines.length - 1 && line.trim() === '') + 1;
    const commaEnd = getCommaEnd(item);
    position = skipLineRest(text, commaEnd);
    return {
      afterComma: text.slice(commaEnd, position),
      beforeComma: text.slice(item.end, item.comma ?? item.end),
      detached: leadLines
        .slice(0, attachedIndex)
        .map((line) => `${line}\n`)
        .join(''),
      hasComma: item.comma !== undefined,
      lead: leadLines.slice(attachedIndex).join('\n'),
      startsLine,
      text: text.slice(item.start, item.end),
    };
  });
  const tail = text.slice(position, node.end - 1);

  const isOnLines = opening.endsWith('\n') || chunks.some(({ afterComma }) => afterComma.endsWith('\n'));
  if (chunks.some(({ beforeComma }) => beforeComma.includes('\n'))) {
    const kind = node.kind === 'array' ? 'array' : 'inline table';
    throw new TypeError(`Cannot edit the ${kind} at offset ${node.start}. Put each comma on its item's line.`);
  }
  if (node.kind === 'table' && isOnLines && (!opening.endsWith('\n') || chunks.some(({ afterComma }) => !afterComma))) {
    throw new TypeError(
      `Cannot edit the inline table at offset ${node.start}. Use one line or give each brace and item its own line.`
    );
  }
  return { chunks, isOnLines, opening, tail };
}

/** Assigns the detached comments of deleted items to the next kept item, or to the tail. */
function collectOrphans(
  chunks: readonly Chunk[],
  entries: readonly ListEntry[]
): { orphans: Map<number | undefined, string>; tailOrphans: string } {
  const kept = new Set(entries.map((entry) => entry.from));
  const orphans = new Map<number | undefined, string>();
  let pending = '';
  for (const [index, chunk] of chunks.entries()) {
    if (kept.has(index)) {
      orphans.set(index, pending);
      pending = '';
    } else if (chunk.detached.includes('#')) {
      pending += chunk.detached;
    }
  }
  return { orphans, tailOrphans: pending };
}

function replaceComment(lineRest: string, comment: string | undefined, eol: string): string {
  const isEqual = comment ? comment === lineRest.trim().replace(/^#/, '').trim() : !lineRest.includes('#');
  if (comment === undefined || isEqual) return lineRest;
  return (comment && ` # ${comment}`) + eol;
}

function getLastLine(text: string): string {
  return text.slice(text.lastIndexOf('\n') + 1);
}

/** Skips the whitespace, comment, and line break after the offset unless something else follows on the line. */
function skipLineRest(text: string, offset: number): number {
  LINE_REST.lastIndex = offset;
  return offset + (LINE_REST.exec(text)?.[0].length ?? 0);
}

export function getLineIndent(text: string, offset: number): string {
  LINE_INDENT.lastIndex = offset === 0 ? 0 : text.lastIndexOf('\n', offset - 1) + 1 || getContentStart(text);
  return LINE_INDENT.exec(text)?.[0] ?? '';
}
