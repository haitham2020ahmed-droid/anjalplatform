import { AppShell } from "@/components/app-shell";
import { PageHeader } from "@/components/page-header";
import { getActor, repo, requireActor } from "@/server/auth/next";
import { reviewGradeChoices } from "@/server/curriculum-map/review-control";
import { TeacherMadeUpload } from "@/components/curriculum-map/teacher-made-upload";
import { getT } from "@/i18n/server";

export const metadata = { title: "Teacher-made Review" };

/**
 * 📝 Teacher-made Review (Dec 2026): the teacher downloads the template, fills it with their own questions, uploads
 * it, checks each lesson's skill, and gets an interactive Review like the Review Builder's
 * (src/server/curriculum-map/teacher-made.ts).
 */
export default async function TeacherMadePage() {
  const actor = await requireActor({ roles: ["TEACHER"], permission: "assignments:create" });
  const me = (await getActor())!.user;
  const { t } = await getT();
  const grades = await reviewGradeChoices(repo, actor);
  return (
    <AppShell name={String(me.displayName)}>
      <PageHeader back={{ href: "/teacher", label: "Home" }} icon="📝" title={t("Teacher-made Review")}
        subtitle={t("Upload your own questions in the template: they become an interactive Review for your students, and join the question bank once the admin approves them.")} />
      <TeacherMadeUpload grades={grades} />
    </AppShell>
  );
}
