import type { TomlTable, TomlValue } from './data.js';
import { isPlainObject, nodeToValue, toData } from './data.js';
import type { Comments } from './editor.js';
import { Editor } from './editor.js';
import { locate } from './locate.js';
import { parseTree } from './parseTree.js';
import type { TomlPath, Tree } from './tree.js';

export interface SetOptions {
  /**
   * Comments to write after the elements of the value, which must be an array, in the same order. The array is then
   * written with one element per line. `undefined` keeps the comment that an element has, and an empty string removes
   * it.
   */
  comments?: Comments;
}

/**
 * A TOML text to read and edit. An edit changes only the text that it needs to, and leaves the document as it was when
 * it throws. Each changed key or table takes time linear in the length of the text.
 */
export class TomlDocument {
  #text: string;
  #tree: Tree;

  /** @throws {TomlParseError} if the text is not valid TOML. */
  constructor(text: string) {
    this.#text = text;
    this.#tree = parseTree(text);
  }

  has(key: string): boolean {
    return this.hasIn([key]);
  }

  get(key: string): TomlValue | undefined {
    return this.getIn([key]);
  }

  set(key: string, value: unknown, options?: SetOptions): void {
    this.setIn([key], value, options);
  }

  /** Returns whether the key existed. */
  delete(key: string): boolean {
    return this.deleteIn([key]);
  }

  /** Returns whether a value exists at the path, which consists of keys of tables and indices of arrays. */
  hasIn(path: TomlPath): boolean {
    return locate(this.#tree, path).depth === path.length;
  }

  /** Returns a copy of the value at the path, or `undefined` if there is none. */
  getIn(path: TomlPath): TomlValue | undefined {
    const { depth, node } = locate(this.#tree, path);
    return depth === path.length ? nodeToValue(node) : undefined;
  }

  /**
   * Sets the value at the path and creates the missing tables on the way. The length of an array as the last index
   * appends to it. Setting a table or an array over an existing one changes only what differs.
   *
   * @throws {TypeError} if TOML cannot represent the value, or the path leads through another kind of value. Also if
   * items are added to, moved in, or deleted from an array or inline table in another layout than those that the README
   * names, or comments are set there. Also if comments are on or between the changed elements of an array, and one of
   * their values stays but repeats before or after the edit. Also if `comments` are for an existing
   * `[[array of tables]]`.
   * @throws {RangeError} if a number or an index is out of range, or the path and the value are nested too deeply.
   */
  setIn(path: TomlPath, value: unknown, options: SetOptions = {}): void {
    for (const key of path) toData(key, 0);
    const data = toData(value, path.length);
    if (path.length === 0 && !isPlainObject(data)) throw new TypeError('The root must be a table.');
    const { comments = [] } = options;
    if (comments.length > 0) {
      if (!Array.isArray(data) || comments.length > data.length) {
        throw new TypeError('Comments need an array with an element for each of them.');
      }
      for (const comment of comments) assertComment(comment);
    }
    const hasNewComments = comments.some((comment) => comment !== undefined);
    if (hasNewComments && this.hasIn(path) && locate(this.#tree, path).node.kind === 'tableArray') {
      throw new TypeError(`Cannot set comments in the [[array of tables]] at ${JSON.stringify(path)}.`);
    }
    this.#edit((editor) => {
      editor.set(path, data, hasNewComments ? comments : undefined);
    });
  }

  /**
   * Deletes the value at the path with the comments directly above it and on its line, and returns whether it existed.
   * Tables that exist only through it, such as `a` in `a.b = 1`, are deleted too.
   *
   * @throws {TypeError} if the path is empty, or leads to an item of an array or inline table in another layout than
   * those that the README names.
   */
  deleteIn(path: TomlPath): boolean {
    if (path.length === 0) throw new TypeError('The root cannot be deleted.');
    return this.#edit((editor) => editor.delete(path));
  }

  toJS(): TomlTable {
    return nodeToValue(this.#tree.root) as TomlTable;
  }

  toString(): string {
    return this.#text;
  }

  #edit<T>(edit: (editor: Editor) => T): T {
    const editor = new Editor(this.#text, this.#tree);
    let result: T;
    try {
      result = edit(editor);
    } catch (error) {
      // The editor changes the tree in place.
      this.#tree = parseTree(this.#text);
      throw error;
    }
    this.#text = editor.text;
    this.#tree = editor.tree;
    return result;
  }
}

/** Parses TOML into a document that keeps comments and formatting when it is edited. */
export function parseDocument(text: string): TomlDocument {
  return new TomlDocument(text);
}

function assertComment(comment: unknown): void {
  if (comment === undefined) return;
  // oxlint-disable-next-line no-control-regex -- TOML forbids these characters.
  if (typeof comment !== 'string' || /[\u0000-\u0008\n-\u001F\u007F]|\p{Surrogate}/u.test(comment)) {
    throw new TypeError('A comment must be a string without line breaks, control characters, and lone surrogates.');
  }
}
