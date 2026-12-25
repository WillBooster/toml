import { INDENT } from './format.js';
import { getContentStart } from './parseTree.js';
import type { ArrayNode, InlineTableNode } from './tree.js';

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
  text: string;
  beforeComma: string;
  hasComma: boolean;
  /** The rest of the line, if each item has a line of its own. */
  afterComma: string;
}

interface List {
  chunks: Chunk[];
  opening: string;
  tail: string;
  /** Whether each item has a line of its own. Otherwise, the list is on one line, apart from line breaks in items. */
  isOnLines: boolean;
}

const LINE_REST = /[\t ]*(?:#[^\n]*)?\r?\n/y;
const LINE_INDENT = /[\t ]*/y;

/**
 * Returns the text of an array or an inline table with other items. Each kept item keeps the comments next to it.
 *
 * @throws {TypeError} if the list is neither on one line nor has lines for its brackets and each item.
 */
export function rewriteList(
  text: string,
  node: ArrayNode | InlineTableNode,
  entries: readonly ListEntry[],
  eol: string
): string {
  const list = splitList(text, node);
  const indent = getLineIndent(text, node.start);
  const needsLines = list.isOnLines || entries.some((entry) => entry.comment?.trim());
  const body = needsLines
    ? writeLines(list.isOnLines ? list : breakLines(list, indent, eol), node, entries, indent + INDENT, eol)
    : writeLine(list, node, entries, indent);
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
  { chunks, opening, tail }: List,
  node: ArrayNode | InlineTableNode,
  entries: readonly ListEntry[],
  defaultIndent: string,
  eol: string
): string {
  const itemIndent = getLastLine(chunks[0]?.lead ?? defaultIndent);
  // TOML 1.0 allows no comma at the end of an inline table.
  const hasTrailingComma = chunks.at(-1)?.hasComma ?? node.kind === 'array';
  const { orphans, tailOrphans } = collectOrphans(chunks, entries);
  const pieces = entries.map(({ comment, format, from }, index) => {
    const chunk = from === undefined ? undefined : chunks[from];
    const lead = chunk?.lead ?? itemIndent;
    const hasComma = index < entries.length - 1 || hasTrailingComma;
    return (
      (orphans.get(from) ?? '') +
      (chunk?.detached ?? '') +
      lead +
      (format?.(getLastLine(lead)) ?? chunk?.text ?? '') +
      (hasComma ? `${chunk?.beforeComma ?? ''},` : '') +
      replaceComment(chunk?.afterComma ?? eol, comment?.trim(), eol)
    );
  });
  return opening + pieces.join('') + tailOrphans + tail;
}

/** Gives each item of a list on one line a line of its own. */
function breakLines({ chunks, opening }: List, indent: string, eol: string): List {
  return {
    chunks: chunks.map((chunk) => ({
      ...chunk,
      afterComma: eol,
      beforeComma: '',
      hasComma: true,
      lead: indent + INDENT,
    })),
    isOnLines: true,
    opening: opening + eol,
    tail: indent,
  };
}

/** Returns the text of each item with its comments. */
export function getItemTexts(text: string, node: ArrayNode): string[] {
  return splitItems(text, node).chunks.map((chunk) =>
    [chunk.lead.trim(), chunk.text, chunk.beforeComma.trim(), chunk.afterComma.trim()].join('\n')
  );
}

function splitList(text: string, node: ArrayNode | InlineTableNode): List {
  const { chunks, opening, tail } = splitItems(text, node);
  const isOnLines =
    opening.endsWith('\n') &&
    chunks.every(({ afterComma, beforeComma }) => afterComma.endsWith('\n') && !beforeComma.includes('\n'));
  const isOnOneLine = ![
    opening,
    tail,
    ...chunks.flatMap(({ afterComma, beforeComma, detached, lead }) => [detached, lead, beforeComma, afterComma]),
  ].some((piece) => piece.includes('\n'));
  if (!isOnLines && !isOnOneLine) {
    throw new TypeError(
      `Cannot edit the ${node.kind === 'array' ? 'array' : 'inline table'} at offset ${node.start} because of its line breaks. Put it on one line, or put the opening bracket, each item with its comma, and the closing bracket on lines of their own.`
    );
  }
  return { chunks, isOnLines, opening, tail };
}

function splitItems(text: string, node: ArrayNode | InlineTableNode): Omit<List, 'isOnLines'> {
  let position = skipLineRest(text, node.start + 1);
  const opening = text.slice(node.start, position);
  const chunks = (node.kind === 'array' ? node.items : node.statements).map((item): Chunk => {
    const leadLines = text.slice(position, item.start).split('\n');
    const attachedIndex = leadLines.findLastIndex((line, i) => i < leadLines.length - 1 && line.trim() === '') + 1;
    const commaEnd = item.comma === undefined ? item.end : item.comma + 1;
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
      text: text.slice(item.start, item.end),
    };
  });
  const tail = text.slice(position, node.end - 1);
  return { chunks, opening, tail };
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
