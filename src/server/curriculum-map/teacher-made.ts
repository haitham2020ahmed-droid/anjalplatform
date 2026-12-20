/**
 * 📝 Teacher-made Review (Dec 2026, owner: "icon منفصلة بملف خارجي … تدخل بنك الأسئلة عادي وتوزع على المهارات
 * الموجودة", option ب): a teacher fills a fixed Excel template with their OWN questions, uploads it, checks the
 * preview (every lesson matched to an EXISTING skill of the grade — never a new skill), and gets a Review exactly like
 * the Review Builder's (sections per lesson, Take, remove, PDF, ⭐ Assign, the automatic update of sent Reviews).
 *
 * Option ب — both at once, no schema change:
 *   - every question is made PUBLISHED and PRIVATE to the teacher (Question.privateToId, see
 *     src/server/questions/private-copies.ts), so the teacher can send the Review to students straight away;
 *   - it is also WAITING for the school admin (tags.bankStatus = "WAITING", externalRef TMADE-…): the admin approves it
 *     (privateToId → null: it joins the shared bank for every teacher) or keeps it private to the teacher.
 *
 * The Review itself is an archived-style Review Builder row (CUSTOM.G{grade}.A{tm…}, review-control.ts), so every
 * Review Builder feature works on it unchanged; its section rows are the file's lessons (tags.teacherLesson, read by
 * describePicks in src/server/tests/map-source.ts).
 */
import { randomBytes } from "node:crypto";
import type { Repo, Row } from "../seeding/repo";
import { assertCan, ForbiddenError, type Actor } from "../auth/rbac";
import { ValidationError } from "../curriculum-admin";
import { audit } from "../audit";
import { readXlsx } from "../../imports/xlsx";
import { parseCsv } from "../../imports/csv";
import { workbookXlsx, type Sheet } from "../../imports/questions/template-files";
import { unclassifiedSkillId } from "./questions";
import { customReviewStore, MAX_REVIEW } from "./review-control";
import { pdfToTeacherMadeRows } from "./teacher-made-pdf";
import { definitelyNeedsPassage } from "../../lib/passage-detect";
import { passageForText } from "../admin/passages";
import type { AiProvider } from "../ai/question-generator";

const s = (v: unknown) => String(v ?? "");
const json = <T,>(v: unknown, fb: T): T => { if (v === null || v === undefined || v === "") return fb; if (typeof v === "string") { try { return JSON.parse(v) as T; } catch { return fb; } } return v as T; };

export const TM_HEADERS = ["Lesson", "Skill", "Level", "Question", "Option A", "Option B", "Option C", "Option D", "Correct Answer", "Explanation"] as const;
export const TM_EXAMPLE = "[Example]";
export const TM_MAX_ROWS = 600;
const LETTERS = "ABCDEF";
export type TmLevel = "BELOW" | "ON" | "ABOVE";
const LEVEL_DIFFICULTY: Record<TmLevel, number> = { BELOW: 3, ON: 4, ABOVE: 5 };

export interface TmRow {
  /** the row number in the file (header = 1) */
  row: number;
  lesson: string; skillText: string; level: TmLevel;
  stem: string; options: string[]; correct: number; explanation: string;
  /** rows of one lesson (and skill text) share one skill choice */
  group: string;
  /** 📄 PDF only: the title of the passage / poem the question is about ("" = none) */
  passageTitle?: string;
  /** 📄 PDF only: the correct answer was chosen by the AI (the file had no key) — the teacher checks it */
  aiAnswer?: boolean;
  /** 📄 PDF only: the AI was not sure of the answer */
  unsure?: boolean;
}
export interface TmGroup { key: string; lesson: string; skillText: string; rows: number; suggestedSkillId: string; matched: "exact" | "close" | "none" | "new";
  /** "new": the grade has no skills yet — this name becomes a new skill of the grade when the Review is created */
  newSkillName?: string }
export interface TmSkill { id: string; name: string }
export interface TmPassage { title: string; text: string }
export interface TmAnalysis {
  grade: number; rows: TmRow[]; errors: { row: number; message: string }[]; groups: TmGroup[]; skills: TmSkill[]; examplesSkipped: number;
  /** 📄 a PDF was read with the AI: its passages, and how many writing / ordering items were left out */
  fromPdf?: boolean; passages?: TmPassage[]; openSkipped?: number;
  /** 🆕 the grade has no skills yet (e.g. a newly added Grade 11): the file's skill names become its skills */
  newSkills?: boolean;
}

