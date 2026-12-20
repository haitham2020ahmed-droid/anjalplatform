/**
 * 📝 Teacher-made Review (Dec 2026): a teacher's own Excel file → questions (published, private to the teacher,
 * WAITING for the admin) filed under EXISTING skills of the grade → a Review with one section per lesson, ready to
 * send. The admin approves them into the shared bank or keeps them private. Demo school in memory only.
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
import { customReviewView, myReviews } from "../src/server/curriculum-map/review-control";
import { analyzeTeacherMade, createTeacherMade, decideTeacherMade, gradeSkills, matchSkill, parseTeacherMadeRows, readTeacherMadeTable, teacherMadeTemplateXlsx, teacherMadeWaiting, TM_HEADERS } from "../src/server/curriculum-map/teacher-made";
import { assignQuestions } from "../src/server/teacher/assign";
import { toCsv } from "../src/imports/csv";
import { pdfTextPages } from "../src/server/curriculum-map/teacher-made-pdf";
import { definitelyNeedsPassage } from "../src/lib/passage-detect";
import type { AiProvider } from "../src/server/ai/question-generator";
import { UI_STRINGS } from "../src/i18n/en";
import { ar } from "../src/i18n/ar";

const s = (v: unknown) => String(v ?? "");

describe("📝 Teacher-made Review", () => {
  let repo: SqliteRepo; let A: Actor; let B: Actor; let admin: Actor; let skillName = ""; let skillId = "";

  before(async () => {
    ({ repo } = await demoDatabase({ classesPerGrade: 1, studentsPerClass: 2 }));
    await publishGrade4Bank(repo);
    const actor = async (u: string) => resolveActor(repo, (await repo.findUnique("User", { username: u }))!);
    A = await actor("demo.teacher.4a"); admin = await actor("demo.admin");
    B = await actor((await repo.findMany("User", { role: "TEACHER" })).map((u) => s(u.username)).find((u) => u !== "demo.teacher.4a")!);
    await seedCurriculumMap(repo, parseCurriculumMap(readFileSync(join(ROOT, "data/curriculum-map/source.txt"), "utf8")), { schoolId: admin.schoolId! });
    clearMapCache();
    const skills = await gradeSkills(repo, A, 4);
    assert.ok(skills.length > 3);
    skillName = skills[0].name; skillId = skills[0].id;
  });

  const file = () => toCsv([
    [...TM_HEADERS],
    ["Lesson 1", "", "Meeting", "[Example] skip me", "a", "b", "", "", "A", ""],
    ["The Magic Fish", skillName, "Approaching", "Which word is a noun?", "quickly", "garden", "happy", "run", "B", "A garden is a place."],
    ["", skillName, "Exceeding", "The police were in ____ of the thief.", "emerging", "situation", "pursuit", "assuring", "pursuit", ""],
    ["Lesson Two", "", "", "Pick the verb.", "jump", "blue", "", "", "A", ""],
    ["Lesson Two", "", "Meeting", "No key here", "x", "y", "", "", "", ""],
    ["Lesson Two", "", "Meeting", "Same choices", "x", "x", "", "", "A", ""],
    ["Lesson Two", "", "Hard-ish", "Bad level", "x", "y", "", "", "A", ""],
  ]);

  test("the file is read row by row: lesson carried down, letter or text key, problems listed by row", () => {
    const p = parseTeacherMadeRows(readTeacherMadeTable(new TextEncoder().encode(file()), "my.csv"));
    assert.equal(p.examplesSkipped, 1);
    assert.equal(p.rows.length, 3);
    assert.deepEqual(p.rows.map((r) => [r.lesson, r.level, r.correct]), [["The Magic Fish", "BELOW", 1], ["The Magic Fish", "ABOVE", 2], ["Lesson Two", "ON", 0]]);
    assert.deepEqual(p.errors.map((e) => e.row), [6, 7, 8]);
    assert.match(p.errors[0].message, /correct answer/);
  });

  test("the template opens and reads back (only example rows → nothing to add)", () => {
    const bytes = teacherMadeTemplateXlsx(4, [{ id: "k", name: "Nouns" }]);
    const p = parseTeacherMadeRows(readTeacherMadeTable(bytes, "t.xlsx"));
    assert.equal(p.rows.length, 0); assert.equal(p.examplesSkipped, 3); assert.equal(p.errors.length, 0);
  });

  test("skills: exact name, else the closest existing one, else none (never a new skill)", () => {
    const sk = [{ id: "1", name: "Context Clues" }, { id: "2", name: "Main Idea and Details" }, { id: "3", name: "Nouns" }];
    assert.deepEqual(matchSkill(sk, "context clues", ""), { id: "1", matched: "exact" });
    assert.deepEqual(matchSkill(sk, "Finding the main idea", ""), { id: "2", matched: "close" });
    assert.deepEqual(matchSkill(sk, "", "Lesson about nouns"), { id: "3", matched: "close" });
    assert.deepEqual(matchSkill(sk, "Photosynthesis", ""), { id: "", matched: "none" });
  });

  let rev = ""; let ids: string[] = [];
  test("create: private + waiting questions under the chosen skills; a Review with one section per lesson", async () => {
    const a = await analyzeTeacherMade(repo, A, 4, new TextEncoder().encode(file()), "my.csv");
    assert.equal(a.rows.length, 3); assert.equal(a.groups.length, 2);
    assert.equal(a.groups[0].suggestedSkillId, skillId); assert.equal(a.groups[0].matched, "exact");
    const r = await createTeacherMade(repo, A, { grade: 4, title: "Final Revision", rows: a.rows, skillFor: { [a.groups[0].key]: skillId, [a.groups[1].key]: "" } });
    rev = r.rev; assert.equal(r.questions, 3);
    const v = await customReviewView(repo, A, 4, rev);
    ids = v.questions.map((q) => q.id);
    assert.equal(ids.length, 3); assert.equal(v.count, 3);
    assert.ok(v.sections.every((x) => x.label.startsWith("📝 ")), "sections are the file's lessons");
    assert.ok(v.sections.some((x) => x.label.startsWith("📝 The Magic Fish")) && v.sections.some((x) => x.label.startsWith("📝 Lesson Two")));
    const qs = await repo.findMany("Question", { id: { in: ids } });
    assert.ok(qs.every((q) => s(q.privateToId) === A.userId && q.status === "PUBLISHED"), "private to the teacher, published");
    assert.equal(qs.filter((q) => s(q.skillId) === skillId).length, 2);
    assert.ok((await myReviews(repo, A)).some((m) => m.title.includes("Final Revision")), "listed in My Reviews with its name");
    // a forged skill of another grade is refused
    await assert.rejects(createTeacherMade(repo, A, { grade: 4, title: "x", rows: a.rows, skillFor: { [a.groups[0].key]: "not-a-skill" } }), /choose a skill/);
  });

  test("the teacher can send it to students right away", async () => {
    const tA = (await repo.findUnique("Teacher", { userId: A.userId }))!;
    const classId = s((await repo.findMany("ClassTeacher", { teacherId: tA.id }))[0].classId);
    const sent = await assignQuestions(repo, A, { classId, questionIds: ids, title: "Final Revision", exactTitle: true, source: "CURRICULUM", test: true, testCap: 10000 });
    assert.ok(sent.students > 0); assert.equal(sent.questions, 3);
  });

  test("the admin sees them waiting; approve → shared bank; keep private → stays the teacher's", async () => {
    const w = await teacherMadeWaiting(repo, admin);
    assert.equal(w.length, 3);
    assert.ok(w.every((q) => q.reviewTitle === "Final Revision" && q.options.some((o) => o.correct)));
    await assert.rejects(teacherMadeWaiting(repo, A), /admin/);
    await decideTeacherMade(repo, admin, { ids: ids.slice(0, 2), decision: "APPROVE" });
    await decideTeacherMade(repo, admin, { ids: ids.slice(2), decision: "KEEP_PRIVATE" });
    const qs = new Map((await repo.findMany("Question", { id: { in: ids } })).map((q) => [s(q.id), q]));
    assert.equal(qs.get(ids[0])!.privateToId ?? null, null, "approved: in the shared bank");
    assert.equal(s(qs.get(ids[2])!.privateToId), A.userId, "kept private");
    assert.equal((await teacherMadeWaiting(repo, admin)).length, 0);
    // another teacher now finds the approved ones in the shared bank (a plain shared read), not the private one
    const shared = (await repo.findMany("Question", { externalRef: { contains: "TMADE-" } })).map((q) => s(q.id));
    assert.ok(shared.includes(ids[0]) && !shared.includes(ids[2]));
    void B;
    // the teacher's Review still has all three
    assert.equal((await customReviewView(repo, A, 4, rev)).questions.length, 3);
  });

  test("every new word has Arabic", () => {
    for (const k of ["Teacher-made Review", "Teacher-made questions ({n})", "Create the Review ({n} questions)", "Approve to the bank ({n})"]) {
      assert.ok((UI_STRINGS as readonly string[]).includes(k), `en: ${k}`);
      assert.ok((ar as Record<string, string>)[k], `ar: ${k}`);
    }
  });

  test("📄 a PDF study guide: read page by page, the AI's questions become rows with their passage; the teacher's check is kept", async () => {
    const pdf = new Uint8Array(readFileSync(join(ROOT, "tests/fixtures/teacher-made-guide.pdf")));
    const pages = await pdfTextPages(pdf);
    assert.ok(pages.length >= 2 && pages[0].includes("Lemon Tree"), "the PDF text is read in order");
    let calls = 0;
    const fake: AiProvider = { async complete(_system, user) {
      calls++;
      assert.match(user, /=== EXTRACT ===/);
      const first = user.includes("Lemon Tree") && user.split("=== EXTRACT ===")[1].includes("Lemon Tree");
      return JSON.stringify(first ? {
        passages: [{ title: "The Lemon Tree", text: "The smell of fresh soil filled the air as I knelt beside the empty flower bed at Al-Noor Park. I held a tiny lemon tree." }],
        questions: [
          { lesson: "Reading · The Lemon Tree", skill: "Point of View", passage: "The Lemon Tree", stem: "Who is the narrator of the story?", options: ["Mr. Kareem", "Hala", "a narrator who is not in the story"], answer: 1, sure: true, explanation: "Hala tells the story." },
          { lesson: "Vocabulary · Remembering Hurricane Katrina", skill: "Vocabulary in context", passage: "", stem: "Each student was ____ a partner.", options: ["residents", "selective", "assigned", "scattered"], answer: 2, sure: false, explanation: "" },
        ], skipped: 3 } : { passages: [], questions: [
          { lesson: "Vocabulary · Remembering Hurricane Katrina", skill: "Vocabulary in context", passage: "", stem: "Each student was ____ a partner.", options: ["residents", "selective", "assigned", "scattered"], answer: 2, sure: false, explanation: "" },
          { lesson: "Grammar · Singular and Plural Nouns", skill: "Plural nouns", passage: "", stem: "What is the plural of party?", options: ["parties", "partys", "partyes"], answer: 0, sure: true, explanation: "" },
        ], skipped: 1 });
    } };
    const a = await analyzeTeacherMade(repo, A, 4, pdf, "guide.pdf", fake);
    assert.ok(calls >= 1);
    assert.equal(a.fromPdf, true);
    assert.equal(a.rows.length, 3, "the same question met in two parts is kept once");
    assert.ok(a.rows.every((r) => r.aiAnswer));
    assert.equal(a.rows.filter((r) => r.unsure).length, 1);
    assert.equal(a.rows[0].passageTitle, "The Lemon Tree");
    assert.equal(a.passages?.length, 1);
    assert.ok((a.openSkipped ?? 0) >= 3);
    // the teacher corrects one answer, then creates
    const rows = a.rows.map((r) => (r.stem.startsWith("Each student") ? { ...r, correct: 2, unsure: false } : r));
    const made = await createTeacherMade(repo, A, { grade: 4, title: "Q2 Guide", rows, skillFor: Object.fromEntries(a.groups.map((g) => [g.key, g.suggestedSkillId])), passages: a.passages });
    const v = await customReviewView(repo, A, 4, made.rev);
    assert.equal(v.questions.length, 3);
    const qs = await repo.findMany("Question", { id: { in: v.questions.map((q) => q.id) } });
    const withPassage = qs.filter((q) => q.passageId);
    assert.equal(withPassage.length, 1, "the reading question carries its passage");
    const p = await repo.findUnique("ReadingPassage", { id: s(withPassage[0].passageId) });
    assert.match(s(p!.body), /Al-Noor Park/);
    assert.ok(v.questions.some((q) => q.passageTitle), "students see the passage title");
  });

  test("📄 a PDF with no text (scanned pictures) or no AI answer is refused clearly", async () => {
    const fake: AiProvider = { async complete() { return "{\"passages\":[],\"questions\":[],\"skipped\":0}"; } };
    await assert.rejects(analyzeTeacherMade(repo, A, 4, new Uint8Array(readFileSync(join(ROOT, "tests/fixtures/teacher-made-guide.pdf"))), "g.pdf", fake), /No questions/);
  });

  test("🆕 a grade with no curriculum and no skills (e.g. Grade 11): the file's skills become the grade's skills — no crash", async () => {
    await repo.create("Grade", { schoolId: admin.schoolId!, level: 11, name: "Grade 11", isActive: true });
    const csv = toCsv([[...TM_HEADERS],
      ["Grammar & Conventions", "Direct and Indirect Objects", "Approaching", "The coach handed the players new uniforms. Which word is the direct object?", "coach", "players", "match", "uniforms", "D", ""],
      ["Vocabulary – Selection 1", "Vocabulary: myriad", "Meeting", "Choose the meaning of myriad.", "few", "countless", "tiny", "single", "B", ""],
      ["Reading Skills", "", "Exceeding", "Because the bridge was closed for repairs, hundreds of drivers had to take the longer coastal road, and many arrived late.\n\nAccording to the text, why did many drivers arrive late?", "rain", "the bridge was closed", "traffic lights", "a parade", "B", ""],
    ]);
    const a = await analyzeTeacherMade(repo, A, 11, new TextEncoder().encode(csv), "g11.csv");
    assert.equal(a.newSkills, true); assert.equal(a.errors.length, 0, "the paragraph above the question is its own text");
    assert.ok(a.groups.every((g) => g.matched === "new"));
    const made = await createTeacherMade(repo, A, { grade: 11, title: "G11 SAT", rows: a.rows, skillFor: {} });
    assert.equal(made.questions, 3);
    const v = await customReviewView(repo, A, 11, made.rev);
    assert.equal(v.questions.length, 3, "every question is servable");
    const names = (await gradeSkills(repo, A, 11)).map((k) => k.name).sort();
    assert.deepEqual(names, ["Direct and Indirect Objects", "Reading Skills", "Vocabulary – Selection 1"], "one Vocabulary skill per selection, not one per word");
    // a second file: the grade now has skills, so nothing new is made
    const a2 = await analyzeTeacherMade(repo, A, 11, new TextEncoder().encode(csv), "g11.csv");
    assert.ok(!a2.newSkills && a2.groups.some((g) => g.matched === "exact"));
    assert.equal(definitelyNeedsPassage("According to the passage, what happened?"), true, "a question without its text is still caught");
  });
});
