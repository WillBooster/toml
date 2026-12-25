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
 * Finds for each new item an equal current one that no other new item uses. `texts` are the texts of the current items
 * with their comments.
 *
 * @throws {TypeError} if equal items between the unchanged ends of the lists make it unclear what to keep.
 */
export function matchItems(
  oldContents: readonly string[],
  newContents: readonly string[],
  texts: readonly string[],
  keepsOrder: boolean
): (number | undefined)[] {
  const sources = Array.from<number | undefined>({ length: newContents.length });
  let start = 0;
  while (start < sources.length && oldContents[start] === newContents[start]) sources[start] = start++;
  let [oldEnd, newEnd] = [oldContents.length, newContents.length];
  while (oldEnd > start && newEnd > start && oldContents[oldEnd - 1] === newContents[newEnd - 1]) {
    sources[--newEnd] = --oldEnd;
  }
  const matches = matchByContent(
    oldContents.slice(start, oldEnd),
    newContents.slice(start, newEnd),
    texts.slice(start, oldEnd),
    keepsOrder
  );
  for (const { index, source } of matches) sources[start + index] = start + source;
  return sources;
}

function matchByContent(
  oldContents: readonly string[],
  newContents: readonly string[],
  texts: readonly string[],
  keepsOrder: boolean
): Match[] {
  const candidates = groupByContent(oldContents);
  let hasEqualItems = false;
  const matches: Match[] = [];
  for (const [content, indices] of groupByContent(newContents)) {
    const group = candidates.get(content) ?? [];
    if (new Set(group.map((source) => texts[source])).size > 1) throw createAmbiguityError();
    if (group.length > 0 && group.length + indices.length > 2) hasEqualItems = true;
    for (const [i, source] of group.slice(0, indices.length).entries()) {
      matches.push({ index: indices[i] as number, source });
    }
  }
  if (!keepsOrder) return matches;

  const kept = findLongestInOrder(matches.toSorted((a, b) => a.index - b.index));
  // Other pairs of equal items could keep more of the items around them.
  if (kept.length < matches.length && hasEqualItems) throw createAmbiguityError();
  return kept;
}

function createAmbiguityError(): TypeError {
  return new TypeError(
    'Cannot tell which of several equal elements to keep. Set or delete single elements by their indices instead.'
  );
}

/** Finds the longest sequence of matches whose sources ascend. */
function findLongestInOrder(matches: readonly Match[]): Match[] {
  // For each length, the sequence of that length that ends at the lowest source.
  const ends: OrderedMatch[] = [];
  for (const match of matches) {
    const length = countMatchesBefore(ends, match.source);
    ends[length] = { ...match, previous: ends[length - 1] };
  }
  const result: Match[] = [];
  for (let match = ends.at(-1); match; match = match.previous) result.push(match);
  return result;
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
