/* oxlint-disable unicorn/prefer-code-point -- All comparisons are with ASCII characters, for which `charCodeAt` is faster. */
import type { ContainerComments } from './comments.js';
import { createComments, getComments, moveArrayComments, stripBlankLine } from './comments.js';
import type { TomlTable, TomlValue } from './data.js';
import { MAX_DEPTH, setProperty } from './data.js';
import type { TomlParseError } from './error.js';
import { getContentStart, Scanner } from './scanner.js';
import type {
  BlockTableNode,
  Body,
  InlineTableNode,
  ListItem,
  Node,
  Section,
  Statement,
  TableNode,
  Tree,
  ValueNode,
} from './tree.js';

const [HASH, COMMA, DOT, EQUALS] = [0x23, 0x2c, 0x2e, 0x3d];
const [OPENING_BRACKET, CLOSING_BRACKET, OPENING_BRACE, CLOSING_BRACE] = [0x5b, 0x5d, 0x7b, 0x7d];

/** The entries of tables that have none so far, if there is no tree. */
const NO_ENTRIES = new Map<string, Node>();

/** Reads the values, and remembers the comments next to them. */
export function parseValues(text: string, integersAsBigInt = false): TomlTable {
  const root = createTable('root', {}, { leadStart: 0, lineEnd: 0, path: [], start: 0, statements: [] });
  new Parser(text, undefined, integersAsBigInt).parse(root);
  return root.value as TomlTable;
}

/** Reads the offsets of everything that an edit can change. */
export function parseTree(text: string): Tree {
  const start = getContentStart(text);
  const section: Section = { leadStart: start, lineEnd: start, path: [], start, statements: [] };
  const tree: Tree = { comments: [], root: createTable('root', undefined, section), sections: [section] };
  new Parser(text, tree).parse(tree.root);
  return tree;
}

/** Reads the headers and all that follows them from the offset on, which the tree does not contain yet. */
export function parseAppended(text: string, tree: Tree, start: number): void {
  new Parser(text, tree).parseAppended(tree.root, start);
}

/** Reads the lines from the end of a header to the offset into the section, which must have no statements yet. */
export function parseSection(text: string, tree: Tree, table: BlockTableNode, section: Section, end: number): void {
  new Parser(text, tree).parseSection(tree.root, table, section, end);
}

/** One grammar for both results: with a tree, the parser fills it, and otherwise it fills the `value` of each table. */
class Parser extends Scanner {
  readonly #tree: Tree | undefined;

  /** The node of the value that was read last, if there is a tree. */
  #node!: ValueNode;
  /** Where the last value or header was stored, and its key or index there. */
  #container: TomlTable | TomlValue[] | undefined;
  #key: string | number = '';

  /** The comment lines since the last value or header. */
  #lead = '';
  /** Whether a blank line follows them. */
  #isAfterBlankLine = false;
  /** The comment on the line of the last value or header. */
  #beside = '';
  /** Whether that line has ended. */
  #isBelow = false;
  #hasComments = false;
  readonly #tableArrays: TomlTable[][] = [];
  /** The tables with comments that a blank line separates from the key below them. */
  readonly #detachingTables = new Set<TomlTable>();

  constructor(text: string, tree?: Tree, integersAsBigInt = false) {
    super(text, integersAsBigInt);
    this.#tree = tree;
  }

  parse(root: BlockTableNode): void {
    if (!this.text.isWellFormed()) {
      throw this.createError('Invalid lone surrogate', this.text.search(/\p{Surrogate}/u));
    }
    this.#parseLines(root, root, root.body as Section, this.text.length);
    for (const array of this.#tableArrays) {
      const comments = getComments(array);
      if (comments) comments.items = [...array];
    }
    for (const table of this.#detachingTables) this.#getComments(table).keys = Object.keys(table);
  }

  parseAppended(root: BlockTableNode, start: number): void {
    this.position = start;
    this.#parseLines(root, root, root.body as Section, this.text.length);
  }

  parseSection(root: BlockTableNode, table: BlockTableNode, section: Section, end: number): void {
    this.position = section.lineEnd;
    this.#parseLines(root, table, section, end);
  }

  // code-gauge-allow functionCognitiveComplexity -- One branch per kind of line.
  // code-gauge-allow functionNcss -- One branch per kind of line.
  #parseLines(root: BlockTableNode, firstTable: BlockTableNode, firstSection: Section, end: number): void {
    let table = firstTable;
    let section = firstSection;
    let isFirst = true;
    let leadStart = this.position;
    while (true) {
      this.skipWhitespace();
      const isEnd = this.position >= end;
      if (!isEnd && this.skipNewline()) {
        this.#isAfterBlankLine = true;
        leadStart = this.position;
        continue;
      }
      const code = this.peek();
      if (!isEnd && code === HASH) {
        this.#isBelow = true;
        this.#endLine();
        continue;
      }

      if (isEnd) this.#isAfterBlankLine = false;
      const lead = this.#takeLead();
      const isHeader = code === OPENING_BRACKET;
      let above = lead;
      if (lead && isFirst) above = this.#splitHead(root, lead, isEnd);
      else if (lead && (isHeader || isEnd)) above = this.#splitEnd(table, lead, isEnd);
      if (isEnd) {
        if (above) this.#getComments(root.value).foot = above;
        return;
      }

      isFirst = false;
      if (isHeader) {
        table = this.#parseHeader(root, leadStart);
        section = table.body as Section;
        this.#tree?.sections.push(section);
        section.lineEnd = this.#endLine();
      } else {
        const statement = this.#parseStatement(table, section, section.path.length);
        const lineEnd = this.#endLine();
        if (statement) Object.assign(statement, { leadStart, lineEnd });
      }
      this.#attachComments(above);
      leadStart = this.position;
    }
  }

