import Link from "next/link";
import { AppShell } from "@/components/app-shell";
import { EmptyState } from "@/components/ui-kit";
import { getActor, repo, requireActor } from "@/server/auth/next";
import { getT } from "@/i18n/server";
import { maybeRunDaily } from "@/server/insights/daily";
import { scanAlerts } from "@/server/insights/alerts";
import { weeklyTeacherDigests } from "@/server/insights/weekly-digest";
import { runAfterResponse } from "@/server/lib/after-response";
import { teacherHomeData } from "@/server/teacher/home";
import { AddStudentButton, SkillFinder } from "@/components/teacher/home-widgets";
import { ShortcutRow } from "@/components/teacher/home-shortcuts";
import { AssignHostAll } from "./assign-host-all";
import { teacherHomeSummary, type TeacherHomeSummary } from "@/server/teacher/needs-attention";
import { excellingStudentCount } from "@/server/plans/perf-suggest";
import { urgentCount } from "@/server/insights/early-warning";
import { teacherWeekInReview } from "@/server/insights/week-in-review";
import { canSeeNafsCached } from "@/server/teacher/nafs-access";
import { writingToGrade } from "@/server/writing/locked";
import { LineIcon, type LineIconName } from "@/components/ui/line-icon";
import { StarGlyph } from "@/components/skills/skill-star";
import { NeedsAttentionList } from "@/components/teacher/needs-attention-list";
import { noticeSeen, STARS_NOTICE } from "@/server/skills/notices";
import { dismissStarsNoticeAction } from "./stars-notice-actions";

export const metadata = { title: "Teacher Home" };

/** Needs attention rows shown before "Show all (N)". */

/**
 * 🏠 Teacher Home (owner r67), top to bottom: a row of SMALL shortcuts to the most used tools (My classes, Assign,
 * Students' My Work, Reports, Early warning, MAP, Learn, NAFS for Grade 6 teachers, Assigned — one line, ‹ › when it
 * does not fit) → Needs attention (compact one-line rows: name · grade · reason · small button; 5 shown, "Show all (N)"
 * opens the rest in a scrolling box) → Find a skill and assign it → the numbers at a glance. Data:
 * src/server/teacher/needs-attention.ts and home.ts (own classes only, bounded); nothing waits for the background jobs.
 * Needs attention links: a stuck student → Create Plan (the skills filled in); no practice → the student's profile,
 * which opens on "No practice yet — assign a skill" with an Assign button; "+N more" → the profile's skills.
 */
