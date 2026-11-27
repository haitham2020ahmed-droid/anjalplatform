/**
 * 🩹 Round 18 (owner, 27 Nov 2026: Render logs full of "Unique constraint failed AbilitySnapshot_studentId_scope_takenOn_key").
 * The weekly PROFILE snapshot key must be a whole day (00:00 UTC) because takenOn is a MySQL DATE column.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { snapshotWeekDay } from "../src/server/insights/student-profile";
import { weekStart } from "../src/server/student/weekly";

describe("🩹 round 18: AbilitySnapshot week key", () => {
  test("is midnight UTC on the same calendar day MySQL stored before (no time part)", () => {
    for (const iso of ["2026-11-27T13:08:28Z", "2026-11-22T00:30:00Z", "2026-11-21T22:00:00Z", "2026-11-28T20:59:00Z"]) {
      const ws = weekStart(new Date(iso)), k = snapshotWeekDay(ws);
      assert.equal(k.getUTCHours() + k.getUTCMinutes() + k.getUTCSeconds() + k.getUTCMilliseconds(), 0, iso);
      assert.equal(k.toISOString().slice(0, 10), ws.toISOString().slice(0, 10), iso);
    }
    assert.equal(snapshotWeekDay(weekStart(new Date("2026-11-27T13:08:28Z"))).toISOString(), "2026-11-21T00:00:00.000Z");
  });
  test("the same week always gives the same key", () => {
    const a = snapshotWeekDay(weekStart(new Date("2026-11-22T06:00:00Z"))), b = snapshotWeekDay(weekStart(new Date("2026-11-28T20:00:00Z")));
    assert.equal(a.getTime(), b.getTime());
  });
  test("profileIntelligence upserts with the day key, not weekStart()", () => {
    const src = readFileSync("src/server/insights/student-profile.ts", "utf8");
    assert.match(src, /const week = snapshotWeekDay\(ws\);/);
  });
});
