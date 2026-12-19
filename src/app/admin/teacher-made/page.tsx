import { AppShell } from "@/components/app-shell";
import { PageHeader } from "@/components/page-header";
import { getActor, repo, requireActor } from "@/server/auth/next";
import { teacherMadeWaiting } from "@/server/curriculum-map/teacher-made";
import { TeacherMadeWaitingList } from "@/components/admin/teacher-made-waiting";
import { getT } from "@/i18n/server";

export const metadata = { title: "Teacher-made questions" };

/** 📝 Teacher-made questions waiting to join the shared question bank (src/server/curriculum-map/teacher-made.ts). */
export default async function TeacherMadeWaitingPage() {
  const actor = await requireActor({ roles: ["SCHOOL_ADMIN", "SUPER_ADMIN"] });
  const me = (await getActor())!.user;
  const { t } = await getT();
  const rows = await teacherMadeWaiting(repo, actor);
  return (
    <AppShell name={String(me.displayName)}>
      <PageHeader back={{ href: "/admin/questions", label: "Questions" }} icon="📝" title={t("Teacher-made questions")}
        subtitle={t("Questions teachers uploaded in a Teacher-made Review. They already work for that teacher's students. Approve them to add them to the shared question bank.")} />
      <TeacherMadeWaitingList initial={rows} />
    </AppShell>
  );
}