function teacherOnly(actor: Actor): void {
  if (actor.role !== "TEACHER") throw new ForbiddenError("Only teachers can make a Teacher-made Review.");
  assertCan(actor, "assignments:create");
}

/* ---------------------------------------------------------------------------------------------- the template */

/** The downloadable template: Questions (header + example rows), Skills (this grade's skills to copy), Instructions. */
export function teacherMadeTemplateXlsx(grade: number, skills: TmSkill[]): Uint8Array {
  const ex = (v: Partial<Record<(typeof TM_HEADERS)[number], string>>) => TM_HEADERS.map((h) => v[h] ?? "");
  const sk = skills[0]?.name ?? "Skill name from the Skills sheet";
  const questions: Sheet = {
    name: "Questions", headerStyle: true, freeze: true,
    widths: [26, 30, 13, 55, 20, 20, 20, 20, 15, 45],
    rows: [[...TM_HEADERS],
      ex({ Lesson: "Lesson 1", Skill: sk, Level: "Approaching", Question: `${TM_EXAMPLE} Which word is a noun?`, "Option A": "quickly", "Option B": "garden", "Option C": "happy", "Option D": "run", "Correct Answer": "B", Explanation: "A noun names a person, place, thing or idea. A garden is a place." }),
      ex({ Lesson: "Lesson 1", Skill: sk, Level: "Meeting", Question: `${TM_EXAMPLE} The police were in ____ of the thief.`, "Option A": "emerging", "Option B": "situation", "Option C": "pursuit", "Option D": "assuring", "Correct Answer": "C", Explanation: "In pursuit of = chasing." }),
      ex({ Lesson: "Lesson 2", Skill: "", Level: "Exceeding", Question: `${TM_EXAMPLE} Which sentence is written correctly?`, "Option A": "Me and him went home.", "Option B": "He and I went home.", "Option C": "Him and I went home.", "Correct Answer": "B", Explanation: "Subjects take subject pronouns: he, I." }),
    ],
    validations: `<dataValidations count="2"><dataValidation type="list" allowBlank="1" showErrorMessage="1" sqref="C2:C${TM_MAX_ROWS + 1}"><formula1>"Approaching,Meeting,Exceeding"</formula1></dataValidation>${skills.length ? `<dataValidation type="list" allowBlank="1" showErrorMessage="1" errorStyle="warning" errorTitle="Not a skill of this grade" error="The platform will choose the closest skill — you can change it before creating the Review." sqref="B2:B${TM_MAX_ROWS + 1}"><formula1>Skills!$A$2:$A$${skills.length + 1}</formula1></dataValidation>` : '<dataValidation type="list" allowBlank="1" sqref="ZZ1"><formula1>"-"</formula1></dataValidation>'}</dataValidations>`,
  };
  const skillsSheet: Sheet = { name: "Skills", headerStyle: true, freeze: true, widths: [60], rows: [[`Skills of Grade ${grade} (copy one into the Skill column)`], ...skills.map((k) => [k.name])] };
  const instructions: Sheet = {
    name: "Instructions", widths: [26, 100],
    rows: [
      ["Teacher-made Review"],
      ["Fill the Questions sheet, save, then upload it on the Teacher-made Review page."],
      [""],
      ["Column", "What to write"],
      ["Lesson", "The lesson name. Questions of one lesson are one section of the Review, in the order they appear in the file."],
      ["Skill", "A skill from the Skills sheet. Empty or not found: the platform picks the closest skill of the grade; you can change it before creating."],
      ["Level", "Approaching, Meeting or Exceeding (empty = Meeting)."],
      ["Question", "The question text. Use ____ for a blank."],
      ["Option A … D", "2 to 4 answer choices (Option E and Option F columns may be added)."],
      ["Correct Answer", "The letter of the correct choice (A, B, C …) or its exact text."],
      ["Explanation", "Optional: shown to the student after answering."],
      [""],
      ["Rows starting with [Example] are skipped. Delete them or write over them."],
      [`At most ${TM_MAX_ROWS} questions in one file.`],
    ],
  };
  return workbookXlsx([questions, skillsSheet, instructions]);
}

/* ---------------------------------------------------------------------------------------------- reading the file */

const norm = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const ALIASES: Record<string, string[]> = {
  Lesson: ["lesson", "lesson name", "section", "text set", "unit lesson", "selection"],
  Skill: ["skill", "skill name"],
  Level: ["level", "difficulty", "difficulty level"],
  Question: ["question", "question text", "stem"],
  "Correct Answer": ["correct answer", "answer", "correct", "key", "answer key"],
  Explanation: ["explanation", "rationale", "why", "feedback"],
};

