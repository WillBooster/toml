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
  /** What an array with comments at its elements contained when it was read, to notice later that they moved. */
  items?: readonly TomlValue[];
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

/** Hands the comments of an array to a copy, and remembers what the copy contains. */
export function moveArrayComments(items: readonly TomlValue[], copy: readonly TomlValue[]): void {
  const comments = commentsByContainer.get(items);
  if (!comments) return;
  commentsByContainer.set(copy, comments);
  rememberItems(copy, items);
}

/** `items` is a copy of what the array contains, which is kept only if comments at elements depend on it. */
export function rememberItems(array: readonly TomlValue[], items: readonly TomlValue[]): void {
  const comments = commentsByContainer.get(array);
  if (comments && comments.entries.size > 0) comments.items = items;
}

/**
 * Returns the comments in a table or array as it is now. Once an array has changed, only the comments of a value that was
 * and is unique in it are left, because equal elements could be mistaken for each other.
 */
export function getCurrentComments(container: object): ContainerComments | undefined {
  const comments = commentsByContainer.get(container);
  const oldItems = comments?.items;
  if (!oldItems || !Array.isArray(container)) return comments;
  const items: readonly unknown[] = container;
  if (items.length === oldItems.length && items.every((item, index) => Object.is(item, oldItems[index]))) {
    return comments;
  }

  const identities = oldItems.map(toIdentity);
  const [oldIndices, indices] = [mapUniqueItems(identities), mapUniqueItems(items.map(toIdentity))];
  const entries: ContainerComments['entries'] = new Map();
  for (const [oldIndex, entry] of comments.entries) {
    const identity = identities[oldIndex as number];
    const index = oldIndices.get(identity) === undefined ? undefined : indices.get(identity);
    if (index !== undefined) entries.set(index, entry);
  }
  return { ...comments, entries };
}

/** Maps each item to its index, or to `undefined` if it repeats. */
function mapUniqueItems(items: readonly unknown[]): Map<unknown, number | undefined> {
  const indices = new Map<unknown, number | undefined>();
  for (const [index, item] of items.entries()) indices.set(item, indices.has(item) ? undefined : index);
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
