/** An equal pair of a current and a new item. */
interface Match {
  source: number;
  index: number;
}

/** A match that ends the heaviest sequence of matches in the order of both lists. */
interface OrderedMatch extends Match {
  previous?: OrderedMatch;
  weight: number;
}

/**
 * Finds for each new item an equal current one that no other new item uses. Items that repeat are found only at the
 * unchanged ends and at unchanged indices. `hasComments` tells whether a range of the
 * current items contains comments.
 *
 * @throws {TypeError} if a changed part with comments has an item that is still in the new list and that repeats in either list.
 */
// code-gauge-allow functionCognitiveComplexity -- The refusal and the pairing share the same few lists.
export function matchItems(
  oldContents: readonly string[],
  newContents: readonly string[],
  keepsOrder: boolean,
  hasComments: (start: number, end: number) => boolean
): (number | undefined)[] {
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

  const matches: Match[] = [];
  for (let index = start; index < newEnd; index++) {
    const content = newContents[index] as string;
    if (isUnique(content)) matches.push({ index, source: oldGroups.get(content)?.[0] as number });
    else if (oldEnd === newEnd && oldContents[index] === content) matches.push({ index, source: index });
  }
  const sources = newContents.map((_, index) => {
    if (index < start) return index;
    return index < newEnd ? undefined : index - newEnd + oldEnd;
  });
  for (const { index, source } of keepsOrder ? findLongestInOrder(matches, oldContents.length) : matches)
    sources[index] = source;
  return sources;
}

/** Finds what is between the equal items at the start and at the end of both lists. */
function findChange(
  oldContents: readonly string[],
  newContents: readonly string[]
): { start: number; oldEnd: number; newEnd: number } {
  let start = 0;
  while (start < newContents.length && oldContents[start] === newContents[start]) start++;
  let [oldEnd, newEnd] = [oldContents.length, newContents.length];
  while (oldEnd > start && newEnd > start && oldContents[oldEnd - 1] === newContents[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  return { newEnd, oldEnd, start };
}

/** Finds the longest sequence of matches whose sources ascend, with the most matches at unchanged indices. */
function findLongestInOrder(matches: readonly Match[], sourceCount: number): Match[] {
  // A Fenwick tree of the heaviest sequences by the source at their end.
  const tree: OrderedMatch[] = [];
  let heaviest: OrderedMatch | undefined;
  for (const match of matches) {
    let previous: OrderedMatch | undefined;
    for (let node = match.source; node > 0; node &= node - 1) previous = getHeavier(previous, tree[node]);
    // All unchanged indices together weigh less than one more match.
    const ownWeight = matches.length + 1 + Number(match.source === match.index);
    const ordered = { ...match, previous, weight: (previous?.weight ?? 0) + ownWeight };
    for (let node = match.source + 1; node <= sourceCount; node += node & -node) {
      tree[node] = getHeavier(tree[node], ordered) as OrderedMatch;
    }
    heaviest = getHeavier(heaviest, ordered);
  }
  const result: Match[] = [];
  for (let match = heaviest; match; match = match.previous) result.push(match);
  return result;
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
