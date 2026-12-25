import { locate } from './locate.js';
import { parseSection } from './parseTree.js';
import type { BlockTableNode, Node, Section, Statement, Tree, ValueNode } from './tree.js';

/** A part of a text to replace. `end` is exclusive. */
export interface Patch {
  start: number;
  end: number;
  text: string;
}

/**
 * Brings the tree up to date with a text whose patches add no header, by reading only the section that contains them.
 * Returns `false` without a change if they do not lie below a single header, or if other headers extend the dotted
 * tables of that section.
 */
export function updateTree(tree: Tree, oldText: string, text: string, patches: readonly Patch[]): boolean {
  const [first, last] = [patches[0], patches.at(-1)];
  if (!first || !last) return false;
  const index = tree.sections.findLastIndex((section) => section.lineEnd <= first.start);
  const section = tree.sections[index] as Section;
  const oldEnd = tree.sections[index + 1]?.leadStart ?? oldText.length;
  const table = locate(tree, section.path).node as BlockTableNode;
  if (
    last.end > oldEnd ||
    ![...table.entries.values()].every((child) => isHeaderTable(child) || isOwn(child, section))
  ) {
    return false;
  }

  const headerTables = [...table.entries].filter(([, child]) => isHeaderTable(child));
  // Most tables have no tables inside, and need no search through all headers.
  const earlierSections = headerTables.length > 0 ? tree.sections.slice(0, index) : [];
  const earlierKeys = listChildKeys(earlierSections, section.path);
  const laterTables = headerTables.filter(([key]) => !earlierKeys.has(key));
  for (const [key, child] of table.entries) if (!isHeaderTable(child)) table.entries.delete(key);
  section.statements = [];
  const shift = text.length - oldText.length;
  const oldComments = tree.comments;
  tree.comments = oldComments.filter((comment) => comment < section.lineEnd);
  parseSection(text, tree, table, section, oldEnd + shift);
  moveToEnd(table.entries, laterTables);
  for (const comment of oldComments) if (comment >= oldEnd) tree.comments.push(comment + shift);
  if (shift !== 0) for (const next of tree.sections.slice(index + 1)) shiftSection(next, shift);
  return true;
}

/** Returns the keys of the tables in the table at the path that the headers of the sections lead to. */
function listChildKeys(sections: readonly Section[], path: Section['path']): Set<string | number | undefined> {
  return new Set(
    sections
      .filter((section) => path.every((key, index) => section.path[index] === key))
      .map((section) => section.path[path.length])
  );
}

/** Puts entries behind the others, such as those of a section that was just read again. */
function moveToEnd(entries: Map<string, Node>, moved: readonly [string, Node][]): void {
  for (const [key, child] of moved) {
    entries.delete(key);
    entries.set(key, child);
  }
}

function isHeaderTable(node: Node): boolean {
  return (
    node.kind === 'tableArray' || (node.kind === 'table' && (node.origin === 'header' || node.origin === 'implicit'))
  );
}

/** Whether only the `key = value` pairs of the section define the node. */
function isOwn(node: Node, section: Section): boolean {
  if (node.kind !== 'table' || node.origin !== 'dotted') return !isHeaderTable(node);
  return node.body === section && [...node.entries.values()].every((child) => isOwn(child, section));
}

function shiftSection(section: Section, shift: number): void {
  section.leadStart += shift;
  section.start += shift;
  section.lineEnd += shift;
  for (const statement of section.statements) shiftStatement(statement, shift);
}

function shiftStatement(statement: Statement, shift: number): void {
  statement.leadStart += shift;
  statement.start += shift;
  statement.end += shift;
  statement.lineEnd += shift;
  if (statement.comma !== undefined) statement.comma += shift;
  shiftValue(statement.node, shift);
}

function shiftValue(node: ValueNode, shift: number): void {
  node.start += shift;
  node.end += shift;
  if (node.kind === 'table') {
    for (const statement of node.statements) shiftStatement(statement, shift);
  } else if (node.kind === 'array') {
    for (const item of node.items) {
      item.start += shift;
      item.end += shift;
      if (item.comma !== undefined) item.comma += shift;
      shiftValue(item.node, shift);
    }
  }
}
