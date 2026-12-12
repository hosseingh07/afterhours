/**
 * US equity market clock in America/New_York, with NYSE holidays.
 * Pure functions, no data source needed.
 */

export type UsSession = "pre-market" | "regular" | "after-hours" | "closed";

export interface MarketClock {
  now: Date;
  /** Wall-clock time in New York, e.g. "Fri 21:14". */
  nowEt: string;
  session: UsSession;
  /** True during the regular 09:30–16:00 ET session on a trading day. */
  regularOpen: boolean;
  isTradingDay: boolean;
  nextOpen: Date | null;
  nextClose: Date | null;
  minutesToNextOpen: number | null;
  minutesToClose: number | null;
}

const ET = "America/New_York";

interface EtParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number; // 0 = Sunday
}

const formatter = new Intl.DateTimeFormat("en-US", {
  timeZone: ET,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  weekday: "short",
  hourCycle: "h23",
});

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function etParts(date: Date): EtParts {
  const parts: Record<string, string> = {};
  for (const part of formatter.formatToParts(date)) parts[part.type] = part.value;
  return {
    year: Number(parts.year),
    month: Number(parts.month) - 1,
    day: Number(parts.day),
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    weekday: DAY_NAMES.indexOf(parts.weekday ?? "Sun"),
  };
}

/** Converts a New York wall-clock time to a UTC instant (handles DST by probing). */
export function etToUtc(year: number, month: number, day: number, hour: number, minute: number): Date {
  const target = Date.UTC(year, month, day, hour, minute);
  let guess = target + 5 * 3_600_000; // never later than the real instant: New York is UTC-5 or UTC-4
  for (let i = 0; i < 3; i++) {
    const p = etParts(new Date(guess));
    const shown = Date.UTC(p.year, p.month, p.day, p.hour, p.minute);
    const drift = shown - target;
    if (drift === 0) break;
    guess -= drift;
  }
  return new Date(guess);
}

/** Gregorian Easter (Meeus/Jones/Butcher), used only to place Good Friday. */
function easterDate(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month - 1, day));
}

function nthWeekday(year: number, month: number, weekday: number, n: number): number {
  const first = new Date(Date.UTC(year, month, 1)).getUTCDay();
  return 1 + ((weekday - first + 7) % 7) + 7 * (n - 1);
}

function lastWeekday(year: number, month: number, weekday: number): number {
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDay();
  return new Date(Date.UTC(year, month + 1, 0)).getUTCDate() - ((lastDay - weekday + 7) % 7);
}

function observed(year: number, month: number, day: number): number[] {
  const weekday = new Date(Date.UTC(year, month, day)).getUTCDay();
  if (weekday === 6) return [month, day - 1];
  if (weekday === 0) return [month, day + 1];
  return [month, day];
}

function holidaysFor(year: number): Set<string> {
  const dates: number[][] = [];
  dates.push(observed(year, 0, 1)); // New Year's Day
  dates.push([0, nthWeekday(year, 0, 1, 3)]); // MLK
  dates.push([1, nthWeekday(year, 1, 1, 3)]); // Washington's Birthday
  const easter = easterDate(year);
  dates.push([easter.getUTCMonth(), easter.getUTCDate() - 2]); // Good Friday
  dates.push([4, lastWeekday(year, 4, 1)]); // Memorial Day
  dates.push(observed(year, 5, 19)); // Juneteenth
  dates.push(observed(year, 6, 4)); // Independence Day
  dates.push([8, nthWeekday(year, 8, 1, 1)]); // Labor Day
  dates.push([10, nthWeekday(year, 10, 4, 4)]); // Thanksgiving
  dates.push(observed(year, 11, 25)); // Christmas
  return new Set(dates.map(([m, d]) => `${year}-${m}-${d}`));
}

/** Days the exchange closes at 13:00 ET instead of 16:00. */
function earlyClose(year: number, month: number, day: number): boolean {
  const thanksgiving = nthWeekday(year, 10, 4, 4);
  if (month === 10 && day === thanksgiving + 1) return true;
  if (month === 11 && day === 24) {
    const weekday = new Date(Date.UTC(year, 11, 25)).getUTCDay();
    return weekday >= 1 && weekday <= 5;
  }
  if (month === 6 && day === 3) {
    const weekday = new Date(Date.UTC(year, 6, 4)).getUTCDay();
    return weekday >= 1 && weekday <= 5;
  }
  return false;
}

export function isTradingDay(year: number, month: number, day: number): boolean {
  const weekday = new Date(Date.UTC(year, month, day)).getUTCDay();
  return weekday >= 1 && weekday <= 5 && !holidaysFor(year).has(`${year}-${month}-${day}`);
}

export function marketClock(now: Date = new Date()): MarketClock {
  const p = etParts(now);
  const minutes = p.hour * 60 + p.minute;
  const tradingDay = isTradingDay(p.year, p.month, p.day);
  const dayName = DAY_NAMES[p.weekday];

  let session: UsSession = "closed";
  if (tradingDay) {
    if (minutes >= 570 && minutes < 960) session = "regular";
    else if (minutes >= 240 && minutes < 570) session = "pre-market";
    else if (minutes >= 960 && minutes < 1200) session = "after-hours";
  }

  let nextOpen: Date | null = null;
  let nextClose: Date | null = null;
  for (let offset = -1; offset <= 10 && !(nextOpen && nextClose); offset++) {
    const probe = new Date(Date.UTC(p.year, p.month, p.day + offset));
    const year = probe.getUTCFullYear();
    const month = probe.getUTCMonth();
    const day = probe.getUTCDate();
    if (!isTradingDay(year, month, day)) continue;
    const open = etToUtc(year, month, day, 9, 30);
    const close = etToUtc(year, month, day, earlyClose(year, month, day) ? 13 : 16, 0);
    if (!nextOpen && open.getTime() > now.getTime()) nextOpen = open;
    if (!nextClose && close.getTime() > now.getTime()) nextClose = close;
  }

  const minutesTo = (target: Date | null) => (target ? Math.round((target.getTime() - now.getTime()) / 60_000) : null);
  return {
    now,
    nowEt: `${dayName} ${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")} ET`,
    session,
    regularOpen: session === "regular",
    isTradingDay: tradingDay,
    nextOpen,
    nextClose,
    minutesToNextOpen: minutesTo(nextOpen),
    minutesToClose: minutesTo(nextClose),
  };
}

/** Human label such as "US markets closed — after hours". */
export function sessionLabel(clock: MarketClock): string {
  switch (clock.session) {
    case "regular":
      return "US market open";
    case "pre-market":
      return "US pre-market";
    case "after-hours":
      return "US after-hours";
    default:
      return clock.isTradingDay ? "US market closed" : "US market closed (weekend/holiday)";
  }
}
