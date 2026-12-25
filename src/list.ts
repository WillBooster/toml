import { INDENT } from './format.js';
import { getContentStart } from './parseTree.js';
import type { ArrayNode, InlineTableNode } from './tree.js';

/** What becomes an item of the edited list. */
export interface ListEntry {
  /** The index of the current item to keep, with the comments next to it. */
  from?: number;
  /** The text of a new item, or a text to put in place of the one of the current item. */
  text?: string;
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
  afterComma: string;
  startsLine: boolean;
}

const LINE_REST = /[\t ]*(?:#[^\n]*)?\r?\n/y;
const LINE_INDENT = /[\t ]*/y;

/** Returns the text of an array or an inline table with other items. Each kept item keeps the comments next to it. */
// code-gauge-allow functionCognitiveComplexity -- The pieces of an item are written in order, each depending on what precedes it.
// code-gauge-allow functionNcss -- The pieces of an item are written in order, each depending on what precedes it.
export function rewriteList(
  text: string,
  node: ArrayNode | InlineTableNode,
  entries: readonly ListEntry[],
  eol: string
): string {
  const { chunks, opening, tail } = splitList(text, node);
  const [closing, padding] = node.kind === 'array' ? [']', ''] : ['}', ' '];
  const lastChunk = chunks.at(-1);
  const hasComment = entries.some((entry) => entry.comment?.trim());
  const putsNewItemsOnLines = hasComment || (lastChunk?.startsLine ?? opening.endsWith('\n'));
  const hasTrailingComma = lastChunk?.hasComma || (putsNewItemsOnLines && !lastChunk?.startsLine);
  const outerIndent = getLineIndent(text, node.start);
  const itemIndent =
    chunks
      .find((chunk) => chunk.startsLine)
      ?.lead.split('\n')
      .at(-1) ?? outerIndent + INDENT;
  const { orphans, tailOrphans } = collectOrphans(chunks, entries);

  const writer = new LineWriter(eol);
  writer.append(opening);
  for (const [index, entry] of entries.entries()) {
    const chunk = createChunk(entry, chunks, putsNewItemsOnLines, eol);
    const detached = (orphans.get(entry.from) ?? '') + chunk.detached;
    if (detached || chunk.startsLine || hasComment) writer.startLine();
    writer.append(detached);

    if (chunk.startsLine && entry.from !== undefined) writer.append(chunk.lead);
    else if (writer.isAtLineStart) writer.append(itemIndent);
    else writer.append(getSpaceBefore(index, entry.from, chunks, padding));

    writer.append(chunk.text + chunk.beforeComma);
    if (index < entries.length - 1 || hasTrailingComma) writer.append(',');
    writer.append(chunk.afterComma);
    if (hasComment) writer.startLine();
  }

  // Comments in the tail are on lines of their own, so an item that has moved to the end must not share their line.
  if (tailOrphans || tail.includes('#')) writer.startLine();
  writer.append(tailOrphans);
  const isEmptied = lastChunk !== undefined && entries.length === 0;
  if (isEmptied && (writer.text.slice(1) + tail).trim() === '') return opening.charAt(0) + closing;
  const isTailOnItemLine = !(lastChunk ? endsLine(lastChunk) : opening.endsWith('\n'));
  if (isTailOnItemLine && writer.isAtLineStart) writer.append(outerIndent);
  else writer.append(chunks.length === 0 && entries.length > 0 && isTailOnItemLine ? padding : tail);
  return writer.text + closing;
}

class LineWriter {
  text = '';
  // Kept apart from the text because reading the end of a growing string copies it, which takes quadratic time.
  isAtLineStart = false;
  readonly #eol: string;

  constructor(eol: string) {
    this.#eol = eol;
  }

  append(piece: string): void {
    this.text += piece;
    if (piece) this.isAtLineStart = piece.endsWith('\n');
  }

  startLine(): void {
    if (!this.isAtLineStart) this.append(this.#eol);
  }
}

/** Returns the space before an item that follows something else on its line. */
function getSpaceBefore(index: number, from: number | undefined, chunks: readonly Chunk[], padding: string): string {
  if (index === 0) return chunks[0]?.startsLine === false ? chunks[0].lead : padding;
  // The space of the first item is the one after the opening bracket.
  const model = chunks[from || 1];
  return model?.startsLine === false ? model.lead : ' ';
}

function splitList(
  text: string,
  node: ArrayNode | InlineTableNode
): { chunks: Chunk[]; opening: string; tail: string } {
  let position = skipLineRest(text, node.start + 1);
  const opening = text.slice(node.start, position);
  const chunks = (node.kind === 'array' ? node.items : node.statements).map((item): Chunk => {
    const startsLine = text[position - 1] === '\n';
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
      startsLine,
      text: text.slice(item.start, item.end),
    };
  });
  return { chunks, opening, tail: text.slice(position, node.end - 1) };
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

function createChunk(entry: ListEntry, chunks: readonly Chunk[], startsLine: boolean, eol: string): Chunk {
  const current = entry.from === undefined ? undefined : chunks[entry.from];
  const chunk = current
    ? { ...current }
    : {
        afterComma: startsLine ? eol : '',
        beforeComma: '',
        detached: '',
        hasComma: false,
        lead: '',
        startsLine,
        text: '',
      };
  if (entry.text !== undefined) chunk.text = entry.text;
  const comment = entry.comment?.trim();
  const isChanged = comment ? comment !== getComment(chunk) : (chunk.beforeComma + chunk.afterComma).includes('#');
  if (comment !== undefined && isChanged) {
    chunk.afterComma = (comment && ` # ${comment}`) + (comment || endsLine(chunk) ? eol : '');
    chunk.beforeComma = '';
  }
  return chunk;
}

function getComment(chunk: Chunk): string {
  const text = chunk.beforeComma + chunk.afterComma;
  return text
    .split('\n')
    .map((line) => line.trim().replace(/^#/, '').trim())
    .filter(Boolean)
    .join('\n');
}

function endsLine(chunk: Chunk): boolean {
  return chunk.afterComma.endsWith('\n');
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
