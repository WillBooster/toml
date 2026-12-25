/** The four kinds of TOML date-times. */
export type TomlDateTimeKind = 'offset-date-time' | 'local-date-time' | 'local-date' | 'local-time';

const DATE_TIME =
  /^(?:(\d{4})-(\d{2})-(\d{2}))?([Tt ])?(?:(\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?([Zz]|[+-](\d{2}):(\d{2}))?)?$/;

/**
 * A TOML date, time, or date-time, which keeps its kind, offset, and every digit of its fractional seconds. It is
 * immutable. For an `offset-date-time`, `new Date(value.text)` returns the instant, but an invalid date for a leap second.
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
    const date = year === undefined ? '' : `${year}-${month}-${day}`;
    const hasValidNumbers =
      (year === undefined || isDate(Number(year), Number(month), Number(day))) &&
      isTime(zoneHour, zoneMinute) &&
      (isTime(hour, minute, second) || isLeapSecond(date, hour, minute, second, zone));
    if (!hasValidParts || !hasValidNumbers) throw new RangeError(`Invalid date-time ${JSON.stringify(text)}`);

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

/**
 * Tells whether a second of 60 is at the end of a month in UTC, the only place for leap seconds. A list of the actual
 * leap seconds would reject future ones.
 */
function isLeapSecond(date: string, hour = '', minute = '', second = '', zone?: string): boolean {
  if (second !== '60' || zone === undefined || !isTime(hour, minute)) return false;
  const nextMinute = new Date(Date.parse(`${date}T${hour}:${minute}:00${zone.toUpperCase()}`) + 60_000);
  return /-01T00:00:00/.test(nextMinute.toISOString());
}

function isDate(year: number, month: number, day: number): boolean {
  const isLeapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const dayCount = [31, isLeapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0;
  return day >= 1 && day <= dayCount;
}
