"use client";
import { useState, useTransition } from "react";
import { useT } from "@/i18n/client";
import type { WaitingQuestion } from "@/server/curriculum-map/teacher-made";
import { teacherMadeDecideAction } from "@/app/admin/teacher-made/actions";

const LV: Record<string, string> = { BELOW: "Approaching", ON: "Meeting", ABOVE: "Exceeding" };

/** 📝 The admin's list of teacher-made questions waiting for the shared bank: tick, then Approve or Keep private. */
export function TeacherMadeWaitingList({ initial }: { initial: WaitingQuestion[] }) {
  const t = useT();
  const [rows, setRows] = useState(initial);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, start] = useTransition();
  const decide = (ids: string[], decision: "APPROVE" | "KEEP_PRIVATE") => start(async () => {
    setMsg(null);
    const r = await teacherMadeDecideAction(ids, decision);
    if (!r.ok) { setMsg({ ok: false, text: r.message }); return; }
    setRows(r.value); setPicked(new Set());
    setMsg({ ok: true, text: decision === "APPROVE" ? t("Added to the question bank ✓ ({n})", { n: ids.length }) : t("Kept private to the teacher ✓ ({n})", { n: ids.length }) });
  });
  if (!rows.length) return (
    <>
      {msg && <p role="status" className="mb-3 rounded-xl bg-teal-50 px-4 py-2 text-sm text-teal-900">{msg.text}</p>}
      <p className="rounded-xl bg-white p-6 text-center text-slate-600 ring-1 ring-slate-200">{t("No teacher-made questions are waiting.")}</p>
    </>
  );
  // grouped by teacher + Review
  const groups = new Map<string, WaitingQuestion[]>();
  for (const q of rows) { const k = `${q.teacher} · ${q.reviewTitle}`; if (!groups.has(k)) groups.set(k, []); groups.get(k)!.push(q); }
  const all = rows.map((q) => q.id);
  const sel = [...picked];
  return (
    <div className="space-y-3">
      <div className="sticky top-2 z-10 flex flex-wrap items-center gap-2 rounded-xl bg-white/95 p-3 shadow-sm ring-1 ring-slate-200">
        <label className="flex items-center gap-2 text-sm font-semibold text-slate-700">
          <input type="checkbox" className="h-4 w-4" checked={picked.size === all.length} onChange={() => setPicked(picked.size === all.length ? new Set() : new Set(all))} />
          {t("Select all ({n})", { n: all.length })}
        </label>
        <button type="button" className="rounded-full bg-teal-700 px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50" disabled={busy || !sel.length} onClick={() => decide(sel, "APPROVE")}>✓ {t("Approve to the bank ({n})", { n: sel.length })}</button>
        <button type="button" className="rounded-full px-3 py-1.5 text-sm font-semibold text-slate-700 ring-1 ring-slate-300 disabled:opacity-50" disabled={busy || !sel.length} onClick={() => decide(sel, "KEEP_PRIVATE")}>🔒 {t("Keep private ({n})", { n: sel.length })}</button>
        {msg && <span role={msg.ok ? "status" : "alert"} className={`ms-auto text-sm ${msg.ok ? "text-teal-800" : "text-red-700"}`}>{msg.text}</span>}
      </div>
      {[...groups].map(([k, list]) => (
        <section key={k} className="rounded-2xl bg-white p-3 ring-1 ring-slate-200">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="min-w-0 flex-1 font-semibold text-brand-navy">📝 {k}</h2>
            <button type="button" className="rounded-full px-2 py-1 text-xs font-semibold text-teal-800 ring-1 ring-teal-300 disabled:opacity-50" disabled={busy} onClick={() => decide(list.map((q) => q.id), "APPROVE")}>✓ {t("Approve all {n}", { n: list.length })}</button>
          </div>
          <ol className="mt-2 space-y-2">
            {list.map((q) => (
              <li key={q.id} className="flex gap-2 rounded-lg bg-slate-50 p-2 text-sm">
                <input type="checkbox" className="mt-1 h-4 w-4" checked={picked.has(q.id)} aria-label={t("Select")}
                  onChange={() => setPicked((p) => { const n = new Set(p); if (n.has(q.id)) n.delete(q.id); else n.add(q.id); return n; })} />
                <div className="min-w-0 flex-1" dir="ltr">
                  <p className="text-xs text-slate-500">{q.lesson} · {t(LV[q.level])} · {q.skill}</p>
                  <p className="font-medium text-slate-900">{q.stem}</p>
                  <p className="text-slate-700">{q.options.map((o, i) => <span key={i} className={`me-3 ${o.correct ? "font-semibold text-teal-700" : ""}`}>{"ABCDEF"[i]}. {o.text}{o.correct ? " ✓" : ""}</span>)}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}
