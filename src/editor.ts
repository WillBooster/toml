import type { Data, TableData } from './data.js';
import { canonicalize, nodeToData } from './data.js';
import type { FormatStyle } from './format.js';
import { formatKeys, formatTable, formatValue, isTableArray } from './format.js';
import type { ListEntry } from './list.js';
import { getLineIndent, rewriteList } from './list.js';
import { getChild, getContentStart, parseTree } from './parseTree.js';
import type {
  ArrayNode,
  InlineTableNode,
  Node,
  Section,
  Statement,
  TableArrayNode,
  TableNode,
  TomlPath,
  Tree,
} from './tree.js';

export type Comments = readonly (string | undefined)[];

interface Location {
  /** The deepest existing node on the path. */
  node: Node;
  /** How many elements of the path lead to the node. */
  depth: number;
  /** The keys that lead to the node from the header or inline table around it, if the node is a dotted table. */
  dottedKeys: string[];
}

/** An equal pair of a current and a new item, linked to the pair before it. */
interface Match {
  source: number;
  index: number;
  previous?: Match;
}

/** Up to this number of pairs of equal items, the search for unchanged items tries all of them. */
const MAX_COMPARISONS = 1_000_000;

interface Patch {
  start: number;
  end: number;
  text: string;
}

/**
 * Edits the text, and parses it again after each change so that the next one starts from exact offsets. After an edit
 * throws, the text may be half edited.
 */
export class Editor {
  text: string;
  tree: Tree;
  readonly #style: FormatStyle;

  constructor(text: string, tree: Tree) {
    this.text = text;
    this.tree = tree;
    const newline = text.indexOf('\n');
    this.#style = { eol: newline > 0 && text[newline - 1] === '\r' ? '\r\n' : '\n' };
  }

