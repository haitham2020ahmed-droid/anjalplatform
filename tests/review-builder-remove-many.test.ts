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
import { askedInLessonOrder, changeCustomReview, customReviewView, linkSentReview, myReviews, unlinkSentReview } from "../src/server/curriculum-map/review-control";
import { assignQuestions, convertReviewToFixed, sentReviewAssignmentsForClass, setSentReviewGoal, updateSentReview } from "../src/server/teacher/assign";
import { startQuiz, submitQuizAnswer } from "../src/server/practice/session";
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

  test("🔗 a sent Review follows every later change automatically", async () => {
    let v = await customReviewView(repo, A, 4);
    const tA = (await repo.findUnique("Teacher", { userId: A.userId }))!;
    const classId = s((await repo.findMany("ClassTeacher", { teacherId: tA.id }))[0].classId);
    const asked = v.questions.slice(0, v.count).map((q) => q.id);
    const sent = await assignQuestions(repo, A, { classId, questionIds: asked, title: "Final Revision", exactTitle: true, source: "CURRICULUM", test: true, testCap: 10000 });
    const qCount = async () => repo.count("AssessmentQuestion", { assessmentId: s((await repo.findUnique("Assignment", { id: sent.assignmentId }))!.assessmentId) });
    assert.equal(await qCount(), asked.length);

    // not linked yet: a change does not reach it (this is what the teacher saw: still the old number)
    v = await changeCustomReview(repo, A, 4, { op: "count", count: 2 });
    assert.equal(await qCount(), asked.length);
    assert.deepEqual(v.linkedSends, []);

    // linked once (⭐ Assign or "Update" does this) → every later save reaches the students
    await linkSentReview(repo, A, 4, sent.assignmentId);
    v = await changeCustomReview(repo, A, 4, { op: "count", count: 3 });
    assert.equal(await qCount(), 3);
    assert.equal(v.linkedSends.length, 1);
    assert.equal(v.linkedSends[0].questions, 3);
    v = await changeCustomReview(repo, A, 4, { op: "removeSections", labels: [v.sections[0].label] });
    assert.equal(await qCount(), v.count, "removing a section updates the sent Review too");
    assert.ok(!(await myReviews(repo, A)).some((r) => r.code.startsWith("LINK.")), "the link is not shown as a Review");

    // stop updating → later changes no longer reach it
    await unlinkSentReview(repo, A, 4, sent.assignmentId);
    const before = await qCount();
    v = await changeCustomReview(repo, A, 4, { op: "count", count: 1 });
    assert.equal(await qCount(), before);
    assert.deepEqual(v.linkedSends, []);
  });

  test("📚 students get the questions in the same lesson order as the Review page", async () => {
    const tA = (await repo.findUnique("Teacher", { userId: A.userId }))!;
    const classId = s((await repo.findMany("ClassTeacher", { teacherId: tA.id }))[0].classId);
    // rebuild a Review with 3+ rows, ask 1 per row, then collect more: the total pulls in spares of earlier rows,
    // so the stored list asks row A, B, C, then A again
    let v = await customReviewView(repo, A, 4);
    for (const id of skills) { try { v = await changeCustomReview(repo, A, 4, { op: "addSkillCount", skillId: id, count: 3 }); } catch { /* already in */ } }
    v = await changeCustomReview(repo, A, 4, { op: "sectionCounts", counts: Object.fromEntries(v.sections.map((x) => [x.label, 1])) });
    v = await changeCustomReview(repo, A, 4, { op: "count", count: v.count }).catch(() => v);
    const rowOf = new Map<string, number>();
    v.sections.forEach((sec, i) => { for (const q of v.questions) if (!rowOf.has(q.id) && `${q.section}`.length && (sec.label === q.section || sec.label.startsWith(q.section))) rowOf.set(q.id, i); });
    const order = askedInLessonOrder(v.questions, Math.min(v.questions.length, v.count + 2));
    // grouped: once a row is left, it never comes back
    const seen: number[] = [];
    for (const id of order) { const r = rowOf.get(id); if (r === undefined) continue; if (seen.at(-1) !== r) { assert.ok(!seen.includes(r), "a lesson never comes back later"); seen.push(r); } }
    assert.deepEqual(seen, [...seen].sort((a, b) => a - b), "rows in page order");

    const sent = await assignQuestions(repo, A, { classId, questionIds: order, title: "Order check", exactTitle: true, source: "CURRICULUM", test: true, testCap: 10000 });
    const aid = s((await repo.findUnique("Assignment", { id: sent.assignmentId }))!.assessmentId);
    const stored = (await repo.findMany("AssessmentQuestion", { assessmentId: aid })).sort((x, y) => Number(x.order) - Number(y.order)).map((x) => s(x.questionId));
    assert.deepEqual(stored, order, "the student order is the lesson order");
  });

  test("📚 askedInLessonOrder: a row's questions are kept together, rows in page order, spares left out", () => {
    const r = (id: string, section: string) => ({ id, section, level: "ON" } as unknown as Parameters<typeof askedInLessonOrder>[0][number]);
    const rows = [r("a1", "Set A · Meeting"), r("b1", "Set B · Meeting"), r("c1", "Set C · Meeting"), r("a2", "Set A · Meeting"), r("b2", "Set B · Meeting"), r("a3", "Set A · Meeting")];
    assert.deepEqual(askedInLessonOrder(rows, 5), ["a1", "a2", "b1", "b2", "c1"]);
    assert.deepEqual(askedInLessonOrder(rows, 3), ["a1", "b1", "c1"]);
  });

  test("🎯 a sent Adaptive Review: its goal \"50 correct\" becomes every question (and back to a number)", async () => {
    const v = await customReviewView(repo, A, 4);
    const tA = (await repo.findUnique("Teacher", { userId: A.userId }))!;
    const classId = s((await repo.findMany("ClassTeacher", { teacherId: tA.id }))[0].classId);
    const pool = v.questions.map((q) => q.id);
    const sent = await assignQuestions(repo, A, { classId, questionIds: pool, title: "Adaptive Review", exactTitle: true, source: "CURRICULUM", adaptive: { maxQuestions: pool.length, targetCorrect: 50 } });
    const setOf = async () => repo.findUnique("Assessment", { id: s((await repo.findUnique("Assignment", { id: sent.assignmentId }))!.assessmentId) });
    assert.equal(Number((await setOf())!.targetCorrect), 50);
    assert.equal((await sentReviewAssignmentsForClass(repo, A, classId)).find((x) => x.assignmentId === sent.assignmentId)?.goal, 50);
    const r = await setSentReviewGoal(repo, A, { assignmentId: sent.assignmentId, targetCorrect: null });
    assert.equal(r.goal, null);
    const st = (await setOf())!;
    assert.equal(st.targetCorrect ?? null, null);
    assert.equal(Number(st.maxQuestions), pool.length, "every question of the pool");
    assert.equal((await sentReviewAssignmentsForClass(repo, A, classId)).find((x) => x.assignmentId === sent.assignmentId)?.goal, null);
    await setSentReviewGoal(repo, A, { assignmentId: sent.assignmentId, targetCorrect: 30 });
    assert.equal(Number((await setOf())!.targetCorrect), 30);
    // a Fixed send is refused (its students already answer every question)
    const fixed = await assignQuestions(repo, A, { classId, questionIds: pool.slice(0, 2), title: "Fixed", exactTitle: true, source: "CURRICULUM", test: true, testCap: 10000 });
    await assert.rejects(setSentReviewGoal(repo, A, { assignmentId: fixed.assignmentId, targetCorrect: null }), /Fixed/);
  });

  test("🎯 exact update: the sent Review becomes exactly the list, even questions a student answered leave it (answers kept)", async () => {
    const tA = (await repo.findUnique("Teacher", { userId: A.userId }))!;
    const classId = s((await repo.findMany("ClassTeacher", { teacherId: tA.id }))[0].classId);
    const mcType = (await repo.findMany("QuestionType", { code: "MULTIPLE_CHOICE" }))[0];
    const mc = (await repo.findMany("Question", { status: "PUBLISHED", typeId: mcType.id, deletedAt: null, passageId: null })).filter((q) => s(q.externalRef).startsWith("G4-")).map((q) => s(q.id)).slice(0, 6);
    const sent = await assignQuestions(repo, A, { classId, questionIds: mc.slice(0, 4), title: "Exact", exactTitle: true, source: "CURRICULUM", test: true, testCap: 10000 });
    const enrolled = (await repo.findMany("AssignmentStudent", { assignmentId: sent.assignmentId }))[0];
    const stu = (await repo.findUnique("Student", { id: s(enrolled.studentId) }))!;
    const student = await resolveActor(repo, (await repo.findUnique("User", { id: s(stu.userId) }))!);
    const v = await startQuiz(repo, student, sent.assignmentId);
    const first = s(v.question?.questionId);
    await submitQuizAnswer(repo, student, { assignmentId: sent.assignmentId, questionId: first, response: "A" });
    const setIds = async () => (await repo.findMany("AssessmentQuestion", { assessmentId: s((await repo.findUnique("Assignment", { id: sent.assignmentId }))!.assessmentId) })).sort((a, b) => Number(a.order) - Number(b.order)).map((r) => s(r.questionId));
    const want = mc.filter((id) => id !== first).slice(0, 3);
    // the old rule keeps the answered one
    const safe = await updateSentReview(repo, A, { assignmentId: sent.assignmentId, questionIds: want });
    assert.equal(safe.lockedKept, 1); assert.ok((await setIds()).includes(first));
    // exact: exactly the list, in its order
    const r = await updateSentReview(repo, A, { assignmentId: sent.assignmentId, questionIds: want, exact: true });
    assert.deepEqual(await setIds(), want);
    assert.equal(r.lockedKept, 0); assert.equal(r.answeredRemoved, 1); assert.equal(r.questions, 3);
    assert.ok((await repo.count("QuestionAttempt", { questionId: first })) >= 1, "the student's answer is kept");
  });

  test("📚 a sent Adaptive Review becomes Fixed: every student, every question, first to last in the set's order", async () => {
    const tA = (await repo.findUnique("Teacher", { userId: A.userId }))!;
    const classId = s((await repo.findMany("ClassTeacher", { teacherId: tA.id }))[0].classId);
    const mcType = (await repo.findMany("QuestionType", { code: "MULTIPLE_CHOICE" }))[0];
    const mc = (await repo.findMany("Question", { status: "PUBLISHED", typeId: mcType.id, deletedAt: null, passageId: null })).filter((q) => s(q.externalRef).startsWith("G4-")).map((q) => s(q.id)).slice(10, 14);
    const sent = await assignQuestions(repo, A, { classId, questionIds: mc, title: "To fixed", exactTitle: true, source: "CURRICULUM", adaptive: { maxQuestions: mc.length, targetCorrect: 50 } });
    const r = await convertReviewToFixed(repo, A, { assignmentId: sent.assignmentId });
    assert.equal(r.questions, 4);
    const a = (await repo.findUnique("Assignment", { id: sent.assignmentId }))!;
    const set = (await repo.findUnique("Assessment", { id: s(a.assessmentId) }))!;
    assert.equal(Boolean(set.isAdaptive), false); assert.equal(set.targetCorrect ?? null, null); assert.equal(Boolean(a.shuffle), false);
    const enrolled = (await repo.findMany("AssignmentStudent", { assignmentId: sent.assignmentId }))[0];
    const stu = (await repo.findUnique("Student", { id: s(enrolled.studentId) }))!;
    const student = await resolveActor(repo, (await repo.findUnique("User", { id: s(stu.userId) }))!);
    let v = await startQuiz(repo, student, sent.assignmentId);
    assert.equal(v.question?.questionId, mc[0], "starts at the first question");
    assert.equal(v.total, 4);
    await submitQuizAnswer(repo, student, { assignmentId: sent.assignmentId, questionId: mc[0], response: "A" });
    v = await startQuiz(repo, student, sent.assignmentId);
    assert.equal(v.question?.questionId, mc[1], "then the second, in order");
  });
});
