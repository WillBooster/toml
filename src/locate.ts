import type { Node, TomlPath, Tree } from './tree.js';

export interface Location {
  /** The deepest existing node on the path. */
  node: Node;
  /** How many elements of the path lead to the node. */
  depth: number;
  /** The keys that lead to the node from the header or inline table around it, if the node is a dotted table. */
  dottedKeys: string[];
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

function getChild(node: Node, key: string | number): Node | undefined {
  if (node.kind === 'scalar') return undefined;
  if (node.kind === 'table') return typeof key === 'string' ? node.entries.get(key) : undefined;
  return typeof key === 'number' ? node.items[key]?.node : undefined;
}