  /** Stores the comments of the file, and returns those of the first key or header below them. */
  #splitHead(root: BlockTableNode, lead: string, isEnd: boolean): string {
    const lines = stripBlankLine(lead);
    const blankLine = isEnd ? lines.length : lines.lastIndexOf('\n\n');
    if (blankLine === -1) return lines;
    this.#getComments(root.value).head = lines.slice(0, blankLine + 1);
    return lines.slice(blankLine + 2);
  }

  /** Stores the comments directly below the content of the table, and returns those of the header or the end below them. */
  #splitEnd(table: BlockTableNode, lead: string, isEnd: boolean): string {
    const blankLine = lead.indexOf('\n\n');
    if (lead.startsWith('\n') || (blankLine === -1 && !isEnd)) return stripBlankLine(lead);
    this.#getComments(table.value).end = blankLine === -1 ? lead : lead.slice(0, blankLine + 1);
    return blankLine === -1 ? '' : lead.slice(blankLine + 2);
  }

  /** Stores the comments above and beside the value or header that was read last. */
  #attachComments(above: string): void {
    const beside = this.#beside;
    if (!above && !beside) return;
    this.#beside = '';
    const container = this.#container as TomlTable | TomlValue[];
    this.#getComments(container).entries.set(this.#key, { above, beside });
    if (above.includes('\n\n') && !Array.isArray(container)) this.#detachingTables.add(container);
  }

  #getComments(container: TomlTable | TomlValue[] | undefined): ContainerComments {
    // Without values, there are no comments to store either.
    const owner = container as TomlTable | TomlValue[];
    this.#hasComments = true;
    return getComments(owner) ?? createComments(owner);
  }

  #takeLead(): string {
    const lead = this.#lead;
    const end = this.#isAfterBlankLine ? '\n' : '';
    this.#isAfterBlankLine = false;
    if (lead === '') return '';
    this.#lead = '';
    return lead + end;
  }

  /** Reads to the end of the line, and returns its offset before the line break. */
  #endLine(): number {
    this.skipWhitespace();
    if (this.peek() === HASH) this.#readComment();
    this.#isBelow = false;
    const lineEnd = this.position;
    if (lineEnd < this.text.length && !this.skipNewline()) throw this.createUnexpectedError('a line break');
    return lineEnd;
  }

  #readComment(): void {
    const start = this.position;
    this.skipComment();
    if (this.#tree) {
      this.#tree.comments.push(start);
      return;
    }
    if (this.#isBelow) {
      if (this.#isAfterBlankLine) this.#lead += '\n';
      this.#lead += `${this.slice(start, this.position)}\n`;
      this.#isAfterBlankLine = false;
    } else {
      this.#beside = this.slice(start, this.position);
    }
  }

  #parseHeader(root: BlockTableNode, leadStart: number): BlockTableNode {
    const start = this.position;
    const isArray = this.text.charCodeAt(start + 1) === OPENING_BRACKET;
    this.position += isArray ? 2 : 1;
    const section: Section = { leadStart, lineEnd: start, path: [], start, statements: [] };
    const { path } = section;

    let parent = root;
    let keyStart: number;
    let name: string;
    while (true) {
      this.skipWhitespace();
      keyStart = this.position;
      name = this.parseKey();
      path.push(name);
      this.#assertDepth(path.length, keyStart);
      this.skipWhitespace();
      if (this.peek() !== DOT) break;
      this.position++;
      parent = this.#enterParent(parent, name, keyStart, path);
    }
    const closing = isArray ? ']]' : ']';
    if (!this.text.startsWith(closing, this.position)) throw this.createUnexpectedError(closing);
    this.position += closing.length;

    const table = isArray
      ? this.#addElement(parent, name, keyStart, section)
      : this.#defineTable(parent, name, keyStart, section);
    this.#assertDepth(path.length, start);
    return table;
  }

  /** Finds or creates the table that a key of a header before the last one leads to, and adds the way there to the path. */
  #enterParent(parent: BlockTableNode, name: string, start: number, path: Section['path']): BlockTableNode {
    let child = parent.entries.get(name);
    if (!child) {
      this.#assertUndefined(parent, name, start);
      child = this.#addTable(parent, name, 'implicit');
    } else if (child.kind === 'tableArray') {
      path.push((child.value ?? child.items).length - 1);
      child = child.items.at(-1)?.node as BlockTableNode;
    }
    if (child.kind !== 'table' || child.origin === 'inline') throw this.#createDuplicateError(name, start);
    return child;
  }

  /** Handles `[table]`. */
  #defineTable(parent: BlockTableNode, name: string, start: number, section: Section): BlockTableNode {
    this.#container = parent.value;
    this.#key = name;
    const existing = parent.entries.get(name);
    if (!existing) {
      this.#assertUndefined(parent, name, start);
      return this.#addTable(parent, name, 'header', section);
    }
    if (existing.kind !== 'table' || existing.origin !== 'implicit') throw this.#createDuplicateError(name, start);
    existing.origin = 'header';
    existing.body = section;
    return existing;
  }

  /** Handles `[[array of tables]]`. */
  #addElement(parent: BlockTableNode, name: string, start: number, section: Section): BlockTableNode {
    let array = parent.entries.get(name);
    if (!array) {
      this.#assertUndefined(parent, name, start);
      array = { items: [], kind: 'tableArray', value: this.#tree ? undefined : [] };
      if (array.value) {
        setProperty(parent.value as TomlTable, name, array.value);
        this.#tableArrays.push(array.value);
      }
      addEntry(parent, name, array);
    }
    if (array.kind !== 'tableArray') throw this.#createDuplicateError(name, start);
    const table = this.#createTable('header', section);
    if (array.value) {
      array.value.push(table.value as TomlTable);
      // Headers lead to the last element only.
      array.items.length = 0;
    }
    array.items.push({ node: table });
    const index = (array.value ?? array.items).length - 1;
    this.#container = array.value;
    this.#key = index;
    section.path.push(index);
    return table;
  }

  #addTable(parent: TableNode, name: string, origin: BlockTableNode['origin'], body?: Body): BlockTableNode {
    const table = this.#createTable(origin, body);
    if (table.value) setProperty(parent.value as TomlTable, name, table.value);
    addEntry(parent, name, table);
    return table;
  }

  #createTable(origin: BlockTableNode['origin'], body?: Body): BlockTableNode {
    return createTable(origin, this.#tree ? undefined : {}, body);
  }

  /** Reads `key = value` into the table and the body that holds the table's pairs. */
  // code-gauge-allow functionNcss -- Walking the keys and storing the value share the parent table.
  #parseStatement(table: TableNode, body: Body, bodyDepth: number): Statement | undefined {
    const start = this.position;
    const keys: string[] | undefined = this.#tree && [];
    let depth = bodyDepth;
    let parent = table;
    let keyStart: number;
    let name: string;
    while (true) {
      this.skipWhitespace();
      keyStart = this.position;
      name = this.parseKey();
      keys?.push(name);
      this.#assertDepth(++depth, keyStart);
      this.skipWhitespace();
      if (this.peek() !== DOT) break;
      this.position++;
      parent = this.#enterDottedTable(parent, name, keyStart, body);
    }
    if (this.peek() !== EQUALS) throw this.createUnexpectedError('=');
    this.#assertUndefined(parent, name, keyStart);
    this.position++;
    this.skipWhitespace();
    const value = this.#parseValue(depth);
    this.#container = parent.value;
    this.#key = name;
    if (!keys) {
      setProperty(parent.value as TomlTable, name, value);
      return undefined;
    }

    parent.entries.set(name, this.#node);
    const end = this.position;
    const statement: Statement = { end, keys, leadStart: start, lineEnd: end, node: this.#node, start };
    body.statements.push(statement);
    return statement;
  }

  #enterDottedTable(parent: TableNode, name: string, start: number, body: Body): BlockTableNode {
    const child = parent.entries.get(name);
    if (!child) {
      this.#assertUndefined(parent, name, start);
      return this.#addTable(parent, name, 'dotted', body);
    }
    if (child.kind !== 'table' || child.origin !== 'dotted' || child.body !== body) {
      throw this.#createDuplicateError(name, start);
    }
    return child;
  }

  /** Returns the value, and keeps its node in `#node` if there is a tree. */
  #parseValue(depth: number): TomlValue {
    const start = this.position;
    const code = this.peek();
    if (code === OPENING_BRACKET) return this.#parseArray(depth);
    if (code === OPENING_BRACE) return this.#parseInlineTable(depth);
    const value = this.parseScalar();
    if (this.#tree) this.#node = { end: this.position, kind: 'scalar', start, value };
    return value;
  }

  #parseArray(depth: number): TomlValue[] {
    const start = this.position;
    this.#assertDepth(depth + 1, start);
    const values: TomlValue[] = [];
    const items: ListItem[] = [];
    this.#openList(values, start, ']');
    while (this.peek() !== CLOSING_BRACKET) {
      const above = this.#takeLead();
      const itemStart = this.position;
      values.push(this.#parseValue(depth + 1));
      const itemEnd = this.position;
      const comma = this.#endItem(']', start);
      if (this.#tree) items.push({ comma, end: itemEnd, node: this.#node, start: itemStart });
      this.#container = values;
      this.#key = values.length - 1;
      this.#attachComments(above);
    }
    this.#closeList(values);
    if (this.#tree) this.#node = { end: this.position, items, kind: 'array', start };
    // Engines reserve space for many more elements while an array grows.
    const result = [...values];
    if (this.#hasComments) moveArrayComments(values, result);
    return result;
  }

  #parseInlineTable(depth: number): TomlTable {
    const start = this.position;
    const value: TomlTable = {};
    const table: InlineTableNode = {
      end: start,
      entries: this.#tree ? new Map() : NO_ENTRIES,
      kind: 'table',
      origin: 'inline',
      start,
      statements: [],
      value: this.#tree ? undefined : value,
    };
    this.#openList(value, start, '}');
    while (this.peek() !== CLOSING_BRACE) {
      const above = this.#takeLead();
      const statement = this.#parseStatement(table, table, depth);
      const comma = this.#endItem('}', start);
      if (statement) statement.comma = comma;
      this.#attachComments(above);
    }
    this.#closeList(value);
    table.end = this.position;
    this.#node = table;
    return value;
  }

  /** Skips the opening bracket and the comments below it. */
  #openList(container: TomlTable | TomlValue[], start: number, closing: string): void {
    this.position++;
    this.#isBelow = false;
    this.#skipTrivia();
    if (this.position >= this.text.length) throw this.createError(`Missing the closing ${closing}`, start);
    if (this.#beside) this.#getComments(container).opening = this.#beside;
    this.#beside = '';
  }

  /** Skips what is between an item and the next one or the closing bracket, and returns the offset of the comma. */
  #endItem(closing: string, start: number): number | undefined {
    this.#isBelow = false;
    this.#skipTrivia();
    let comma: number | undefined;
    if (this.peek() === COMMA) {
      comma = this.position++;
      this.#skipTrivia();
    } else if (this.position < this.text.length && this.text[this.position] !== closing) {
      throw this.createUnexpectedError(`, or ${closing}`);
    }
    if (this.position >= this.text.length) throw this.createError(`Missing the closing ${closing}`, start);
    return comma;
  }

  /** Skips the closing bracket. */
  #closeList(container: TomlTable | TomlValue[]): void {
    this.position++;
    this.#isAfterBlankLine = false;
    const lead = this.#takeLead();
    if (lead) this.#getComments(container).end = lead;
    this.#isBelow = false;
  }

  /** Skips whitespace, line breaks, and comments. */
  #skipTrivia(): void {
    while (true) {
      this.skipWhitespace();
      if (this.peek() === HASH) {
        this.#readComment();
        this.#isBelow = false;
      }
      if (!this.skipNewline()) return;
      if (this.#isBelow) this.#isAfterBlankLine = true;
      this.#isBelow = true;
    }
  }

  #assertUndefined({ entries, value }: TableNode, name: string, start: number): void {
    if (value ? Object.hasOwn(value, name) : entries.has(name)) throw this.#createDuplicateError(name, start);
  }

  #assertDepth(depth: number, offset: number): void {
    if (depth > MAX_DEPTH) throw this.createError(`Nested more than ${MAX_DEPTH} levels deep`, offset);
  }

  #createDuplicateError(name: string, start: number): TomlParseError {
    return this.createError(`The key ${JSON.stringify(name)} is already defined`, start);
  }
}

function createTable(origin: BlockTableNode['origin'], value: TomlTable | undefined, body?: Body): BlockTableNode {
  return { body, entries: value ? NO_ENTRIES : new Map(), kind: 'table', origin, value };
}

/** Without a tree, only the few tables that headers and dotted keys can extend are entries. */
function addEntry(table: TableNode, name: string, node: Node): void {
  if (table.entries === NO_ENTRIES) table.entries = new Map();
  table.entries.set(name, node);
}