function columnIndex(header: string[]): Record<string, number> {
  const h = header.map((x) => norm(s(x)));
  const out: Record<string, number> = {};
  for (const [key, names] of Object.entries(ALIASES)) { const i = h.findIndex((x) => names.includes(x)); if (i >= 0) out[key] = i; }
  for (const L of LETTERS) { const i = h.findIndex((x) => x === `option ${L.toLowerCase()}` || x === `choice ${L.toLowerCase()}` || x === L.toLowerCase()); if (i >= 0) out[`Option ${L}`] = i; }
  return out;
}

/** The table of the file (xlsx: the "Questions" sheet, else the first; csv). */
export function readTeacherMadeTable(bytes: Uint8Array, fileName: string): string[][] {
  const buf = Buffer.from(bytes);
  if (/\.csv$/i.test(fileName) || (buf[0] !== 0x50 || buf[1] !== 0x4b)) {
    const text = buf.toString("utf8").replace(/^\uFEFF/, "");
    return parseCsv(text, text.split("\n")[0].includes(";") && !text.split("\n")[0].includes(",") ? ";" : ",");
  }
  try { return readXlsx(buf, { sheet: "Questions" }); } catch { /* no sheet of that name */ }
  return readXlsx(buf);
}

export function parseLevel(v: string): TmLevel | null {
  const x = norm(v);
  if (!x || ["meeting", "on", "on level", "grade level", "4", "medium"].includes(x)) return "ON";
  if (["approaching", "below", "below level", "easy", "1", "2", "3"].includes(x)) return "BELOW";
  if (["exceeding", "above", "above level", "hard", "challenging", "5", "6", "7"].includes(x)) return "ABOVE";
  return null;
}

/** Reads and checks every row (pure). Rows with a problem are listed in `errors` and left out of `rows`. */
export function parseTeacherMadeRows(table: string[][]): { rows: Omit<TmRow, "group">[]; errors: { row: number; message: string }[]; examplesSkipped: number } {
  const headerAt = table.findIndex((r) => r.some((c) => ["question", "question text"].includes(norm(s(c)))));
  if (headerAt < 0) throw new ValidationError("This file has no \"Question\" column. Download the template and use its first row as it is.");
  const col = columnIndex(table[headerAt]);
  if (col.Question === undefined) throw new ValidationError("This file has no \"Question\" column.");
  if (col["Correct Answer"] === undefined) throw new ValidationError("This file has no \"Correct Answer\" column.");
  const rows: Omit<TmRow, "group">[] = [];
  const errors: { row: number; message: string }[] = [];
  let examplesSkipped = 0, lastLesson = "";
  const cell = (r: string[], k: string) => (col[k] === undefined ? "" : s(r[col[k]]).replace(/\r\n/g, "\n").trim());
  for (let i = headerAt + 1; i < table.length; i++) {
    const r = table[i] ?? [];
    const n = i + 1;
    const stem = cell(r, "Question");
    const optionsRaw = [...LETTERS].map((L) => cell(r, `Option ${L}`));
    if (!stem && optionsRaw.every((o) => !o) && !cell(r, "Correct Answer")) continue;   // an empty row
    if (stem.startsWith(TM_EXAMPLE)) { examplesSkipped++; continue; }
    if (rows.length + errors.length >= TM_MAX_ROWS) { errors.push({ row: n, message: `At most ${TM_MAX_ROWS} questions in one file — the rest were not read.` }); break; }
    const lesson = (cell(r, "Lesson") || lastLesson || "Lesson").slice(0, 120);
    lastLesson = lesson;
    // the choices as written, gaps closed (A, B, D filled → three choices); the letter key follows the written columns
    const filled = optionsRaw.map((text, k) => ({ text: text.slice(0, 1000), letter: LETTERS[k] })).filter((o) => o.text);
    const key = cell(r, "Correct Answer");
    const level = parseLevel(cell(r, "Level"));
    const fail = (message: string) => errors.push({ row: n, message });
    if (!stem) { fail("The question is empty."); continue; }
    if (filled.length < 2) { fail("Write at least 2 answer choices."); continue; }
    if (new Set(filled.map((o) => o.text.toLowerCase())).size !== filled.length) { fail("Two answer choices are the same."); continue; }
    if (!key) { fail("Write the correct answer (A, B, C …)."); continue; }
    const byLetter = /^[A-F]$/i.test(key.replace(/[^A-Za-z]/g, "")) && key.replace(/[^A-Za-z]/g, "").length === 1 ? filled.findIndex((o) => o.letter === key.replace(/[^A-Za-z]/g, "").toUpperCase()) : -1;
    const correct = byLetter >= 0 ? byLetter : filled.findIndex((o) => o.text.toLowerCase() === key.toLowerCase());
    if (correct < 0) { fail(`The correct answer "${key.slice(0, 40)}" is not one of the choices.`); continue; }
    if (!level) { fail("Level must be Approaching, Meeting or Exceeding."); continue; }
    // a question about "the passage / the text" that is not in the cell would never be shown to a student
    if (definitelyNeedsPassage(stem)) { fail("The question talks about a passage or text that is not in the file. Put the text in the same cell, above the question."); continue; }
    rows.push({ row: n, lesson, skillText: cell(r, "Skill").slice(0, 191), level, stem: stem.slice(0, 4000), options: filled.map((o) => o.text), correct, explanation: cell(r, "Explanation").slice(0, 1000) });
  }
  return { rows, errors, examplesSkipped };
}

