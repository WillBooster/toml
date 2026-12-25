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
  /** What an array contained when it was read, to notice later that elements moved. */
  items?: readonly TomlValue[];
  /** The keys that a table had when it was read, if a blank line separates comments from a key below them. */
  keys?: readonly string[];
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
  if (comments) commentsByContainer.set(copy, { ...comments, items });
}

/**
 * Returns the comments in a table or array as it is now. Comments that a blank line separates from a deleted entry move
 * to the next one that is left, or to the end.
 */
export function getCurrentComments(container: object): ContainerComments | undefined {
  const comments = commentsByContainer.get(container);
  if (!comments) return undefined;
  const places = findPlaces(container, comments);
  if (!places) return comments;

  const entries: ContainerComments['entries'] = new Map();
  let orphans = '';
  for (const [oldPlace, place] of places) {
    const { above, beside } = comments.entries.get(oldPlace) ?? { above: '', beside: '' };
    if (place === undefined) {
      const blankLine = above.lastIndexOf('\n\n');
      if (blankLine !== -1) orphans = joinLines(orphans, above.slice(0, blankLine + 2));
    } else if (above || beside || orphans) {
      entries.set(place, { above: joinLines(orphans, above), beside });
      orphans = '';
    }
  }
  const end = joinLines(orphans, comments.end ?? '');
  return { ...comments, end: end.endsWith('\n\n') ? end.slice(0, -1) : end, entries };
}

/**
 * Pairs the keys or indices that the entries had with those that they have now, unless no comment depends on that. Once
 * an array has changed, only a value that was and is unique in it is found, because equal elements could be mistaken for
 * each other.
 */
function findPlaces(
  container: object,
  { items: oldItems, keys }: ContainerComments
): [string | number, string | number | undefined][] | undefined {
  if (!Array.isArray(container)) {
    if (!keys) return undefined;
    // Keys whose value is `undefined` are not written.
    const currentKeys = new Set(
      Object.entries(container).flatMap(([key, value]) => (value === undefined ? [] : [key]))
    );
    return keys.map((key) => [key, currentKeys.has(key) ? key : undefined]);
  }
  const items: readonly unknown[] = container;
  const isUnchanged =
    items.length === oldItems?.length && items.every((item, index) => Object.is(item, oldItems[index]));
  if (!oldItems || isUnchanged) return undefined;
  const identities = oldItems.map(toIdentity);
  const [oldIndices, indices] = [mapUniqueItems(identities), mapUniqueItems(items.map(toIdentity))];
  return identities.map((item, index) => [index, oldIndices.get(item) === undefined ? undefined : indices.get(item)]);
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
export function joinLines(first: CommentLines, second: CommentLines): CommentLines {
  return first + (first.endsWith('\n\n') ? stripBlankLine(second) : second);
}

export function stripBlankLine(lines: CommentLines): CommentLines {
  return lines.startsWith('\n') ? lines.slice(1) : lines;
}