export default async function TeacherHome({ searchParams }: { searchParams?: Promise<{ classId?: string }> }) {
  const actor = await requireActor({ roles: ["TEACHER", "SCHOOL_ADMIN", "SUPER_ADMIN"] });
  const sp = (await searchParams) ?? {};
  // the daily learning job, the student-alert scan and the weekly teacher reminder: AFTER the response (the page
  // never waits for them), at most once a day / every 3 hours / once a week — as on the admin home
  const schoolId = actor.schoolId;
  if (schoolId) runAfterResponse("teacher.daily", async () => {
    await maybeRunDaily(repo, schoolId).catch(() => false);
    await scanAlerts(repo, schoolId).catch(() => 0);
    await weeklyTeacherDigests(repo, schoolId).catch(() => 0);
  });
  const me = (await getActor())!.user;
  // the NAFS shortcut: the same request-cached answer the menu uses (no extra read)
  const nafsP = canSeeNafsCached(repo, actor).catch(() => false);
  const [{ t }, h, sum, toGrade, seen, wk, urgent] = await Promise.all([
    getT(),
    teacherHomeData(repo, actor, sp.classId ?? null).catch(() => teacherHomeData(repo, actor, null)),
    teacherHomeSummary(repo, actor).catch(() => ({ students: 0, workThisWeek: 0, needsAttention: 0, list: [] as TeacherHomeSummary["list"] })),
    writingToGrade(repo, actor).catch(() => 0),
    noticeSeen(repo, actor.userId, STARS_NOTICE),
    teacherWeekInReview(repo, actor).catch(() => ({ questions: 0, minutes: 0, skills: 0 })),
    urgentCount(repo, actor).catch(() => 0),
  ]);
  const nafs = await nafsP;
  const k = h.klass;
  // Enrichment opportunities (students with ≥1 excelling skill, the positive counterpart of "Needs attention")
  const enriching = k ? await excellingStudentCount(repo, actor, k.id).catch(() => 0) : 0;
  const gradeOf = new Map(h.classes.map((c) => [c.id, c.grade]));
  const shortcuts: { href: string; label: string; line: LineIconName }[] = [
    { href: "/teacher/students", label: "My classes", line: "users" },
    { href: "#find-skill", label: "Assign", line: "plus" },
    { href: "/teacher/progress", label: "Students' My Work", line: "work" },
    { href: "/teacher/reports", label: "Reports", line: "chart" },
    { href: "/teacher/reports/early-warning", label: "Early warning", line: "alert" },
    { href: `/teacher/plans?${new URLSearchParams([["kind", "ENRICHMENT"], ...(k ? [["classId", k.id]] : [])])}`, label: "Enrichment", line: "sparkle" },
    { href: "/teacher/map-center", label: "MAP", line: "target" },
    { href: "/teacher/learn", label: "Learn", line: "learn" },
    ...(nafs ? [{ href: "/teacher/nafs", label: "NAFS", line: "flag" as LineIconName }] : []),
    { href: "/teacher/teacher-made", label: "Teacher-made Review", line: "file" },
    { href: "/teacher/assigned", label: "Assigned", line: "inbox" },
    { href: "/teacher/class-signin", label: "Class sign-in", line: "qr" },
  ];
  const cards: { label: string; value: number; line: LineIconName; alert?: boolean; href?: string }[] = [
    { label: "My students", value: sum.students, line: "users" },
    { label: "Work sent this week", value: sum.workThisWeek, line: "send" },
    { label: "Needs attention", value: sum.needsAttention, line: "alert", alert: sum.needsAttention > 0, href: "#needs-attention" },
    { label: "Early warning", value: urgent, line: "alert", alert: urgent > 0, href: "/teacher/reports/early-warning" },
    { label: "Enrichment opportunities", value: enriching, line: "sparkle", href: `/teacher/plans?${new URLSearchParams([["kind", "ENRICHMENT"], ...(k ? [["classId", k.id]] : [])])}` },
    { label: "Writing to grade", value: toGrade, line: "pen" },
  ];
  // 📋 one-line daily summary (audit r94-follow-up): numbers already on this page, in one sentence — no new
  // tracking. "Work sent this week" is the closest already-computed completions-style number on this page; the
  // sentence says "this week" (not "today") so it stays honest about what it's counting.
  const dailySummary = t("This week: {sent} items sent, {attn} student(s) need attention, {enrich} ready for enrichment.", { sent: sum.workThisWeek, attn: sum.needsAttention, enrich: enriching });
  const small = "inline-flex h-7 shrink-0 items-center rounded-md bg-white px-2.5 text-xs font-semibold text-brand-navy ring-1 ring-slate-300 hover:ring-brand-teal";
  return (
    <AppShell name={String(me.displayName)}>
      <header className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-muted">{t("Hello, {name}", { name: String(me.displayName) })}</p>
          <h1 className="text-2xl text-ink">{t("Home")}{k && <span className="ms-2 text-sm font-normal text-muted"><bdi>{k.name}</bdi> · {t("Grade {n}", { n: k.grade })}</span>}</h1>
        </div>
        {k && <div className="w-full sm:w-44"><AddStudentButton classId={k.id} className={k.name} classes={h.classes} /></div>}
      </header>

      {/* 🩹 Nov 2026 (owner: "a teacher of two classes saw only one on Home"): every class of the teacher, one tap away —
         the class shown below (Assign, Find a skill, Enrichment) is the chosen one; the numbers and Needs attention
         cover all of them */}
      {h.classes.length > 1 && (
        <nav aria-label={t("My classes")} className="mb-3 flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold text-ink-2">{t("My classes")}:</span>
          {h.classes.map((c) => (
            <Link key={c.id} prefetch={false} href={`/teacher?classId=${encodeURIComponent(c.id)}`} aria-current={k?.id === c.id ? "page" : undefined}
              className={`inline-flex h-9 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold ring-1 ${k?.id === c.id ? "bg-brand-navy text-white ring-brand-navy" : "bg-surface text-ink ring-line hover:ring-brand-teal"}`}>
              <bdi>{c.name}</bdi><span className={`text-xs font-normal ${k?.id === c.id ? "text-white/80" : "text-muted"}`}>· {t("Grade {n}", { n: c.grade })} · {t("{n} students", { n: c.students })}</span>
            </Link>
          ))}
          {k && <Link prefetch={false} href={`/teacher/classes/${encodeURIComponent(k.id)}`} className="text-sm font-semibold text-brand-teal hover:underline">{t("Open class page")} →</Link>}
        </nav>
      )}

      <p className="mb-3 text-sm text-ink-2">{dailySummary}</p>

      {/* the most used tools: small icon + label shortcuts, one line (‹ › when they do not fit) */}
      <ShortcutRow label={t("Shortcuts")} prev={t("Previous")} next={t("Next")}>
        {shortcuts.map((x) => (
          <Link key={x.href} prefetch={false} href={x.href} className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-surface px-3 text-sm font-semibold text-ink ring-1 ring-line hover:ring-brand-teal">
            <span aria-hidden="true" className="text-muted"><LineIcon name={x.line} className="h-4 w-4" /></span>{t(x.label)}
          </Link>
        ))}
      </ShortcutRow>

      {!seen && (
        <section data-testid="stars-notice" aria-label={t("New: skill stars")} className="mt-4 flex flex-wrap items-center gap-3 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-950 ring-1 ring-amber-200">
          <span className="inline-flex items-center gap-1"><StarGlyph status="NOT_STARTED" /><StarGlyph status="IN_PROGRESS" /><StarGlyph status="MASTERED" /><StarGlyph status="NEXT_LEVEL" /><StarGlyph status="NEEDS_REVIEW" /></span>
          <p className="min-w-0 flex-1"><b>{t("New: skill stars")}</b> — {t("every skill now has ONE status for each student, the same on every page. A star needs 30+ questions with mastery; tests never change it.")}</p>
          <Link prefetch={false} href="/guide/skill-stars" className={small}>{t("Skill stars guide")}</Link>
          <form action={dismissStarsNoticeAction}><button className={small}>{t("Got it")}</button></form>
        </section>
      )}

      <section id="needs-attention" aria-labelledby="na-h" className="mt-4 rounded-xl bg-surface shadow-card ring-1 ring-line">
        <h2 id="na-h" className="flex items-center gap-2 border-b border-line px-3 py-2 text-base font-semibold text-ink">
          <LineIcon name="alert" className="h-4 w-4 text-rose-600" />{t("Needs attention")}
          {sum.list.length > 0 && <span className="rounded-full bg-rose-50 px-1.5 text-xs font-semibold tabular-nums text-rose-700 ring-1 ring-rose-200" dir="ltr">{sum.list.length}</span>}
          <span className="ms-auto hidden text-xs font-normal text-muted sm:inline">{t("No practice for 7 days or more · stuck on a skill · ◐ no progress for 7 days · 50 questions without mastery · new 🔄.")}</span>
        </h2>
        <NeedsAttentionList list={sum.list} gradeOf={gradeOf} />
      </section>

      {/* Week in Review (new): 3 headline numbers for the class, this rolling week — same window as the "Work sent
         this week" tile below. One slim card, no links or buttons, so it stays out of the way. */}
      <section aria-label={t("This week, your class")} className="mt-4 rounded-xl bg-surface px-3 py-2 shadow-card ring-1 ring-line">
        <h2 className="mb-1 flex items-center gap-2 text-sm font-semibold text-ink"><LineIcon name="growth" className="h-4 w-4 text-muted" />{t("This week, your class")}</h2>
        <div className="grid grid-cols-3 gap-2 text-center" dir="ltr">
          <div><span className="block font-display text-lg leading-none tabular-nums text-ink">{wk.questions}</span><span className="block text-xs text-ink-2">{t("Questions answered")}</span></div>
          <div><span className="block font-display text-lg leading-none tabular-nums text-ink">{wk.minutes}</span><span className="block text-xs text-ink-2">{t("Minutes practised")}</span></div>
          <div><span className="block font-display text-lg leading-none tabular-nums text-ink">{wk.skills}</span><span className="block text-xs text-ink-2">{t("Skills practised")}</span></div>
        </div>
      </section>

      {k && <div id="find-skill" className="mt-4 scroll-mt-20"><SkillFinder classGrade={k.grade} noCurriculum={h.noCurriculum ? h.noCurriculumMessage : null} canAssign={actor.role === "TEACHER"} /></div>}
      {k && <AssignHostAll classId={k.id} className={k.name} students={h.students} />}
      {!k && <div className="mt-4"><EmptyState icon="🏫" title="No students in this class yet" text="Ask the school admin to add your class." action={{ href: "/guide", label: "Help" }} /></div>}

      <section aria-label={t("At a glance")} className="mt-4 grid grid-cols-2 gap-2 lg:grid-cols-4">
        {cards.map((c) => {
          const body = (
            <>
              <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg ring-1 ${c.alert ? "bg-rose-50 text-rose-700 ring-rose-200" : "bg-surface-2 text-ink-2 ring-line"}`}><LineIcon name={c.line} className="h-4 w-4" /></span>
              <span className="min-w-0">
                <span dir="ltr" className={`block font-display text-xl leading-none tabular-nums ${c.alert ? "text-rose-700" : "text-ink"}`}>{c.value}</span>
                <span className="block truncate text-xs font-medium text-ink-2">{t(c.label)}</span>
              </span>
            </>
          );
          // the numbers are not links to pages (the shortcuts and the menu have them); "Needs attention" jumps to its list
          return c.href
            ? <Link key={c.label} prefetch={false} href={c.href} className={`flex items-center gap-2.5 rounded-xl bg-surface px-3 py-2 shadow-card ring-1 ${c.alert ? "ring-rose-200 hover:ring-rose-300" : "ring-line hover:ring-brand-teal"}`}>{body}</Link>
            : <div key={c.label} className="flex items-center gap-2.5 rounded-xl bg-surface px-3 py-2 shadow-card ring-1 ring-line">{body}</div>;
        })}
      </section>
    </AppShell>
  );
}