/* ---------------------------------------------------------------------------------------------- skills */

const STOP = new Set(["and", "the", "of", "a", "an", "in", "to", "for", "with", "on", "or", "lesson", "skill", "skills", "grade"]);
const words = (v: string) => norm(v).split(" ").filter((w) => w.length > 1 && !STOP.has(w)).map((w) => w.replace(/(ies|es|s)$/, ""));

/** The closest EXISTING skill to what the teacher wrote: the exact name first, else the most shared words. */
export function matchSkill(skills: TmSkill[], skillText: string, lesson: string): { id: string; matched: TmGroup["matched"] } {
  const exact = skillText ? skills.find((k) => norm(k.name) === norm(skillText)) : undefined;
  if (exact) return { id: exact.id, matched: "exact" };
  const want = new Set(words(`${skillText} ${skillText ? "" : lesson}`));
  if (!want.size) return { id: "", matched: "none" };
  let best = { id: "", score: 0 };
  for (const k of skills) {
    const have = new Set(words(k.name));
    if (!have.size) continue;
    let common = 0; for (const w of want) if (have.has(w)) common++;
    const score = (2 * common) / (want.size + have.size);
    if (score > best.score) best = { id: k.id, score };
  }
  return best.score >= 0.4 ? { id: best.id, matched: "close" } : { id: "", matched: "none" };
}

