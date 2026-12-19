/**
 * 📝 Teacher-made Review from a PDF (Dec 2026, owner: "عايز نفس الأيقونة تقبل ملف زي ده" — a teacher's own study guide
 * / question bank as a PDF, e.g. "G4 Language Arts Q2 Final Exam Revision Study Guide").
 *
 * The PDF's text is read page by page (pdfjs, as the MAP report import does), then the platform's AI turns it into
 * the same rows a filled template gives (teacher-made.ts TmRow) — page by page, with the pages just before each part
 * given as context, so a question on page 10 still knows the passage printed on page 9:
 *   - multiple choice: kept as written; the file has no answer key, so the AI SOLVES each one and says when it is not
 *     sure — the teacher checks every answer in the preview before anything is saved (owner's choice 1-أ);
 *   - "Fill in the Gaps" with a word bank → multiple choice from the word bank's own words (choice 2);
 *   - lettered True/False, Fact/Opinion, For/Against, Simile/Metaphor… statements → one two-choice question each;
 *   - writing, ordering, rewriting and open answers are left out and counted (choice 3);
 *   - a question about a reading passage or poem gets that passage, so students read it beside the question.
 * Nothing is saved here: the teacher's preview and createTeacherMade (teacher-made.ts) do that.
 */
import type { Repo } from "../seeding/repo";
import type { Actor } from "../auth/rbac";
import { ValidationError } from "../curriculum-admin";
import { pdfPages } from "../map/asg";
import { aiEnv } from "../ai/env";
import { aiSettings, rateState } from "../ai/engine";
import { anthropicProvider, chooseAiProvider, geminiProvider, type AiProvider } from "../ai/question-generator";
import type { TmLevel, TmRow } from "./teacher-made";

const s = (v: unknown) => String(v ?? "");
export const PDF_PAGES_PER_PART = 3;
export const PDF_MAX_PAGES = 80;

/** The PDF's text, one string per page, in reading order (lines top to bottom, words left to right). */
export async function pdfTextPages(bytes: Uint8Array): Promise<string[]> {
  // a copy: pdfjs takes over (detaches) the bytes it is given, and the caller may still need them
  const pages = await pdfPages(new Uint8Array(bytes));
  return pages.map((items) => {
    const lines: { y: number; parts: { x: number; s: string }[] }[] = [];
    for (const it of [...items].sort((a, b) => b.y - a.y || a.x - b.x)) {
      const line = lines.find((l) => Math.abs(l.y - it.y) < 3);
      if (line) line.parts.push({ x: it.x, s: it.s }); else lines.push({ y: it.y, parts: [{ x: it.x, s: it.s }] });
    }
    return lines.map((l) => l.parts.sort((a, b) => a.x - b.x).map((p) => p.s).join(" ").replace(/\s+/g, " ").trim()).filter(Boolean).join("\n");
  });
}

export interface PdfPassage { title: string; text: string }
export interface PdfQuestion { lesson: string; skill: string; passage: string; stem: string; options: string[]; answer: number; sure: boolean; explanation: string }
export interface PdfPart { passages: PdfPassage[]; questions: PdfQuestion[]; skipped: number }