  /** `comments` are written after the elements of `data`, which must then be an array. */
  set(path: TomlPath, data: Data, comments?: Comments): void {
    const location = locate(this.tree, path);
    const { node } = location;
    if (location.depth < path.length) {
      this.#insert(path, location, data, comments);
    } else if (!comments && canonicalize(nodeToData(node)) === canonicalize(data)) {
      return;
    } else if (node.kind === 'array' && Array.isArray(data)) {
      this.#setArray(path, node, data, comments);
    } else if (node.kind === 'table' && data instanceof Map) {
      this.#setTable(path, node, data);
    } else if (node.kind === 'tableArray' && isTableArray(data) && !comments) {
      this.#setTableArray(path, node, data);
    } else if ('start' in node) {
      const text = formatValue(data, getLineIndent(this.text, node.start), this.#style);
      this.#apply([{ end: node.end, start: node.start, text }]);
      if (comments) this.set(path, data, comments);
    } else if (typeof path.at(-1) === 'number') {
      throw createElementError(path.slice(0, -1));
    } else {
      this.delete(path);
      this.#insert(path, locate(this.tree, path), data, comments);
    }
  }

  delete(path: TomlPath): boolean {
    if (locate(this.tree, path).depth < path.length) return false;

    const { node: parent, dottedKeys } = locate(this.tree, path.slice(0, -1));
    const deletedKeys = [...dottedKeys, String(path.at(-1))];
    if (parent.kind === 'array') {
      this.#rewriteList(
        parent,
        keepItems(parent.items).filter(({ from }) => from !== path.at(-1))
      );
      return true;
    }
    const body = parent.kind === 'table' ? getBody(parent) : undefined;
    if (body && 'kind' in body) {
      this.#rewriteList(
        body,
        keepItems(body.statements).filter(
          ({ from }) => !startsWithKeys(body.statements[from] as Statement, deletedKeys)
        )
      );
      return true;
    }
    const blocks = [
      ...(body?.statements.filter((statement) => startsWithKeys(statement, deletedKeys)) ?? []),
      ...getSectionsUnder(this.tree, path).flatMap((section) => [section, ...section.statements]),
    ];
    this.#deleteLines(
      blocks.map(({ leadStart, lineEnd }) => ({ end: skipLine(this.text, lineEnd), start: leadStart }))
    );
    return true;
  }

  #setTable(path: TomlPath, node: TableNode, data: TableData): void {
    const deletedKeys = [...node.entries.keys()].filter((key) => !data.has(key));
    // Setting comes first because deleting the last key can delete the table, whose place would be lost.
    for (const [key, value] of data) this.set([...path, key], value);
    for (const key of deletedKeys) this.delete([...path, key]);
    const location = locate(this.tree, path);
    if (location.depth < path.length) this.#insert(path, location, data);
  }

  // code-gauge-allow functionCognitiveComplexity -- The nesting is a loop over the items of each gap.
  #setArray(path: TomlPath, node: ArrayNode, data: readonly Data[], comments?: Comments): void {
    const current = node.items.map((item) => nodeToData(item.node));
    const sources = matchItems(current.map(canonicalize), data.map(canonicalize));
    const entries: ListEntry[] = sources.map((from, index) => ({ comment: comments?.[index], from }));
    const keptItems = new Set(sources);
    for (const { oldStart, oldEnd, newStart, newEnd } of listGaps(sources, current.length)) {
      const isReplaced =
        oldEnd - oldStart === newEnd - newStart &&
        !current.slice(oldStart, oldEnd).some((_, index) => keptItems.has(oldStart + index));
      for (let index = newStart; index < newEnd; index++) {
        const entry = entries[index] as ListEntry;
        const value = data[index] as Data;
        if (isReplaced) entry.from = oldStart + index - newStart;
        const replaced = entry.from === undefined ? undefined : current[entry.from];
        if ((Array.isArray(replaced) && Array.isArray(value)) || (replaced instanceof Map && value instanceof Map)) {
          this.set([...path, entry.from as number], value);
        } else {
          entry.format = (indent) => formatValue(value, indent, this.#style);
        }
      }
    }
    const list = locate(this.tree, path).node as ArrayNode;
    if (
      entries.length === list.items.length &&
      entries.every(({ comment, from }, i) => from === i && comment === undefined)
    ) {
      const patches = list.items.map(({ end, start }, index): Patch => {
        const text = entries[index]?.format?.(getLineIndent(this.text, start)) ?? this.text.slice(start, end);
        return { end, start, text };
      });
      this.#apply(patches);
    } else {
      this.#rewriteList(list, entries);
    }
  }

  #setTableArray(path: TomlPath, node: TableArrayNode, data: readonly TableData[]): void {
    const current = node.items.map((item) => nodeToData(item.node));
    // From the end, so that the indices of the tables still to be changed stay valid.
    for (const { oldStart, oldEnd, newStart, newEnd } of listGaps(
      matchInOrder(current.map(canonicalize), data.map(canonicalize)),
      current.length
    ).toReversed()) {
      const newTables = data.slice(newStart, newEnd);
      if (newTables.length === oldEnd - oldStart) {
        for (const [index, table] of newTables.entries()) this.set([...path, oldStart + index], table);
      } else {
        // Inserting comes first because deleting the last table deletes the array, whose place would be lost.
        for (const table of newTables.toReversed()) this.#insertTable(path, oldEnd, table);
        for (let index = oldEnd - 1; index >= oldStart; index--) this.delete([...path, index]);
      }
    }
  }

  /** Inserts a `[[table]]` before the one at the index, or after the last one. */
  #insertTable(arrayPath: TomlPath, index: number, data: TableData): void {
    const text = formatTable(data, getHeaderKeys(arrayPath), this.#style, true);
    if (index > 0) {
      this.#insertSectionAfter([...arrayPath, index - 1], text);
    } else {
      const { leadStart } = getSectionsUnder(this.tree, [...arrayPath, 0])[0] as Section;
      this.#insertText(leadStart, text + this.#style.eol);
    }
  }

  #insert(path: TomlPath, { node: parent, depth, dottedKeys }: Location, data: Data, comments?: Comments): void {
    const parentPath = path.slice(0, depth);
    const rest = path.slice(depth);
    if (parent.kind === 'scalar') {
      throw new TypeError(`Cannot set a value inside the scalar at ${JSON.stringify(parentPath)}.`);
    }
    if ((typeof rest[0] === 'string') !== (parent.kind === 'table')) {
      throw new TypeError(
        `Expected ${parent.kind === 'table' ? 'a string key' : 'an index'} at ${JSON.stringify(path)}.`
      );
    }

    if (parent.kind === 'table') {
      this.#insertPair(path, parent, dottedKeys, rest, data, comments !== undefined);
    } else if (rest[0] !== parent.items.length) {
      throw new RangeError(`Cannot leave a gap in the array at ${JSON.stringify(parentPath)}.`);
    } else if (parent.kind === 'array') {
      const format = (indent: string): string => this.#formatNested(rest.slice(1), data, indent);
      this.#rewriteList(parent, [...keepItems(parent.items), { format }]);
    } else if (rest.length === 1 && data instanceof Map) {
      this.#insertTable(parentPath, parent.items.length, data);
    } else if (typeof rest[1] === 'string') {
      this.#insertTable(parentPath, parent.items.length, new Map());
      this.set(path, data, comments);
      return;
    } else {
      throw createElementError(parentPath);
    }
    if (comments) this.set(path, data, comments);
  }

  /** Adds the keys at the start of `rest` to the table. The last of them holds what the rest of the path leads to. */
  #insertPair(
    path: TomlPath,
    parent: TableNode,
    dottedKeys: readonly string[],
    rest: TomlPath,
    data: Data,
    needsPair: boolean
  ): void {
    const firstIndex = rest.findIndex((key) => typeof key === 'number');
    const names = getHeaderKeys(firstIndex === -1 ? rest : rest.slice(0, firstIndex));
    const valuePath = rest.slice(names.length);
    const body = getBody(parent);
    const formatPair = (keys: readonly string[], indent: string): string =>
      `${formatKeys(keys)} = ${this.#formatNested(valuePath, data, indent)}`;

    if (path.length === 1 && !needsPair && (data instanceof Map || isTableArray(data))) {
      this.#appendSection(formatTable(new Map([[names[0] as string, data]]), [], this.#style));
    } else if (body && 'kind' in body) {
      const keys = [...dottedKeys, ...names];
      const entries: ListEntry[] = keepItems(body.statements);
      const lastIndex = body.statements.findLastIndex((statement) => startsWithKeys(statement, dottedKeys));
      entries.splice(lastIndex + 1, 0, { format: (indent) => formatPair(keys, indent) });
      this.#rewriteList(body, entries);
    } else if (body && (names.length === 1 || dottedKeys.length > 0)) {
      this.#insertStatement(body, dottedKeys, (indent) => formatPair([...dottedKeys, ...names], indent));
    } else {
      const parentPath = path.slice(0, path.length - rest.length);
      const header = `[${formatKeys([...getHeaderKeys(parentPath), ...names.slice(0, -1)])}]`;
      const text = `${header}${this.#style.eol}${formatPair(names.slice(-1), '')}${this.#style.eol}`;
      const lastElementIndex = parentPath.findLastIndex((key) => typeof key === 'number');
      if (lastElementIndex === -1) this.#appendSection(text);
      else this.#insertSectionAfter(parentPath.slice(0, lastElementIndex + 1), text);
    }
  }

  #insertStatement(section: Section, dottedKeys: readonly string[], format: (indent: string) => string): void {
    const { eol } = this.#style;
    const previous = section.statements.findLast((statement) => startsWithKeys(statement, dottedKeys));
    if (previous || section.path.length > 0) {
      const { lineEnd, start } = previous ?? section;
      const indent = getLineIndent(this.text, start);
      this.#insertText(lineEnd, eol + indent + format(indent));
      return;
    }
    const offset = skipFileComment(this.text);
    const isAtLineStart = offset === getContentStart(this.text) || this.text[offset - 1] === '\n';
    const lineBreak = isAtLineStart ? '' : eol;
    // Directly below the comment of the file, the key would own the comment.
    const blankLine =
      offset > getContentStart(this.text) && skipBlankLinesBackward(this.text, offset) === offset ? eol : '';
    const nextBlankLine = offset < this.text.length && skipBlankLines(this.text, offset) === offset ? eol : '';
    this.#insertText(offset, lineBreak + blankLine + format('') + eol + nextBlankLine);
  }

  #appendSection(text: string): void {
    const { eol } = this.#style;
    const isEmpty = this.text.length === getContentStart(this.text);
    const lineBreak = isEmpty || this.text.endsWith('\n') ? '' : eol;
    const blankLine = isEmpty || /\n\r?\n$/.test(this.text.slice(-3)) ? '' : eol;
    this.#insertText(this.text.length, lineBreak + blankLine + text);
  }

  #insertSectionAfter(path: TomlPath, text: string): void {
    const { eol } = this.#style;
    const section = getSectionsUnder(this.tree, path).at(-1) as Section;
    this.#insertText(getContentEnd(section), eol + eol + text.slice(0, -eol.length));
  }

  /** Writes the value with the arrays and inline tables on the path to it, none of which exists yet. */
  #formatNested(path: TomlPath, data: Data, indent: string): string {
    const [key, ...rest] = path;
    if (key === undefined) return formatValue(data, indent, this.#style);
    const text = this.#formatNested(rest, data, indent);
    if (typeof key === 'string') return `{ ${formatKeys([key])} = ${text} }`;
    if (key !== 0) throw new RangeError('A new array must start at the index 0.');
    return `[${text}]`;
  }

  #rewriteList(node: ArrayNode | InlineTableNode, entries: readonly ListEntry[]): void {
    const text = rewriteList(this.text, node, entries, this.#style.eol);
    this.#apply([{ end: node.end, start: node.start, text }]);
  }

  /** Deletes ranges of whole lines without leaving two blank lines where there was one on both sides. */
  #deleteLines(ranges: readonly { start: number; end: number }[]): void {
    const merged: Patch[] = [];
    for (const { start, end } of ranges.toSorted((a, b) => a.start - b.start)) {
      const last = merged.at(-1);
      if (last && start <= skipBlankLines(this.text, last.end)) last.end = Math.max(last.end, end);
      else merged.push({ end, start, text: '' });
    }
    for (const range of merged) {
      const blankStart = skipBlankLinesBackward(this.text, range.start);
      const blankEnd = skipBlankLines(this.text, range.end);
      if (blankEnd === this.text.length) Object.assign(range, { end: blankEnd, start: blankStart });
      else if (blankStart < range.start || blankStart === getContentStart(this.text)) range.end = blankEnd;
    }
    this.#apply(merged);
  }

  #insertText(offset: number, text: string): void {
    this.#apply([{ end: offset, start: offset, text }]);
  }

  /** Replaces ranges, which must be in order and must not overlap. */
  #apply(patches: readonly Patch[]): void {
    let text = '';
    let position = 0;
    for (const patch of patches) {
      text += this.text.slice(position, patch.start) + patch.text;
      position = patch.end;
    }
    text += this.text.slice(position);
    if (text === this.text) return;
    this.text = text;
    this.tree = parseTree(text);
  }
}

