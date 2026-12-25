import type { TomlDateTime } from './dateTime.js';

export type TomlPath = readonly (string | number)[];

/** Offsets are UTF-16 code units in the text, and `end` is exclusive. */
interface Range {
  start: number;
  end: number;
}

export interface Tree {
  /** The start of each comment, in order. */
  comments: number[];
  root: TableNode;
  /** The keys above the first header, followed by every `[table]` and `[[array of tables]]` in order. */
  sections: [Section, ...Section[]];
}

export interface Section {
  statements: Statement[];
  /** Resolved from the root, with the index of each element of an array of tables. */
  path: (string | number)[];
  /** The start of the comment lines directly above the header, or of the header line. */
  leadStart: number;
  start: number;
  /** The end of the header line, before its line break. For the root section, the start of the text. */
  lineEnd: number;
}

export interface Statement extends ListItem {
  keys: Key[];
  leadStart: number;
  lineEnd: number;
}

export interface Key {
  name: string;
  start: number;
}

/** An element of an array, or a `key = value` of an inline table. */
export interface ListItem extends Range {
  node: ValueNode;
  /** The offset of the comma after the item. */
  comma?: number;
}

export interface ScalarNode extends Range {
  kind: 'scalar';
  value: string | number | bigint | boolean | TomlDateTime;
  isInteger: boolean;
}

export interface ArrayNode extends Range {
  kind: 'array';
  items: ListItem[];
}

export interface InlineTableNode extends Range {
  kind: 'table';
  origin: 'inline';
  entries: Map<string, Node>;
  statements: Statement[];
}

export interface BlockTableNode {
  kind: 'table';
  /** `implicit` tables exist only through the headers of their descendants, and `dotted` ones through dotted keys. */
  origin: 'root' | 'header' | 'implicit' | 'dotted';
  entries: Map<string, Node>;
  /** What holds the `key = value` pairs of the table. Implicit tables have none. */
  body?: Body;
}

/** `[[array of tables]]` */
export interface TableArrayNode {
  kind: 'tableArray';
  items: { node: BlockTableNode }[];
}

/** What holds `key = value` pairs. */
export type Body = Section | InlineTableNode;
export type ValueNode = ScalarNode | ArrayNode | InlineTableNode;
export type TableNode = InlineTableNode | BlockTableNode;
export type Node = ValueNode | BlockTableNode | TableArrayNode;
