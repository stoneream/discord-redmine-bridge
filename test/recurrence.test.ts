import assert from "node:assert/strict";
import { test } from "node:test";
import {
  describeRecurrence,
  formatLocalDateTime,
  isValidRecurrence,
  latestOccurrence,
  nextOccurrence,
  type Recurrence,
} from "../src/recurrence.ts";

const tokyo = "Asia/Tokyo";

function at(local: string, timeZone = tokyo) {
  return Temporal.PlainDateTime.from(local).toZonedDateTime(timeZone).toInstant();
}

function local(instant: Temporal.Instant, timeZone = tokyo) {
  return formatLocalDateTime(instant, timeZone);
}

test("finds the latest daily creation time at or before now", () => {
  const daily: Recurrence = { frequency: "DAILY", hourOfDay: 9, timeZone: tokyo };
  assert.equal(local(latestOccurrence(daily, at("2027-01-10T08:59:59"))), "2027-01-09 09:00");
  assert.equal(local(latestOccurrence(daily, at("2027-01-10T09:00:00"))), "2027-01-10 09:00");
  assert.equal(local(nextOccurrence(daily, at("2027-01-10T09:00:00"))), "2027-01-11 09:00");
  assert.equal(local(nextOccurrence(daily, at("2027-01-10T08:59:59"))), "2027-01-10 09:00");
});

test("finds weekly creation times on the chosen day of the week", () => {
  // 2027-01-06 is a Wednesday.
  const monday: Recurrence = { frequency: "WEEKLY", dayOfWeek: 1, hourOfDay: 10, timeZone: tokyo };
  assert.equal(local(latestOccurrence(monday, at("2027-01-06T12:00:00"))), "2027-01-04 10:00");
  assert.equal(local(nextOccurrence(monday, at("2027-01-06T12:00:00"))), "2027-01-11 10:00");
  const sunday: Recurrence = { frequency: "WEEKLY", dayOfWeek: 7, hourOfDay: 0, timeZone: tokyo };
  assert.equal(local(latestOccurrence(sunday, at("2027-01-06T12:00:00"))), "2027-01-03 00:00");
  assert.equal(local(nextOccurrence(sunday, at("2027-01-06T12:00:00"))), "2027-01-10 00:00");
  assert.equal(local(latestOccurrence(monday, at("2027-01-04T10:00:00"))), "2027-01-04 10:00");
});

test("moves a monthly day beyond the end of the month to its last day", () => {
  const day31: Recurrence = { frequency: "MONTHLY", dayOfMonth: 31, hourOfDay: 9, timeZone: tokyo };
  assert.equal(local(nextOccurrence(day31, at("2027-01-31T09:00:00"))), "2027-02-28 09:00");
  assert.equal(local(nextOccurrence(day31, at("2028-01-31T09:00:00"))), "2028-02-29 09:00");
  assert.equal(local(latestOccurrence(day31, at("2027-03-15T00:00:00"))), "2027-02-28 09:00");
  assert.equal(local(nextOccurrence(day31, at("2027-02-28T09:00:00"))), "2027-03-31 09:00");
  const day1: Recurrence = { frequency: "MONTHLY", dayOfMonth: 1, hourOfDay: 0, timeZone: tokyo };
  assert.equal(local(latestOccurrence(day1, at("2027-01-01T00:00:00"))), "2027-01-01 00:00");
  assert.equal(local(latestOccurrence(day1, at("2026-12-31T23:59:59"))), "2026-12-01 00:00");
});

test("interprets creation times in the recurrence's own time zone", () => {
  const tokyoDaily: Recurrence = { frequency: "DAILY", hourOfDay: 9, timeZone: tokyo };
  const utcDaily: Recurrence = { frequency: "DAILY", hourOfDay: 9, timeZone: "UTC" };
  const now = Temporal.Instant.from("2027-01-10T01:00:00Z");
  assert.equal(latestOccurrence(tokyoDaily, now).toString(), "2027-01-10T00:00:00Z");
  assert.equal(latestOccurrence(utcDaily, now).toString(), "2027-01-09T09:00:00Z");
});

test("describes and validates recurrences", () => {
  assert.equal(describeRecurrence({ frequency: "DAILY", hourOfDay: 9, timeZone: tokyo }), "毎日 9:00");
  assert.equal(
    describeRecurrence({ frequency: "WEEKLY", dayOfWeek: 7, hourOfDay: 23, timeZone: tokyo }),
    "毎週日曜 23:00",
  );
  assert.equal(
    describeRecurrence({ frequency: "MONTHLY", dayOfMonth: 31, hourOfDay: 0, timeZone: tokyo }),
    "毎月31日 0:00",
  );
  assert.equal(isValidRecurrence({ frequency: "DAILY", hourOfDay: 24, timeZone: tokyo }), false);
  assert.equal(isValidRecurrence({ frequency: "WEEKLY", dayOfWeek: 0, hourOfDay: 9, timeZone: tokyo }), false);
  assert.equal(isValidRecurrence({ frequency: "MONTHLY", dayOfMonth: 32, hourOfDay: 9, timeZone: tokyo }), false);
  assert.equal(isValidRecurrence({ frequency: "DAILY", hourOfDay: 9, timeZone: "Mars/Olympus" }), false);
  assert.equal(isValidRecurrence({ frequency: "DAILY", hourOfDay: 9, timeZone: tokyo }), true);
});