function createElementError(arrayPath: TomlPath): TypeError {
  return new TypeError(
    `Only a table can be an element of the [[array of tables]] at ${JSON.stringify(arrayPath)}. Set the whole array instead.`
  );
}

export function locate(tree: Tree, path: TomlPath): Location {
  let node: Node = tree.root;
  let dottedKeys: string[] = [];
  for (const [depth, key] of path.entries()) {
    const child = getChild(node, key);
    if (!child) return { depth, dottedKeys, node };
    dottedKeys = child.kind === 'table' && child.origin === 'dotted' ? [...dottedKeys, key as string] : [];
    node = child;
  }
  return { depth: path.length, dottedKeys, node };
}

function getBody(table: TableNode): Section | InlineTableNode | undefined {
  return table.origin === 'inline' ? table : table.body;
}

function getSectionsUnder(tree: Tree, path: TomlPath): Section[] {
  return tree.sections.filter((section) => path.every((key, i) => section.path[i] === key));
}

function getContentEnd(section: Section): number {
  return section.statements.at(-1)?.lineEnd ?? section.lineEnd;
}

function getHeaderKeys(path: TomlPath): string[] {
  return path.filter((key) => typeof key === 'string');
}

function startsWithKeys(statement: Statement, keys: readonly string[]): boolean {
  return keys.every((key, i) => statement.keys[i]?.name === key);
}

