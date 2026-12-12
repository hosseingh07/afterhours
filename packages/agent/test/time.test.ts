import assert from "node:assert/strict";
import test from "node:test";
import { etToUtc, isTradingDay, marketClock, sessionLabel } from "../src/time.ts";

const at = (iso: string) => marketClock(new Date(iso));

test("regular session on a normal trading day (winter time)", () => {
  // 17:00 UTC is 12:00 ET on 2026-12-15 (a Tuesday).
  const clock = at("2026-12-15T17:00:00Z");
  assert.equal(clock.regularOpen, true);
  assert.equal(clock.session, "regular");
  assert.equal(clock.nowEt, "Tue 12:00 ET");
  assert.equal(clock.minutesToClose, 240);
});

test("regular session in summer time (DST is handled)", () => {
  // 13:30 UTC is 09:30 EDT on 2026-07-06 (a Monday).
  const clock = at("2026-07-06T13:30:00Z");
  assert.equal(clock.session, "regular");
  assert.equal(clock.nowEt, "Mon 09:30 ET");
  assert.equal(etToUtc(2026, 6, 6, 9, 30).toISOString(), "2026-07-06T13:30:00.000Z");
  assert.equal(etToUtc(2026, 11, 14, 9, 30).toISOString(), "2026-12-14T14:30:00.000Z");
});

test("extended hours around the regular session", () => {
  assert.equal(at("2026-12-15T12:00:00Z").session, "pre-market"); // 07:00 ET
  assert.equal(at("2026-12-15T14:29:00Z").session, "pre-market"); // 09:29 ET
  assert.equal(at("2026-12-15T21:00:00Z").session, "after-hours"); // 16:00 ET
  assert.equal(at("2026-12-16T00:59:00Z").session, "after-hours"); // 19:59 ET
  assert.equal(at("2026-12-16T01:00:00Z").session, "closed"); // 20:00 ET
  assert.equal(at("2026-12-16T08:59:00Z").session, "closed"); // 03:59 ET
  assert.equal(at("2026-12-16T09:00:00Z").session, "pre-market"); // 04:00 ET
});

test("a Friday night is closed and the next open is Monday 09:30 ET", () => {
  const clock = at("2026-12-12T03:00:00Z"); // Fri 22:00 ET
  assert.equal(clock.regularOpen, false);
  assert.equal(clock.session, "closed");
  assert.equal(clock.nowEt, "Fri 22:00 ET");
  assert.equal(clock.isTradingDay, true); // Friday is a trading day; the session is simply over
  assert.equal(clock.nextOpen?.toISOString(), "2026-12-14T14:30:00.000Z");
  assert.equal(clock.minutesToNextOpen, 3570); // 59.5 hours
  assert.match(sessionLabel(clock), /^US market closed$/);
});

test("a Saturday night is closed, flagged as weekend, and opens Monday 09:30 ET", () => {
  const clock = at("2026-12-12T14:00:00Z"); // Sat 09:00 ET
  assert.equal(clock.regularOpen, false);
  assert.equal(clock.session, "closed");
  assert.equal(clock.isTradingDay, false);
  assert.equal(clock.nextOpen?.toISOString(), "2026-12-14T14:30:00.000Z");
  assert.equal(clock.minutesToNextOpen, 2910); // 48.5 hours
  assert.match(sessionLabel(clock), /weekend/);
});

test("the next open lands on the right UTC instant across DST changes", () => {
  // 2026: clocks go forward on March 8 and back on November 1.
  assert.equal(at("2026-03-08T13:00:00Z").nextOpen?.toISOString(), "2026-03-09T13:30:00.000Z"); // Sun 09:00 EST → Mon 09:30 EDT
  assert.equal(at("2026-11-01T13:00:00Z").nextOpen?.toISOString(), "2026-11-02T14:30:00.000Z"); // Sun 08:00 EST → Mon 09:30 EST
  assert.equal(at("2026-07-03T15:00:00Z").nextOpen?.toISOString(), "2026-07-06T13:30:00.000Z"); // Friday July 3 is the observed holiday
});

test("overnight during the week points at the next morning", () => {
  const clock = at("2026-12-16T03:00:00Z"); // Tue 22:00 ET
  assert.equal(clock.session, "closed");
  assert.equal(clock.nextOpen?.toISOString(), "2026-12-16T14:30:00.000Z");
  assert.equal(clock.minutesToNextOpen, 690);
});

test("exchange holidays are not trading days", () => {
  assert.equal(isTradingDay(2026, 11, 25), false); // Christmas (Friday)
  assert.equal(isTradingDay(2027, 0, 1), false); // New Year's Day (Friday)
  assert.equal(isTradingDay(2027, 0, 18), false); // MLK (third Monday of January)
  assert.equal(isTradingDay(2027, 1, 15), false); // Washington's Birthday (third Monday of February)
  assert.equal(isTradingDay(2027, 2, 26), false); // Good Friday (Easter 2027 is March 28)
  assert.equal(isTradingDay(2027, 2, 28), false); // Easter itself is a Sunday anyway
  assert.equal(isTradingDay(2026, 10, 26), false); // Thanksgiving (fourth Thursday)
  assert.equal(isTradingDay(2026, 10, 27), true); // Friday after Thanksgiving is a (short) trading day
  assert.equal(isTradingDay(2026, 11, 27), false); // Saturday
  assert.equal(isTradingDay(2027, 11, 24), false); // Christmas observed on Friday Dec 24, 2027
  assert.equal(isTradingDay(2026, 11, 23), true);
  const clock = at("2026-12-25T17:00:00Z");
  assert.equal(clock.regularOpen, false);
  assert.equal(clock.nextOpen?.toISOString(), "2026-12-28T14:30:00.000Z"); // Monday after Christmas
});
