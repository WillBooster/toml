/** Thrown when the input is not valid TOML, or nests tables and arrays more than 200 levels deep. */
export class TomlParseError extends Error {
  override readonly name = 'TomlParseError';
  /** 0-based position in the input, in UTF-16 code units. */
  readonly offset: number;
  /** 1-based line in the input. */
  readonly line: number;
  /** 1-based position in the line, in UTF-16 code units. A byte order mark does not count. */
  readonly column: number;

  constructor(message: string, offset: number, line: number, column: number) {
    super(`${message} (line ${line}, column ${column})`);
    this.offset = offset;
    this.line = line;
    this.column = column;
  }
}
