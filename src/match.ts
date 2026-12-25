/** The current item that a new one keeps or replaces. */
export interface Source {
  index: number;
  /** Whether the item is kept, but not in order with the others. */
  isMoved: boolean;
}

/** A pair of a current and a new item. */
interface Match {
  source: number;
  index: number;
}

/** The part of both lists between their equal ends. */
interface Change {
  start: number;
  oldEnd: number;
  newEnd: number;
}

/** A match that ends the heaviest sequence of matches in the order of both lists. */
interface OrderedMatch extends Match {
  previous?: OrderedMatch;
  weight: number;
}

/**
 * Finds for each new item the current one that it keeps or replaces, which no other new item uses. Equal items are kept.
 * Those that repeat are found only at the unchanged ends and at unchanged indices. The other new items replace the other
 * current ones at the same index if the changed part keeps its length, and otherwise between two items that are kept in
 * order if there are as many of them. `hasComments` tells whether a range of the current items contains comments.
 *
 * @throws {TypeError} if a changed part with comments has an item that is still in the new list and that repeats in either list.
 */
// code-gauge-allow functionCognitiveComplexity -- The refusal and the pairing share the same few lists.
export function matchItems(
  oldContents: readonly string[],
  newContents: readonly string[],
  hasComments: (start: number, end: number) => boolean
): (Source | undefined)[] {
  const { newEnd, oldEnd, start } = findChange(oldContents, newContents);
  const [oldGroups, newGroups] = [groupByContent(oldContents), groupByContent(newContents)];
  const isUnique = (content: string): boolean =>
    oldGroups.get(content)?.length === 1 && newGroups.get(content)?.length === 1;
  const isUnclear = oldContents.slice(start, oldEnd).some((content) => newGroups.has(content) && !isUnique(content));
  if (isUnclear && hasComments(start, oldEnd)) {
    throw new TypeError(
      'Cannot tell which of several equal elements the comments belong to. Set or delete single elements by their indices instead.'
    );
  }

  const keepsLength = oldEnd === newEnd;
  const matches: Match[] = [];
  for (let index = start; index < newEnd; index++) {
    const content = newContents[index] as string;
    if (isUnique(content)) matches.push({ index, source: oldGroups.get(content)?.[0] as number });
    else if (keepsLength && !isUnique(oldContents[index] as string)) matches.push({ index, source: index });
  }
  const sources = newContents.map((_, index): Source | undefined => {
    if (index < start) return { index, isMoved: false };
    return index < newEnd ? undefined : { index: index - newEnd + oldEnd, isMoved: false };
  });
  const orderedMatches = findLongestInOrder(matches, oldContents.length, keepsLength);
  const replacements = keepsLength ? [] : findReplacements(matches, orderedMatches, { newEnd, oldEnd, start });
  for (const { index, source } of matches) sources[index] = { index: source, isMoved: true };
  for (const { index, source } of [...orderedMatches, ...replacements]) {
    sources[index] = { index: source, isMoved: false };
  }
  return sources;
}

/** Pairs the items without a match between two ordered matches if both lists have the same number of them there. */
function findReplacements(matches: readonly Match[], orderedMatches: readonly Match[], change: Change): Match[] {
  const matchedSources = new Set(matches.map(({ source }) => source));
  const matchedIndices = new Set(matches.map(({ index }) => index));
  const replacements: Match[] = [];
  let [oldStart, newStart] = [change.start, change.start];
  for (const { index: newEnd, source: oldEnd } of [
    ...orderedMatches,
    { index: change.newEnd, source: change.oldEnd },
  ]) {
    const removed = listUnmatched(oldStart, oldEnd, matchedSources);
    const added = listUnmatched(newStart, newEnd, matchedIndices);
    if (removed.length === added.length) {
      for (const [i, index] of added.entries()) replacements.push({ index, source: removed[i] as number });
    }
    [oldStart, newStart] = [oldEnd + 1, newEnd + 1];
  }
  return replacements;
}

function listUnmatched(start: number, end: number, matched: ReadonlySet<number>): number[] {
  return Array.from({ length: end - start }, (_, i) => start + i).filter((index) => !matched.has(index));
}

/** Finds what is between the equal items at the start and at the end of both lists. */
function findChange(oldContents: readonly string[], newContents: readonly string[]): Change {
  let start = 0;
  while (start < newContents.length && oldContents[start] === newContents[start]) start++;
  let [oldEnd, newEnd] = [oldContents.length, newContents.length];
  while (oldEnd > start && newEnd > start && oldContents[oldEnd - 1] === newContents[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  return { newEnd, oldEnd, start };
}

/** Finds the longest sequence of matches whose sources ascend, with all those at unchanged indices if `keepsIndices`. */
function findLongestInOrder(matches: readonly Match[], sourceCount: number, keepsIndices: boolean): Match[] {
  // A Fenwick tree of the heaviest sequences by the source at their end.
  const tree: OrderedMatch[] = [];
  let heaviest: OrderedMatch | undefined;
  for (const match of matches) {
    let previous: OrderedMatch | undefined;
    for (let node = match.source; node > 0; node &= node - 1) previous = getHeavier(previous, tree[node]);
    // All others together weigh less than one match at an unchanged index.
    const ownWeight = keepsIndices && match.source === match.index ? matches.length : 1;
    const ordered = { ...match, previous, weight: (previous?.weight ?? 0) + ownWeight };
    for (let node = match.source + 1; node <= sourceCount; node += node & -node) {
      tree[node] = getHeavier(tree[node], ordered) as OrderedMatch;
    }
    heaviest = getHeavier(heaviest, ordered);
  }
  const result: Match[] = [];
  for (let match = heaviest; match; match = match.previous) result.push(match);
  return result.toReversed();
}

function getHeavier(first: OrderedMatch | undefined, second: OrderedMatch | undefined): OrderedMatch | undefined {
  return (second?.weight ?? 0) > (first?.weight ?? 0) ? second : first;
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