const SYSTEM = [
  "You turn one part of a teacher's English Language Arts study guide (text read from a PDF) into interactive questions for students.",
  "Take questions ONLY from the text under EXTRACT. The text under CONTEXT (the pages just before) is there so you know the passage, poem, word bank or section heading a question belongs to — never take questions from CONTEXT.",
  "Rules:",
  "1. Multiple choice: copy the question and its choices exactly (without the letters A. B. C.). The file has NO answer key: solve it yourself; \"answer\" = the 0-based index of the correct choice; \"sure\": false when you are not certain.",
  "2. Fill in the gaps with a word bank: make each sentence a multiple-choice question: \"stem\" = the sentence with ____ for the gap; \"options\" = the correct word and 3 other words from the same word bank, in a random order.",
  "3. Lettered statements to sort (True/False, Fact/Opinion, For/Against, Simile/Metaphor, Omar/Dana …): one question per statement; \"stem\" = the instruction made short + the statement; \"options\" = the two labels written out in full (e.g. [\"True\",\"False\"], [\"Simile\",\"Metaphor\"]).",
  "4. LEAVE OUT anything a student must write, number, order, rewrite, combine, list or explain (Write About It, proofreading, short answers, sorting into columns) — count them in \"skipped\".",
  "5. \"lesson\": the section the question belongs to, short and clear, the same text for every question of that section, e.g. \"Vocabulary · Remembering Hurricane Katrina\", \"Reading · The Lemon Tree\", \"Grammar · Singular and Plural Nouns\".",
  "6. \"skill\": the skill in brackets after the question when there is one (e.g. \"Point of View\"), else the grammar lesson's topic, else \"Vocabulary in context\".",
  "7. \"passage\": the exact title of the reading passage or poem the question is about, or \"\" when the question can be answered alone (vocabulary and grammar questions that carry their own sentence need no passage).",
  "8. \"passages\": the full text of every passage or poem a question of EXTRACT is about, as printed (titles of poems and paragraph numbers may be left out; no question text), with the same title you used in \"passage\". The passage may be printed in CONTEXT.",
  "9. \"explanation\": one short sentence a student understands: why the answer is correct.",
  "Return ONLY JSON: {\"passages\":[{\"title\":\"…\",\"text\":\"…\"}],\"questions\":[{\"lesson\":\"…\",\"skill\":\"…\",\"passage\":\"\",\"stem\":\"…\",\"options\":[\"…\",\"…\"],\"answer\":0,\"sure\":true,\"explanation\":\"…\"}],\"skipped\":0}",
].join("\n");

function validPart(data: unknown): { ok: true; value: PdfPart } | { ok: false; error: string } {
  const d = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  if (!Array.isArray(d.questions)) return { ok: false, error: "\"questions\" must be a list." };
  const questions: PdfQuestion[] = [];
  for (const raw of d.questions as unknown[]) {
    const q = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const options = (Array.isArray(q.options) ? q.options : []).map((o) => s(o).replace(/^\s*[A-F][.)]\s+/, "").trim()).filter(Boolean).slice(0, 6);
    const answer = Math.trunc(Number(q.answer));
    if (!s(q.stem).trim() || options.length < 2 || !(answer >= 0 && answer < options.length)) continue;   // an unusable one is left out, not the whole part
    questions.push({ lesson: s(q.lesson).trim().slice(0, 120), skill: s(q.skill).trim().slice(0, 120), passage: s(q.passage).trim().slice(0, 190), stem: s(q.stem).trim().slice(0, 4000), options, answer, sure: q.sure !== false, explanation: s(q.explanation).trim().slice(0, 1000) });
  }
  const passages = (Array.isArray(d.passages) ? d.passages : []).map((p) => (p && typeof p === "object" ? p : {}) as Record<string, unknown>)
    .map((p) => ({ title: s(p.title).trim().slice(0, 190), text: s(p.text).trim().slice(0, 60000) })).filter((p) => p.title && p.text.length > 40);
  return { ok: true, value: { passages, questions, skipped: Math.max(0, Math.trunc(Number(d.skipped)) || 0) } };
}

/** Reads one part with the AI (one retry when the reply is not the right JSON). */
async function readPart(ai: AiProvider, grade: number, context: string, extract: string): Promise<PdfPart> {
  const user = `Grade ${grade}.\n\n=== CONTEXT (do not extract) ===\n${context || "(none)"}\n\n=== EXTRACT ===\n${extract}`;
  let lastError = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    const text = await ai.complete(SYSTEM, attempt ? `${user}\n\nYour previous reply was rejected: ${lastError}. Return ONLY the JSON object.` : user);
    let data: unknown;
    try { const m = text.indexOf("{"); data = JSON.parse(text.slice(m, text.lastIndexOf("}") + 1)); } catch { lastError = "it was not valid JSON"; continue; }
    const v = validPart(data);
    if (v.ok) return v.value;
    lastError = v.error;
  }
  throw new ValidationError("The AI could not read one part of the PDF. Try again in a minute.");
}