function keepItems(items: readonly unknown[]): { from: number }[] {
  return items.map((_, from) => ({ from }));
}

/**
 * Finds for each new item an equal current one that no other new item uses. Among equal items, those at an unchanged
 * index come first if the length is the same, and those in an unchanged order otherwise.
 */
function matchItems(oldContents: readonly string[], newContents: readonly string[]): (number | undefined)[] {
  const sources =
    oldContents.length === newContents.length
      ? newContents.map((content, index) => (content === oldContents[index] ? index : undefined))
      : matchInOrder(oldContents, newContents);
  const used = new Set(sources);
  const candidates = groupByContent(oldContents);
  for (const [content, group] of candidates) {
    const unused = group.filter((source) => !used.has(source));
    candidates.set(content, unused);
  }
  const filled = sources.map((source, index) => source ?? candidates.get(newContents[index] as string)?.pop());
  return oldContents.length === newContents.length ? filled : sortEqualItems(filled, newContents);
}

/** Gives the current items with the same content to the new ones in their order. */
function sortEqualItems(sources: readonly (number | undefined)[], contents: readonly string[]): (number | undefined)[] {
  const sorted = [...sources];
  for (const group of groupByContent(contents).values()) {
    const indices = group.filter((index) => sources[index] !== undefined);
    const ordered = indices.map((index) => sources[index] as number).toSorted((a, b) => b - a);
    for (const [i, index] of indices.entries()) sorted[index] = ordered[i];
  }
  return sorted;
}

