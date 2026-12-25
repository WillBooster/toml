/** The four kinds of TOML date-times. */
export type TomlDateTimeKind = 'offset-date-time' | 'local-date-time' | 'local-date' | 'local-time';

const DATE_TIME =
  /^(?:(\d{4})-(\d{2})-(\d{2}))?([Tt ])?(?:(\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?([Zz]|[+-](\d{2}):(\d{2}))?)?$/;

/**
 * A TOML date, time, or date-time, which keeps its kind, offset, and every digit of its fractional seconds. It is
 * immutable. For a date with an offset, `new Date(value.text)` returns the instant.
 */
export class TomlDateTime {
  readonly kind: TomlDateTimeKind;
  /** Normalized to a `T` separator, an upper-case `Z`, and seconds, such as `1979-05-27T07:32:00Z` or `07:32:00`. */
  readonly text: string;

  /** @throws {RangeError} if `text` is not a valid TOML date, time, or date-time. */
  // code-gauge-allow functionCognitiveComplexity -- The conditions mirror the optional parts of the date-time syntax.
  constructor(text: string) {
    const match = DATE_TIME.exec(text);
    const [, year, month, day, separator, hour, minute, second = '00', fraction = '', zone, zoneHour, zoneMinute] =
      match ?? [];
    const hasValidParts =
      (year ?? hour) !== undefined &&
      (separator !== undefined) === (year !== undefined && hour !== undefined) &&
      (zone === undefined || year !== undefined);
    const hasValidNumbers =
      (year === undefined || isDate(Number(year), Number(month), Number(day))) &&
      isTime(hour, minute, second) &&
      isTime(zoneHour, zoneMinute);
    if (!hasValidParts || !hasValidNumbers) throw new RangeError(`Invalid date-time ${JSON.stringify(text)}`);

    const date = year === undefined ? '' : `${year}-${month}-${day}`;
    const time = hour === undefined ? '' : `${hour}:${minute}:${second}${fraction}${zone?.toUpperCase() ?? ''}`;
    this.text = date && time ? `${date}T${time}` : date + time;
    if (!time) this.kind = 'local-date';
    else if (!date) this.kind = 'local-time';
    else this.kind = zone === undefined ? 'local-date-time' : 'offset-date-time';
    Object.freeze(this);
  }

  toString(): string {
    return this.text;
  }

  toJSON(): string {
    return this.text;
  }
}

function isTime(hour = '00', minute = '00', second = '00'): boolean {
  return Number(hour) < 24 && Number(minute) < 60 && Number(second) < 60;
}

function isDate(year: number, month: number, day: number): boolean {
  const isLeapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const dayCount = [31, isLeapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0;
  return day >= 1 && day <= dayCount;
}