/** The skills of the grade the teacher may file questions under (every skill of the grade's curricula). */
export async function gradeSkills(repo: Repo, actor: Actor, grade: number): Promise<TmSkill[]> {
  const g = (await repo.findMany("Grade", { schoolId: actor.schoolId, level: Math.trunc(grade) }))[0];
  if (!g) throw new ValidationError(`Grade ${grade} is not set up in this school.`);
  const curs = await repo.findMany("Curriculum", { gradeId: g.id }, { select: ["id"] });
  if (!curs.length) return [];
  const rows = await repo.findMany("Skill", { curriculumId: { in: curs.map((c) => c.id) }, deletedAt: null }, { select: ["id", "name", "code"] });
  const seen = new Set<string>();
  return rows.filter((k) => !/curriculum-map-unclassified$/.test(s(k.code)))
    .map((k) => ({ id: s(k.id), name: s(k.name) }))
    .filter((k) => { const key = norm(k.name); if (!key || seen.has(key)) return false; seen.add(key); return true; })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * 🆕 Dec 2026 (owner: a Grade 11 teacher's file crashed — "Grade 11 has no curriculum yet"): a grade made without a
 * curriculum (or with an empty one) still takes a Teacher-made Review. Its curriculum is created the same way the
 * admin's "Add grade" creates it (curriculum-manage.ts createGrade), and — only while the grade has NO skills at all
 * — the file's skill names (or lesson names) become the grade's first skills, so the questions are filed and
 * reported by real skills. A grade that already has skills never gets new ones (the questions go under existing
 * skills, as before).
 */
async function ensureGradeCurriculum(repo: Repo, schoolId: string, grade: number): Promise<string> {
  const g = (await repo.findMany("Grade", { schoolId, level: grade }))[0];
  if (!g) throw new ValidationError(`Grade ${grade} is not set up in this school.`);
  const cur = (await repo.findMany("Curriculum", { gradeId: g.id }))[0];
  if (cur) return s(cur.id);
  const book = await repo.upsert("Book", { code: `SCHOOL-${schoolId.slice(-6)}-G${grade}` }, { title: `${s(g.name) || `Grade ${grade}`} curriculum`, publisher: null, edition: null });
  const made = await repo.create("Curriculum", { gradeId: g.id, bookId: book.id, name: s(g.name) || `Grade ${grade}`, isActive: true });
  return s(made.id);
}

export function newSkillName(skillText: string, lesson: string): string {
  // "Vocabulary: myriad", "Vocabulary: creed" … are one skill (the word is the question, not the skill)
  const word = /^\s*vocab\w*\s*[:\-–]/i.test(skillText);
  const name = word ? (/vocab/i.test(lesson) ? lesson : "Vocabulary") : (skillText || lesson || "Teacher-made questions");
  return name.replace(/\s+/g, " ").trim().slice(0, 120);
}

function domainOf(name: string): { domain: string; category: string } {
  const t = name.toLowerCase();
  if (/vocab|word meaning|context clue|synonym|antonym|affix|prefix|suffix|root word/.test(t)) return { domain: "VOCABULARY", category: "VOCABULARY" };
  if (/grammar|convention|noun|verb|pronoun|adjective|adverb|object|subject|predicate|appositive|conjunction|clause|phrase|sentence|agreement|tense|punctuation|capitali|comma|spelling/.test(t)) return { domain: "GRAMMAR", category: "GRAMMAR" };
  if (/simile|metaphor|hyperbole|personification|anaphora|figurative|literary|poem|poetry|theme|character|plot|symbol|imagery|tone|mood/.test(t)) return { domain: "READING", category: "LITERATURE" };
  return { domain: "READING", category: "COMPREHENSION" };
}

async function createGradeSkills(repo: Repo, curriculumId: string, grade: number, names: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  let seq = 1;
  for (const name of [...new Set(names.filter(Boolean))]) {
    const key = norm(name);
    if (out.has(key)) continue;
    const slug = key.replace(/\s+/g, "-").slice(0, 60) || "skill";
    const code = `G${grade}.tm-${slug}`;
    const found = (await repo.findMany("Skill", { curriculumId, code }))[0];
    if (found) { out.set(key, s(found.id)); continue; }
    const d = domainOf(name);
    const family = await repo.upsert("SkillFamily", { code: `school.teacher-made.${d.domain.toLowerCase()}` }, { name: `teacher-made · ${d.domain.toLowerCase()}`, domain: d.domain, category: d.category });
    const sk = await repo.create("Skill", { curriculumId, familyId: family.id, code, name, description: "Made from a Teacher-made Review file (the grade had no skills yet).", domain: d.domain, category: d.category, sequence: seq++, isActive: true });
    out.set(key, s(sk.id));
  }
  return out;
}

/* ---------------------------------------------------------------------------------------------- analyze / create */

const groupKey = (lesson: string, skillText: string) => `${norm(lesson)}|${norm(skillText)}`;

/** Step 1 — read the uploaded file: valid rows, problems by row, each lesson's suggested skill. Saves nothing. */
export async function analyzeTeacherMade(repo: Repo, actor: Actor, grade: number, bytes: Uint8Array, fileName: string, provider?: AiProvider): Promise<TmAnalysis> {
  teacherOnly(actor);
  const g = Math.trunc(Number(grade));
  if (!(g >= 1)) throw new ValidationError("Choose a grade.");
  if (!bytes.length) throw new ValidationError("Choose a file.");
  if (bytes.length > 3_000_000) throw new ValidationError("The file is too big (3 MB at most).");
  // 📄 a PDF (a study guide, a worksheet): read with the AI (teacher-made-pdf.ts)
  const isPdf = /\.pdf$/i.test(fileName) || (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46);
  let parsed: ReturnType<typeof parseTeacherMadeRows>;
  let pdf: Awaited<ReturnType<typeof pdfToTeacherMadeRows>> | null = null;
  if (isPdf) {
    const skillsFirst = await gradeSkills(repo, actor, g);   // fails early for a grade that is not set up
    void skillsFirst;
    pdf = await pdfToTeacherMadeRows(repo, actor, g, bytes, provider);
    parsed = { rows: pdf.rows.slice(0, TM_MAX_ROWS), errors: [], examplesSkipped: 0 };
  } else {
    let table: string[][];
    try { table = readTeacherMadeTable(bytes, fileName); } catch { throw new ValidationError("This file could not be read. Save it as Excel (.xlsx), CSV or PDF and try again."); }
    parsed = parseTeacherMadeRows(table);
  }
  const skills = await gradeSkills(repo, actor, g);
  const groups = new Map<string, TmGroup>();
  const rows: TmRow[] = parsed.rows.map((r) => {
    const key = groupKey(r.lesson, r.skillText);
    const grp = groups.get(key);
    if (grp) grp.rows++;
    else if (!skills.length) groups.set(key, { key, lesson: r.lesson, skillText: r.skillText, rows: 1, suggestedSkillId: "", matched: "new", newSkillName: newSkillName(r.skillText, r.lesson) });
    else { const m = matchSkill(skills, r.skillText, r.lesson); groups.set(key, { key, lesson: r.lesson, skillText: r.skillText, rows: 1, suggestedSkillId: m.id, matched: m.matched }); }
    return { ...r, group: key };
  });
  if (!rows.length && !parsed.errors.length) throw new ValidationError(parsed.examplesSkipped ? "The file has only the example rows. Write your own questions under them." : "The file has no questions.");
  return { grade: g, rows, errors: parsed.errors, groups: [...groups.values()], skills, examplesSkipped: parsed.examplesSkipped, ...(skills.length ? {} : { newSkills: true }), ...(pdf ? { fromPdf: true, passages: pdf.passages, openSkipped: pdf.skipped } : {}) };
}

export interface TmCreateInput { grade: number; title: string; rows: TmRow[]; skillFor: Record<string, string>; passages?: TmPassage[] }

/**
 * Step 2 — make the questions (published, private to the teacher, waiting for the admin) and the Review. The rows
 * come back from the browser, so every one is checked again here exactly as when the file was read.
 */
export async function createTeacherMade(repo: Repo, actor: Actor, input: TmCreateInput, now = new Date()): Promise<{ grade: number; rev: string; questions: number }> {
  teacherOnly(actor);
  const g = Math.trunc(Number(input.grade));
  if (!(g >= 1)) throw new ValidationError("Choose a grade.");
  const title = s(input.title).replace(/\s+/g, " ").trim().slice(0, 120) || "Teacher-made Review";
  const list = Array.isArray(input.rows) ? input.rows.slice(0, TM_MAX_ROWS) : [];
  if (!list.length) throw new ValidationError("There are no questions to add.");
  // re-check the rows as if they were read from a file again (same rules, same messages)
  const table: string[][] = [[...TM_HEADERS, "Option E", "Option F"]];
  for (const r of list) {
    const opts = (Array.isArray(r.options) ? r.options : []).map(s).slice(0, 6);
    const lv = r.level === "BELOW" ? "Approaching" : r.level === "ABOVE" ? "Exceeding" : "Meeting";
    table.push([s(r.lesson), s(r.skillText), lv, s(r.stem), opts[0] ?? "", opts[1] ?? "", opts[2] ?? "", opts[3] ?? "", LETTERS[Math.trunc(Number(r.correct))] ?? "", s(r.explanation), opts[4] ?? "", opts[5] ?? ""]);
  }
  const again = parseTeacherMadeRows(table);
  if (again.errors.length) throw new ValidationError(`Row ${list[again.errors[0].row - 2]?.row ?? again.errors[0].row}: ${again.errors[0].message}`);
  // 🆕 a grade without a curriculum gets one; a grade without any skill gets the file's skills (see above)
  const curriculumId = await ensureGradeCurriculum(repo, actor.schoolId!, g);
  const skills = await gradeSkills(repo, actor, g);
  const allowed = new Set(skills.map((k) => k.id));
  const made = skills.length ? new Map<string, string>() : await createGradeSkills(repo, curriculumId, g, again.rows.map((r) => newSkillName(r.skillText, r.lesson)));
  const holding = await unclassifiedSkillId(repo, actor.schoolId!, g);
  const mc = await repo.findUnique("QuestionType", { code: "MULTIPLE_CHOICE" });
  if (!mc) throw new ValidationError("Multiple choice is not set up.");
  const rev = `tm${now.getTime().toString(36)}${randomBytes(2).toString("hex")}`;
  // 📄 the passages the questions use (a PDF's): one ReadingPassage each, found again by its exact text
  const passageText = new Map((Array.isArray(input.passages) ? input.passages : []).map((p) => [s(p.title).trim(), s(p.text).replace(/\r\n?/g, "\n").trim().slice(0, 60000)] as const).filter(([t, b]) => t && b.length > 40));
  const passageIdOf = new Map<string, string>();
  const ids: string[] = [];
  for (let i = 0; i < again.rows.length; i++) {
    const r = again.rows[i];
    const pTitle = s(list[i]?.passageTitle).trim();
    let passageId: string | null = null;
    if (pTitle && passageText.has(pTitle)) {
      if (!passageIdOf.has(pTitle)) passageIdOf.set(pTitle, await passageForText(repo, `${pTitle}\n${passageText.get(pTitle)}`, g, actor.userId, now));
      passageId = passageIdOf.get(pTitle)!;
    }
    const chosen = s(input.skillFor?.[groupKey(r.lesson, r.skillText)]);
    if (chosen && !allowed.has(chosen)) throw new ValidationError(`"${r.lesson}": choose a skill of Grade ${g}.`);
    const skillId = chosen || made.get(norm(newSkillName(r.skillText, r.lesson))) || holding;
    const q = await repo.create("Question", {
      externalRef: `TMADE-${rev}-${String(i + 1).padStart(3, "0")}`, skillId, typeId: mc.id, stem: r.stem, content: {}, hint: null, passageId,
      difficultyLevel: LEVEL_DIFFICULTY[r.level], irtA: 1, irtB: 0, irtC: 0.25, estimatedSeconds: 45,
      tags: { teacherMade: rev, teacherLesson: r.lesson, reviewTitle: title, bankStatus: "WAITING", grade: g, ...(list[i]?.aiAnswer ? { aiAnswerCheckedByTeacher: true } : {}) },
      status: "PUBLISHED", origin: "TEACHER_AUTHORED", createdById: actor.userId, publishedAt: now, createdAt: now, updatedAt: now,
      privateToId: actor.userId,
    });
    const qid = s(q.id);
    await repo.createMany("QuestionOption", r.options.map((text, k) => ({ questionId: qid, label: LETTERS[k], text, isCorrect: k === r.correct, rationale: null, order: k })));
    await repo.createMany("QuestionExplanation", [{ questionId: qid, kind: "WHY_CORRECT", body: [{ type: "text", text: r.explanation || `The answer is ${LETTERS[r.correct]}: ${r.options[r.correct]}.` }] as never, order: 0 }]);
    ids.push(qid);
  }
  await customReviewStore(repo, actor, g, ids.slice(0, MAX_REVIEW), ids.length, now, rev);
  await audit(repo, { actorId: actor.userId, action: "review.teacher_made_create", entityType: "TeacherReviewSet", entityId: rev, after: { grade: g, title, questions: ids.length }, at: now });
  return { grade: g, rev, questions: ids.length };
}

/** The title the teacher gave a Teacher-made Review (from its questions' tags), by Review id. */
export async function teacherMadeTitles(repo: Repo, firstQuestionIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(firstQuestionIds.filter(Boolean))];
  if (!ids.length) return new Map();
  const rows = await repo.findMany("Question", { id: { in: ids } }, { select: ["id", "tags"] });
  return new Map(rows.map((q) => [s(q.id), s(json<Record<string, unknown>>(q.tags, {}).reviewTitle)]));
}

/* ---------------------------------------------------------------------------------------------- the admin */

export interface WaitingQuestion { id: string; stem: string; skill: string; lesson: string; level: TmLevel; teacher: string; reviewTitle: string; options: { text: string; correct: boolean }[]; createdAt: string }

function adminOnly(actor: Actor): void {
  if (actor.role !== "SCHOOL_ADMIN" && actor.role !== "SUPER_ADMIN") throw new ForbiddenError("Only the school admin can do this.");
}

async function schoolWaitingRows(repo: Repo, actor: Actor): Promise<Row[]> {
  const rows = await repo.findMany("Question", { externalRef: { contains: "TMADE-" }, privateToId: { not: null }, deletedAt: null }, { select: ["id", "stem", "skillId", "difficultyLevel", "tags", "createdById", "createdAt", "privateToId"] });
  const waiting = rows.filter((q) => json<Record<string, unknown>>(q.tags, {}).bankStatus === "WAITING");
  if (!waiting.length) return [];
  // this school's only: the teacher who made it belongs to the school
  const users = await repo.findMany("User", { id: { in: [...new Set(waiting.map((q) => s(q.createdById)))] } }, { select: ["id", "schoolId"] });
  const mine = new Set(users.filter((u) => actor.role === "SUPER_ADMIN" || s(u.schoolId) === s(actor.schoolId)).map((u) => s(u.id)));
  return waiting.filter((q) => mine.has(s(q.createdById)));
}

/** Teacher-made questions waiting to join the shared bank (newest first). */
export async function teacherMadeWaiting(repo: Repo, actor: Actor): Promise<WaitingQuestion[]> {
  adminOnly(actor);
  const rows = await schoolWaitingRows(repo, actor);
  if (!rows.length) return [];
  const ids = rows.map((q) => s(q.id));
  const [skills, users, options] = await Promise.all([
    repo.findMany("Skill", { id: { in: [...new Set(rows.map((q) => s(q.skillId)))] } }, { select: ["id", "name"] }),
    repo.findMany("User", { id: { in: [...new Set(rows.map((q) => s(q.createdById)))] } }, { select: ["id", "displayName"] }),
    repo.findMany("QuestionOption", { questionId: { in: ids } }, { select: ["questionId", "text", "isCorrect", "order"] }),
  ]);
  const skillName = new Map(skills.map((k) => [s(k.id), s(k.name)]));
  const userName = new Map(users.map((u) => [s(u.id), s(u.displayName)]));
  const optsOf = new Map<string, Row[]>(); for (const o of options) { const k = s(o.questionId); if (!optsOf.has(k)) optsOf.set(k, []); optsOf.get(k)!.push(o); }
  const lv = (d: number): TmLevel => (d <= 3 ? "BELOW" : d >= 5 ? "ABOVE" : "ON");
  return rows.map((q) => {
    const tags = json<Record<string, unknown>>(q.tags, {});
    return {
      id: s(q.id), stem: s(q.stem), skill: skillName.get(s(q.skillId)) ?? "", lesson: s(tags.teacherLesson), level: lv(Number(q.difficultyLevel)),
      teacher: userName.get(s(q.createdById)) ?? "", reviewTitle: s(tags.reviewTitle),
      options: (optsOf.get(s(q.id)) ?? []).sort((a, b) => Number(a.order) - Number(b.order)).map((o) => ({ text: s(o.text), correct: Boolean(o.isCorrect) })),
      createdAt: new Date(String(q.createdAt instanceof Date ? q.createdAt.toISOString() : q.createdAt)).toISOString(),
    };
  }).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/**
 * The admin's decision. APPROVE: the question joins the shared bank (privateToId → null) — every teacher can find and
 * use it; the teacher's own Review and sends keep working unchanged. KEEP_PRIVATE: it stays the teacher's own (their
 * Review and sends keep working), it just never joins the bank. Optionally a better skill first (`skillId`).
 */
export async function decideTeacherMade(repo: Repo, actor: Actor, input: { ids: string[]; decision: "APPROVE" | "KEEP_PRIVATE"; skillId?: string }, now = new Date()): Promise<{ changed: number }> {
  adminOnly(actor);
  const want = new Set((Array.isArray(input.ids) ? input.ids : []).map(s).filter(Boolean));
  if (!want.size) throw new ValidationError("Choose at least one question.");
  if (input.decision !== "APPROVE" && input.decision !== "KEEP_PRIVATE") throw new ValidationError("Choose Approve or Keep private.");
  const rows = (await schoolWaitingRows(repo, actor)).filter((q) => want.has(s(q.id)));
  if (!rows.length) throw new ValidationError("Those questions are no longer waiting.");
  if (input.skillId) {
    const k = await repo.findUnique("Skill", { id: s(input.skillId) });
    if (!k || k.deletedAt) throw new ValidationError("That skill was not found.");
  }
  for (const q of rows) {
    const tags = { ...json<Record<string, unknown>>(q.tags, {}), bankStatus: input.decision === "APPROVE" ? "APPROVED" : "KEPT_PRIVATE", decidedAt: now.toISOString(), decidedBy: actor.userId };
    const patch: Record<string, unknown> = { tags, updatedAt: now };
    if (input.decision === "APPROVE") patch.privateToId = null;
    if (input.skillId) patch.skillId = s(input.skillId);
    await repo.updateMany("Question", { id: q.id }, patch);
  }
  await audit(repo, { actorId: actor.userId, action: `question.teacher_made_${input.decision.toLowerCase()}`, entityType: "Question", entityId: s(rows[0].id), after: { questions: rows.length, skillId: input.skillId ?? null }, at: now });
  return { changed: rows.length };
}

/** How many teacher-made questions wait for the admin (for a badge / link). */
export async function teacherMadeWaitingCount(repo: Repo, actor: Actor): Promise<number> {
  if (actor.role !== "SCHOOL_ADMIN" && actor.role !== "SUPER_ADMIN") return 0;
  return (await schoolWaitingRows(repo, actor)).length;
}
