"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useT } from "@/i18n/client";
import type { TmAnalysis } from "@/server/curriculum-map/teacher-made";
import { teacherMadeAnalyzeAction, teacherMadeCreateAction } from "@/app/teacher/teacher-made/actions";

const btn = "inline-flex min-h-10 items-center gap-2 rounded-xl px-4 text-sm font-semibold ring-1 ring-slate-300 hover:ring-brand-teal disabled:opacity-50";
const main = "inline-flex min-h-11 items-center gap-2 rounded-xl bg-brand-navy px-5 text-sm font-semibold text-white disabled:opacity-50";
const field = "mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm";
const LV: Record<string, string> = { BELOW: "Approaching", ON: "Meeting", ABOVE: "Exceeding" };

/** 📝 Teacher-made Review: ① template ② upload ③ check each lesson's skill ④ create → opens in the Review Builder. */
export function TeacherMadeUpload({ grades }: { grades: { level: number; name: string }[] }) {
  const t = useT();
  const router = useRouter();
  const [busy, start] = useTransition();
  const [grade, setGrade] = useState<number>(grades[0]?.level ?? 0);
  const [title, setTitle] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [a, setA] = useState<TmAnalysis | null>(null);
  const [skillFor, setSkillFor] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  // 📄 PDF: the AI chose the answers — the teacher must check them before creating
  const [checked, setChecked] = useState(false);
  const isPdf = Boolean(file && /\.pdf$/i.test(file.name));
  const setCorrect = (row: number, k: number) => setA((p) => (p ? { ...p, rows: p.rows.map((r) => (r.row === row ? { ...r, correct: k, unsure: false } : r)) } : p));
  const dropRow = (row: number) => setA((p) => (p ? { ...p, rows: p.rows.filter((r) => r.row !== row) } : p));

  const analyze = () => start(async () => {
    setMsg(null); setA(null); setChecked(false);
    if (!file) { setMsg({ ok: false, text: t("Choose a file.") }); return; }
    const buf = new Uint8Array(await file.arrayBuffer());
    let bin = ""; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    const r = await teacherMadeAnalyzeAction(grade, file.name, btoa(bin));
    if (!r.ok) { setMsg({ ok: false, text: r.message }); return; }
    setA(r.value);
    setSkillFor(Object.fromEntries(r.value.groups.map((g) => [g.key, g.suggestedSkillId])));
    if (!title) setTitle(file.name.replace(/\.(xlsx|csv)$/i, "").slice(0, 120));
  });

  const create = () => start(async () => {
    if (!a) return;
    setMsg(null);
    const r = await teacherMadeCreateAction({ grade: a.grade, title, rows: a.rows, skillFor, passages: a.passages ?? [] });
    if (!r.ok) { setMsg({ ok: false, text: r.message }); return; }
    router.push(`/teacher/review-builder?grade=${r.value.grade}&rev=${encodeURIComponent(r.value.rev)}`);
  });

  const unmatched = a ? a.groups.filter((g) => !skillFor[g.key]).length : 0;
  return (
    <div className="space-y-4">
      <section className="rounded-2xl bg-white p-4 ring-1 ring-slate-200">
        <h2 className="font-semibold text-slate-900">① {t("Download the template")}</h2>
        <p className="mt-1 text-sm text-slate-600">{t("Fill one question per row: lesson, skill, level, the question, the choices and the correct answer. The Skills sheet lists this grade's skills.")}</p>
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <label className="text-sm font-semibold text-slate-700">{t("Grade")}
            <select value={grade} onChange={(e) => { setGrade(Number(e.target.value)); setA(null); }} className={`${field} w-48`}>
              {grades.map((g) => <option key={g.level} value={g.level}>{g.name}</option>)}
            </select>
          </label>
          <a href={`/api/teacher-made/template?grade=${grade}`} className={btn} download>⬇️ {t("Download the template")}</a>
        </div>
      </section>

      <section className="rounded-2xl bg-white p-4 ring-1 ring-slate-200">
        <h2 className="font-semibold text-slate-900">② {t("Upload your file")}</h2>
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <label className="text-sm font-semibold text-slate-700">{t("Excel, CSV or PDF file")}
            <input type="file" accept=".xlsx,.csv,.pdf" className={`${field} w-72`} onChange={(e) => { setFile(e.target.files?.[0] ?? null); setA(null); }} />
          </label>
          <button type="button" className={main} disabled={busy || !file || !grade} onClick={analyze}>{busy && !a ? (isPdf ? t("Reading the PDF with AI…") : t("Reading…")) : t("Upload and check")}</button>
        </div>
        <p className="mt-2 text-xs text-slate-500">📄 {t("A PDF (a study guide or a worksheet) is read by the AI: multiple choice, fill in the gaps and true/false become interactive questions; writing questions are left out. Reading a long PDF takes 1–3 minutes.")}</p>
      </section>

      {msg && <p role={msg.ok ? "status" : "alert"} className={`rounded-xl px-4 py-2 text-sm ${msg.ok ? "bg-teal-50 text-teal-900" : "bg-red-50 text-red-800"}`}>{msg.text}</p>}

      {a && (
        <section className="space-y-3 rounded-2xl bg-white p-4 ring-1 ring-slate-200">
          <h2 className="font-semibold text-slate-900">③ {t("Check and create")}</h2>
          <div className="flex flex-wrap gap-2 text-sm">
            <span className="rounded-full bg-teal-50 px-3 py-1 font-semibold text-teal-900 ring-1 ring-teal-200">✓ {t("{n} questions ready", { n: a.rows.length })}</span>
            {a.errors.length > 0 && <span className="rounded-full bg-red-50 px-3 py-1 font-semibold text-red-800 ring-1 ring-red-200">✕ {t("{n} rows with a problem", { n: a.errors.length })}</span>}
            {(a.openSkipped ?? 0) > 0 && <span className="rounded-full bg-slate-50 px-3 py-1 text-slate-600 ring-1 ring-slate-200">{t("{n} writing questions left out", { n: a.openSkipped ?? 0 })}</span>}
            {a.fromPdf && a.rows.some((r) => r.unsure) && <span className="rounded-full bg-amber-50 px-3 py-1 font-semibold text-amber-900 ring-1 ring-amber-200">⚠ {t("{n} answers the AI is not sure of", { n: a.rows.filter((r) => r.unsure).length })}</span>}
            {a.examplesSkipped > 0 && <span className="rounded-full bg-slate-50 px-3 py-1 text-slate-600 ring-1 ring-slate-200">{t("{n} example rows skipped", { n: a.examplesSkipped })}</span>}
          </div>
          {a.errors.length > 0 && (
            <details open={a.rows.length === 0} className="rounded-xl bg-red-50 p-3 text-sm text-red-900 ring-1 ring-red-200">
              <summary className="cursor-pointer font-semibold">{t("Rows that will not be added — fix them in the file and upload again")}</summary>
              <ul className="mt-2 space-y-1">{a.errors.map((e, i) => <li key={i}>{t("Row {n}", { n: e.row })}: {e.message}</li>)}</ul>
            </details>
          )}
          {a.rows.length > 0 && (
            <>
              {a.newSkills
                ? <p className="rounded-xl bg-violet-50 px-4 py-2 text-sm text-violet-950 ring-1 ring-violet-200">🆕 {t("This grade has no skills on the platform yet, so the skills written in your file become this grade's skills when you create the Review.")}</p>
                : <p className="text-sm text-slate-700">{t("Each lesson goes under a skill of the grade. Check the skill the platform chose, or pick another one.")}</p>}
              <ul className="divide-y divide-slate-100 rounded-xl ring-1 ring-slate-200">
                {a.groups.map((g) => (
                  <li key={g.key} className="flex flex-wrap items-center gap-3 p-3">
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold text-brand-navy" dir="ltr">📝 {g.lesson}</p>
                      <p className="text-xs text-slate-500">
                        {t("{n} questions", { n: g.rows })}
                        {g.skillText && <> · <span dir="ltr">{t("Skill in the file:")} {g.skillText}</span></>}
                        {" · "}{g.matched === "new" ? <span className="text-violet-700">🆕 {t("new skill of this grade")}</span> : g.matched === "exact" ? <span className="text-teal-700">✓ {t("found")}</span> : g.matched === "close" ? <span className="text-amber-700">≈ {t("closest skill — please check")}</span> : <span className="text-red-700">{t("no close skill — choose one")}</span>}
                      </p>
                    </div>
                    {g.matched === "new" ? <span className="rounded-lg bg-violet-50 px-2 py-1.5 text-sm text-violet-900 ring-1 ring-violet-200" dir="ltr">🆕 {g.newSkillName}</span> : <select value={skillFor[g.key] ?? ""} onChange={(e) => setSkillFor((p) => ({ ...p, [g.key]: e.target.value }))} className="w-80 max-w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm" dir="ltr">
                      <option value="">{t("— Not sure: the admin will choose —")}</option>
                      {a.skills.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}
                    </select>}
                  </li>
                ))}
              </ul>
              {a.fromPdf && (
                <p className="rounded-xl bg-amber-50 px-4 py-2 text-sm text-amber-950 ring-1 ring-amber-200">
                  ⚠ {t("The PDF has no answer key, so the AI chose each correct answer (✓). Check every question below — press a choice to make it the correct one, or ✕ to leave a question out. The ones the AI is not sure of are marked in orange.")}
                </p>
              )}
              <details open={Boolean(a.fromPdf)} className="rounded-xl p-3 text-sm ring-1 ring-slate-200">
                <summary className="cursor-pointer font-semibold text-slate-700">👁 {t("See the questions")}</summary>
                <ol className="mt-2 space-y-2">
                  {a.rows.map((r) => (
                    <li key={r.row} className={`rounded-lg p-2 ${r.unsure ? "bg-amber-50 ring-1 ring-amber-300" : "bg-slate-50"}`} dir="ltr">
                      <div className="flex items-start gap-2">
                        <p className="min-w-0 flex-1 text-xs text-slate-500">{r.lesson} · {t(LV[r.level])}{r.passageTitle ? ` · 📖 ${r.passageTitle}` : ""}{r.unsure ? " · ⚠" : ""}</p>
                        {a.fromPdf && <button type="button" className="rounded-full px-1.5 text-xs text-slate-500 hover:bg-red-50 hover:text-red-700" aria-label={t("Leave this question out")} onClick={() => dropRow(r.row)}>✕</button>}
                      </div>
                      <p className="font-medium text-slate-900">{r.stem}</p>
                      <p className="mt-1 flex flex-wrap gap-1.5 text-slate-700">
                        {r.options.map((o, i) => a.fromPdf
                          ? <button key={i} type="button" onClick={() => setCorrect(r.row, i)} className={`rounded-lg px-2 py-0.5 ring-1 ${i === r.correct ? "bg-teal-50 font-semibold text-teal-800 ring-teal-400" : "ring-slate-200 hover:ring-teal-300"}`}>{"ABCDEF"[i]}. {o}{i === r.correct ? " ✓" : ""}</button>
                          : <span key={i} className={`me-3 ${i === r.correct ? "font-semibold text-teal-700" : ""}`}>{"ABCDEF"[i]}. {o}{i === r.correct ? " ✓" : ""}</span>)}
                      </p>
                    </li>
                  ))}
                </ol>
              </details>
              {a.fromPdf && (
                <label className="flex items-center gap-2 text-sm font-semibold text-slate-800">
                  <input type="checkbox" className="h-4 w-4" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
                  {t("I checked the correct answers")}
                </label>
              )}
              <div className="flex flex-wrap items-end gap-3">
                <label className="text-sm font-semibold text-slate-700">{t("Name of the Review")}
                  <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} className={`${field} w-80`} />
                </label>
                <button type="button" className={main} disabled={busy || !a.rows.length || (Boolean(a.fromPdf) && !checked)} onClick={create}>
                  {busy ? t("Creating…") : t("Create the Review ({n} questions)", { n: a.rows.length })}
                </button>
              </div>
              {unmatched > 0 && !a.newSkills && <p className="text-xs text-amber-800">{t("{n} lessons have no skill yet: they are kept under the grade's \"not classified\" skill until the admin chooses one.", { n: unmatched })}</p>}
              <p className="text-xs text-slate-500">{t("Your questions work for your students right away. They join the shared question bank once the school admin approves them.")}</p>
            </>
          )}
        </section>
      )}
    </div>
  );
}
