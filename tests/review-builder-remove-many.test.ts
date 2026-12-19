/**
 * 🗑 Review Builder (Dec 2026, "اقدر الغي اكثر من درس"): the teacher ticks several section rows and removes them all
 * in one save — the other rows keep their questions and their own "Take". Demo school in memory only.
 */
import { before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SqliteRepo } from "../scripts/db/sqlite-repo";
import { demoDatabase, ROOT } from "./helpers/db";
import { publishGrade4Bank } from "./helpers/practice";
import { resolveActor } from "../src/server/auth/actor";
import type { Actor } from "../src/server/auth/rbac";
import { parseCurriculumMap } from "../src/server/curriculum-map/source";
import { seedCurriculumMap } from "../src/server/curriculum-map/seed";
import { clearMapCache } from "../src/server/curriculum-map/questions";
import { changeCustomReview, customReviewView } from "../src/server/curriculum-map/review-control";
import { UI_STRINGS } from "../src/i18n/en";
import { ar } from "../src/i18n/ar";

const s = (v: unknown) => String(v ?? "");

describe("🗑 Review Builder: remove several sections at once", () => {
  let repo: SqliteRepo; let A: Actor; let skills: string[] = [];

  before(async () => {
    ({ repo } = await demoDatabase({ classesPerGrade: 1, studentsPerClass: 2 }));
    await publishGrade4Bank(repo);
    A = await resolveActor(repo, (await repo.findUnique("User", { username: "demo.teacher.4a" }))!);
    const admin = await resolveActor(repo, (await repo.findUnique("User", { username: "demo.admin" }))!);
    await seedCurriculumMap(repo, parseCurriculumMap(readFileSync(join(ROOT, "data/curriculum-map/source.txt"), "utf8")), { schoolId: admin.schoolId! });
    clearMapCache();
    const qs = await repo.findMany("Question", { status: "PUBLISHED", deletedAt: null, privateToId: null });
    const bySkill = new Map<string, number>();
    for (const q of qs) if (s(q.externalRef).startsWith("G4-")) bySkill.set(s(q.skillId), (bySkill.get(s(q.skillId)) ?? 0) + 1);
    skills = [...bySkill.entries()].filter(([, n]) => n >= 3).map(([id]) => id).slice(0, 4);
    assert.ok(skills.length >= 3, "the demo bank has a few skills with questions");
  });

  test("ticked rows go, the others stay with their own Take", async () => {
    let v = await customReviewView(repo, A, 4);
    for (const id of skills) {
      try { v = await changeCustomReview(repo, A, 4, { op: "addSkillCount", skillId: id, count: 3 }); } catch { /* skill not on this grade's plan */ }
    }
    assert.ok(v.sections.length >= 3, `needs 3+ rows, got ${v.sections.length}`);
    v = await changeCustomReview(repo, A, 4, { op: "count", count: Math.min(v.chosen, v.sections.length * 2) });
    const before = v;
    const gone = before.sections.slice(0, 2).map((x) => x.label);
    const kept = before.sections.slice(2);
    const goneTaken = before.sections.slice(0, 2).reduce((n, x) => n + x.take, 0);
    const goneAll = before.sections.slice(0, 2).reduce((n, x) => n + x.available, 0);

    const after = await changeCustomReview(repo, A, 4, { op: "removeSections", labels: gone });
    assert.deepEqual(after.sections.map((x) => x.label), kept.map((x) => x.label), "only the ticked rows are removed");
    assert.deepEqual(after.sections.map((x) => x.take), kept.map((x) => x.take), "every other row keeps its own Take");
    assert.equal(after.chosen, before.chosen - goneAll);
    assert.equal(after.count, before.count - goneTaken, "the total drops by what those rows asked — nothing pulled in from other rows");
    assert.ok(after.hidden.length >= goneAll, "removed questions can be put back");
  });

  test("ids sent by the screen are removed even if a label does not match", async () => {
    const v = await customReviewView(repo, A, 4);
    const row = v.sections[0];
    const ids = v.questions.filter((q) => v.sections.length && q.id).map((q) => q.id);
    const rowIds = (await customReviewView(repo, A, 4)).questions.map((q) => q.id).filter((_, i) => i < row.available);
    const after = await changeCustomReview(repo, A, 4, { op: "removeSections", labels: ["no such label"], questionIds: rowIds });
    assert.equal(after.chosen, ids.length - rowIds.length);
  });

  test("cannot remove every row (use Save & start new); nothing ticked is refused", async () => {
    const v = await customReviewView(repo, A, 4);
    await assert.rejects(changeCustomReview(repo, A, 4, { op: "removeSections", labels: v.sections.map((x) => x.label) }), /Keep at least one section/);
    await assert.rejects(changeCustomReview(repo, A, 4, { op: "removeSections", labels: [] }), /Tick the sections/);
  });

  test("the screen asks on the page (no browser pop-up) and every new word has Arabic", () => {
    const ui = readFileSync(join(ROOT, "src/components/curriculum-map/review-builder.tsx"), "utf8");
    assert.ok(ui.includes('op: "removeSections"'));
    assert.ok(!/window\.confirm\(t\('Remove "\{section\}"/.test(ui), "the row Remove no longer uses window.confirm");
    for (const k of ["Remove selected ({n})", "Remove {n} sections ({q} questions) from this Review?", "Yes, remove", "Removed ✓ ({n} sections)", "Remove?", "Removing…", "Select {section}"]) {
      assert.ok((UI_STRINGS as readonly string[]).includes(k), `en: ${k}`);
      assert.ok((ar as Record<string, string>)[k], `ar: ${k}`);
    }
  });
});