/** Finds equal current items for as many new items as possible without changing the order of either. */
function matchInOrder(oldContents: readonly string[], newContents: readonly string[]): (number | undefined)[] {
  const sources = Array.from<number | undefined>({ length: newContents.length });
  let start = 0;
  while (start < sources.length && oldContents[start] === newContents[start]) sources[start] = start++;
  let [oldEnd, newEnd] = [oldContents.length, newContents.length];
  while (oldEnd > start && newEnd > start && oldContents[oldEnd - 1] === newContents[newEnd - 1]) {
    sources[--newEnd] = --oldEnd;
  }

  const candidates = groupByContent(oldContents.slice(start, oldEnd));
  const newItems = newContents.slice(start, newEnd);
  const pairCount = newItems.reduce((count, content) => count + (candidates.get(content)?.length ?? 0), 0);
  // Trying more pairs could take quadratic time.
  const maxShift = pairCount > MAX_COMPARISONS ? Math.ceil(MAX_COMPARISONS / newItems.length) : Infinity;
  // How many new items with the same content came before.
  const ranks = new Map<string, number>();
  // For each length, the matches of that length that end at the lowest current index.
  const matches: Match[] = [];
  for (const [index, content] of newItems.entries()) {
    const group = candidates.get(content) ?? [];
    const rank = ranks.get(content) ?? 0;
    ranks.set(content, rank + 1);
    const center = group.length - 1 - rank;
    for (const source of group.slice(Math.max(center - maxShift, 0), Math.max(center + maxShift + 1, 0))) {
      const length = countMatchesBefore(matches, source);
      matches[length] = { index, previous: matches[length - 1], source };
    }
  }
  let next = oldEnd;
  for (let match = matches.at(-1); match; match = match.previous) {
    const index = start + match.index;
    const previous = start + (match.previous?.source ?? -1);
    // Of equal items, prefer the one at an unchanged index.
    const stays = previous < index && index < next && oldContents[index] === newContents[index];
    next = stays ? index : start + match.source;
    sources[index] = next;
  }
  return sources;
}

/** Counts the matches with a lower source, which come first. */
function countMatchesBefore(matches: readonly Match[], source: number): number {
  let low = 0;
  let high = matches.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((matches[middle] as Match).source < source) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Lists the ranges of new items without a match, and of the current items between the matches around them. */
function listGaps(
  sources: readonly (number | undefined)[],
  currentCount: number
): { oldStart: number; oldEnd: number; newStart: number; newEnd: number }[] {
  const gaps = [];
  let oldStart = 0;
  let newStart = 0;
  for (const [index, source] of [...sources, currentCount].entries()) {
    if (source === undefined) continue;
    gaps.push({ newEnd: index, newStart, oldEnd: source, oldStart });
    oldStart = source + 1;
    newStart = index + 1;
  }
  return gaps;
}

/** Maps the canonical texts of items to their indices in descending order. */
function groupByContent(contents: readonly string[]): Map<string, number[]> {
  const indices = new Map<string, number[]>();
  for (const [index, content] of [...contents.entries()].toReversed()) {
    const group = indices.get(content);
    if (group) group.push(index);
    else indices.set(content, [index]);
  }
  return indices;
}

/** Skips the comment at the top of a text without keys above the first header, if a blank line ends the comment. */
function skipFileComment(text: string): number {
  const start = getContentStart(text);
  let offset = start;
  while (/^[\t ]*#/.test(getLine(text, offset))) offset = skipLine(text, offset);
  const end = skipBlankLines(text, offset);
  return end > offset || end === text.length ? end : start;
}

function skipBlankLines(text: string, start: number): number {
  let offset = start;
  while (offset < text.length && getLine(text, offset).trim() === '') offset = skipLine(text, offset);
  return offset;
}

function skipBlankLinesBackward(text: string, start: number): number {
  let offset = start;
  while (offset > getContentStart(text)) {
    const lineStart = offset === 1 ? 0 : Math.max(text.lastIndexOf('\n', offset - 2) + 1, getContentStart(text));
    if (text.slice(lineStart, offset).trim() !== '') break;
    offset = lineStart;
  }
  return offset;
}

function getLine(text: string, start: number): string {
  return text.slice(start, skipLine(text, start));
}

function skipLine(text: string, start: number): number {
  const newline = text.indexOf('\n', start);
  return newline === -1 ? text.length : newline + 1;
}