const norm = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * The whole PDF → template rows (+ the passages they use). `provider`: injected by tests; in the app the server's AI
 * (Gemini or Claude) is used, inside the school's own AI rate limits.
 */
export async function pdfToTeacherMadeRows(repo: Repo, actor: Actor, grade: number, bytes: Uint8Array, provider?: AiProvider): Promise<{ rows: Omit<TmRow, "group">[]; passages: PdfPassage[]; skipped: number }> {
  let pages: string[];
  try { pages = await pdfTextPages(bytes); } catch { throw new ValidationError("This PDF could not be read. Save it again as PDF, or use the Excel template."); }
  if (pages.length > PDF_MAX_PAGES) throw new ValidationError(`The PDF is too long (${pages.length} pages; ${PDF_MAX_PAGES} at most). Split it into two files.`);
  const textChars = pages.join("").replace(/\s/g, "").length;
  if (textChars < 200) throw new ValidationError("No text was found in this PDF — it looks like scanned pictures. Use a PDF made from Word or Google Docs, or the Excel template.");
  let ai = provider;
  if (!ai) {
    const c = chooseAiProvider(aiEnv());
    if ("error" in c) throw new ValidationError("Reading PDFs needs the platform's AI, which is not set up on this server. Use the Excel template.");
    ai = c.provider === "gemini" ? geminiProvider({ apiKey: c.apiKey, model: c.model, timeoutMs: 180_000 }) : anthropicProvider({ apiKey: c.apiKey, model: c.model, timeoutMs: 180_000 });
    const settings = await aiSettings(repo, actor.schoolId!);
    const rs = await rateState(repo, actor.schoolId!, settings);
    if (rs.waitMs > 0) throw new ValidationError(rs.reason ?? "The AI tools are busy right now — please try again in a minute.");
  }
  // the parts: PDF_PAGES_PER_PART pages each, with the pages just before as context; 4 parts at a time
  const parts: { context: string; extract: string }[] = [];
  for (let i = 0; i < pages.length; i += PDF_PAGES_PER_PART) {
    parts.push({ context: pages.slice(Math.max(0, i - 2), i).join("\n\n"), extract: pages.slice(i, i + PDF_PAGES_PER_PART).join("\n\n") });
  }
  const results: PdfPart[] = new Array(parts.length);
  let next = 0;
  const started = Date.now();
  const worker = async () => {
    while (next < parts.length) {
      const k = next++;
      results[k] = await readPart(ai!, grade, parts[k].context, parts[k].extract);
    }
  };
  try { await Promise.all([worker(), worker(), worker(), worker()]); }
  finally {
    if (!provider) await repo.create("AiRequestLog", { schoolId: actor.schoolId!, tool: "teacher_made_pdf", provider: "ai", model: "-", ok: results.every(Boolean), items: parts.length, ms: Date.now() - started, error: null, createdAt: new Date() }).catch(() => undefined);
  }
  // passages: one per title (the longest text wins); questions: the same question met twice (a part's edge) once
  const passages = new Map<string, PdfPassage>();
  for (const r of results) for (const p of r.passages) { const k = norm(p.title); const have = passages.get(k); if (!have || p.text.length > have.text.length) passages.set(k, p); }
  const seen = new Set<string>();
  const rows: Omit<TmRow, "group">[] = [];
  let skipped = 0;
  for (const r of results) {
    skipped += r.skipped;
    for (const q of r.questions) {
      const key = `${norm(q.stem)}|${q.options.map(norm).join("|")}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const passage = q.passage && passages.has(norm(q.passage)) ? passages.get(norm(q.passage))!.title : "";
      rows.push({
        row: rows.length + 1, lesson: q.lesson || "Lesson", skillText: q.skill, level: "ON" as TmLevel,
        stem: q.stem, options: q.options, correct: q.answer, explanation: q.explanation,
        passageTitle: passage, aiAnswer: true, unsure: !q.sure,
      });
    }
  }
  if (!rows.length) throw new ValidationError("No questions with answer choices were found in this PDF.");
  return { rows, passages: [...passages.values()].filter((p) => rows.some((r) => r.passageTitle === p.title)), skipped };
}
