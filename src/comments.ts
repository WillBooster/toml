import type { TomlTable, TomlValue } from './data.js';

/**
 * Comment lines. Each ends with a line feed, and so does each blank line between them. A blank line at the start or at
 * the end separates them from what is there.
 */
export type CommentLines = string;

/** The comments that `parse` found next to the content of a table or an array. */
export interface ContainerComments {
  /** The comments at each key or index. */
  entries: Map<string | number, EntryComments>;
  /** The comment behind the opening bracket. */
  opening?: string;
  /** Below the last element, or below the last `key = value` of the table. */
  end?: CommentLines;
  /** At the top of the file, separated from what follows. */
  head?: CommentLines;
  /** At the end of the file, separated from the last table. */
  foot?: CommentLines;
  items?: ArrayItems;
}

interface ArrayItems {
  scalars?: Map<unknown, number>;
  objects?: WeakMap<object, number>;
  original?: readonly (TomlValue | undefined)[];
}

export interface EntryComments {
  /** An empty string means none, also in `beside`. */
  above: CommentLines;
  /** The comment on the same line. */
  beside: string;
}

const NEGATIVE_ZERO = Symbol('-0');

/** The values stay free of extra properties, so that they compare, copy, and serialize like any others. */
const commentsByContainer = new WeakMap<object, ContainerComments>();

export function getComments(container: object): ContainerComments | undefined {
  return commentsByContainer.get(container);
}

export function createComments(container: TomlTable | TomlValue[]): ContainerComments {
  const comments = { entries: new Map() };
  commentsByContainer.set(container, comments);
  return comments;
}

export function rememberItems(array: TomlValue[], copy?: TomlValue[]): void {
  const comments = commentsByContainer.get(array);
  if (!comments) return;
  if (copy) commentsByContainer.set(copy, comments);
  if (comments.entries.size === 0) return;

  const items: ArrayItems = {};
  comments.items = items;
  let scalarCount = 0;
  for (const key of comments.entries.keys()) {
    const index = key as number;
    const item = array[index];
    if (typeof item === 'object') (items.objects ??= new WeakMap()).set(item, index);
    else scalarCount++;
  }
  if (!scalarCount) return;
  if (copy && preferSnapshot(array, scalarCount, comments.entries.size)) {
    items.original = rememberScalars(array, items);
    return;
  }
  items.scalars = uniqueScalars(array, comments.entries);
  if (items.scalars.size < scalarCount) items.original = rememberScalars(copy ? array : [...array], items);
}

// Estimate four array slots per map entry. A snapshot also needs a weak index for each uncommented object.
function preferSnapshot(array: readonly TomlValue[], scalarCount: number, entryCount: number): boolean {
  const budget = scalarCount - array.length / 4;
  if (budget < 0) return false;
  if (budget >= array.length - entryCount) return true;
  let remaining = entryCount - array.length / 4;
  for (const item of array) if (typeof item === 'object' && --remaining < 0) return false;
  return true;
}

// Reuse the parser's scratch array for dense scalar comments or when repeated values need an exact sequence check.
function rememberScalars(array: (TomlValue | undefined)[], items: ArrayItems): readonly (TomlValue | undefined)[] {
  for (let index = 0; index < array.length; index++) {
    const item = array[index];
    if (typeof item === 'object') {
      (items.objects ??= new WeakMap()).set(item, index);
      array[index] = undefined;
    }
  }
  return array;
}

export function getCurrentComments(container: object): ContainerComments | undefined {
  const comments = commentsByContainer.get(container);
  if (!comments?.items || !Array.isArray(container)) return comments;
  const array: readonly unknown[] = container;
  if (isUnchanged(array, comments.items, comments.entries.size)) return comments;
  const positions = findPositions(array, comments.entries, comments.items);
  const entries: ContainerComments['entries'] = new Map();
  for (const [entry, index] of positions) if (index >= 0) entries.set(index, entry);
  if (entries.size === 0 && !comments.opening && !comments.end) return undefined;
  return { ...comments, entries };
}

function findPositions(
  array: readonly unknown[],
  entries: ContainerComments['entries'],
  { objects, original, scalars = original && uniqueScalars(original, entries) }: ArrayItems
): Map<EntryComments, number> {
  const positions = new Map<EntryComments, number>();
  for (let index = 0; index < array.length; index++) {
    const item = array[index];
    const old = typeof item === 'object' && item ? objects?.get(item) : scalars?.get(toIdentity(item));
    const entry = old === undefined ? undefined : entries.get(old);
    if (entry) positions.set(entry, positions.has(entry) ? -1 : index);
  }
  return positions;
}

function isUnchanged(
  array: readonly unknown[],
  { objects, original, scalars }: ArrayItems,
  entryCount: number
): boolean {
  if (array.length !== (original?.length ?? entryCount)) return false;
  return array.every((item, index) => {
    if (typeof item === 'object' && item) return objects?.get(item) === index;
    return original ? Object.is(item, original[index]) : scalars?.get(toIdentity(item)) === index;
  });
}

function uniqueScalars(original: readonly unknown[], entries: ContainerComments['entries']): Map<unknown, number> {
  const indices = new Map<unknown, number>();
  for (const key of entries.keys()) {
    const index = key as number;
    const value = original[index];
    if (value !== undefined && typeof value !== 'object') indices.set(toIdentity(value), index);
  }
  for (let index = 0; index < original.length; index++) {
    const identity = toIdentity(original[index]);
    const first = indices.get(identity);
    if (first !== undefined && first !== index) {
      indices.delete(identity);
      if (indices.size === 0) break;
    }
  }
  return indices;
}

/** Tells the zeros of both signs apart, which a map does not, although TOML does. */
function toIdentity(item: unknown): unknown {
  return Object.is(item, -0) ? NEGATIVE_ZERO : item;
}

/** Joins comment lines without doubling a blank line between them. */
export function joinLines(parts: readonly CommentLines[]): CommentLines {
  let isAfterBlankLine = false;
  return parts
    .filter(Boolean)
    .map((part) => {
      const lines = isAfterBlankLine ? stripBlankLine(part) : part;
      isAfterBlankLine = part.endsWith('\n\n');
      return lines;
    })
    .join('');
}

export function stripBlankLine(lines: CommentLines): CommentLines {
  return lines.startsWith('\n') ? lines.slice(1) : lines;
}
