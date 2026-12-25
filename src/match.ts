/** An equal pair of a current and a new item. */
interface Match {
  source: number;
  index: number;
}

/** A match that ends the longest sequence of matches found in the order of both lists. */
interface OrderedMatch extends Match {
  previous?: OrderedMatch;
}

/**
 * Finds for each new item an equal current one that no other new item uses. `hasComments` tells whether a range of the
 * current items contains comments.
 *
 * @throws {TypeError} if a changed part with comments has an item that is still in the new list and that repeats in either list.
 */
export function matchItems(
  oldContents: readonly string[],
  newContents: readonly string[],
  keepsOrder: boolean,
  hasComments: (start: number, end: number) => boolean
): (number | undefined)[] {
  const sources = Array.from<number | undefined>({ length: newContents.length });
  let start = 0;
  while (start < sources.length && oldContents[start] === newContents[start]) sources[start] = start++;
  let [oldEnd, newEnd] = [oldContents.length, newContents.length];
  while (oldEnd > start && newEnd > start && oldContents[oldEnd - 1] === newContents[newEnd - 1]) {
    sources[--newEnd] = --oldEnd;
  }

  const [oldGroups, newGroups] = [groupByContent(oldContents), groupByContent(newContents)];
  const isUnclear = oldContents.slice(start, oldEnd).some((content) => {
    const newCount = newGroups.get(content)?.length ?? 0;
    return newCount > 0 && newCount + (oldGroups.get(content)?.length ?? 0) > 2;
  });
  if (isUnclear && hasComments(start, oldEnd)) {
    throw new TypeError(
      'Cannot tell which of several equal elements the comments belong to. Set or delete single elements by their indices instead.'
    );
  }

  const candidates = groupByContent(oldContents.slice(start, oldEnd));
  const matches = [...groupByContent(newContents.slice(start, newEnd))].flatMap(([content, indices]) =>
    (candidates.get(content) ?? [])
      .slice(0, indices.length)
      .map((source, i) => ({ index: start + (indices[i] as number), source: start + source }))
  );
  for (const { index, source } of keepsOrder ? findLongestInOrder(matches) : matches) sources[index] = source;
  return sources;
}

/** Finds the longest sequence of matches whose sources ascend. */
function findLongestInOrder(matches: readonly Match[]): Match[] {
  // For each length, the sequence of that length that ends at the lowest source.
  const ends: OrderedMatch[] = [];
  const sources: number[] = [];
  for (const match of matches.toSorted((a, b) => a.index - b.index)) {
    const length = countBefore(sources, match.source);
    sources[length] = match.source;
    ends[length] = { ...match, previous: ends[length - 1] };
  }
  const result: Match[] = [];
  for (let match = ends.at(-1); match; match = match.previous) result.push(match);
  return result;
}

/** Counts the numbers in an ascending list that are lower than the limit. */
export function countBefore(numbers: readonly number[], limit: number): number {
  let low = 0;
  let high = numbers.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((numbers[middle] as number) < limit) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** Maps the canonical texts of items to their indices in ascending order. */
function groupByContent(contents: readonly string[]): Map<string, number[]> {
  const indices = new Map<string, number[]>();
  for (const [index, content] of contents.entries()) {
    const group = indices.get(content);
    if (group) group.push(index);
    else indices.set(content, [index]);
  }
  return indices;
}
