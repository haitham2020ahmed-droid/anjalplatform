import { NextResponse } from "next/server";
import { apiActor, repo } from "@/server/auth/next";
import { gradeSkills, teacherMadeTemplateXlsx } from "@/server/curriculum-map/teacher-made";

export const runtime = "nodejs";

/** 📝 The Teacher-made Review template (?grade=5): Questions, this grade's Skills, Instructions. Teachers only. */
export async function GET(req: Request) {
  const actor = await apiActor();
  if (!actor || actor.role !== "TEACHER") return new NextResponse("Forbidden", { status: 403 });
  const grade = Math.trunc(Number(new URL(req.url).searchParams.get("grade")));
  if (!(grade >= 1)) return NextResponse.json({ error: "Choose a grade." }, { status: 400 });
  let skills: { id: string; name: string }[] = [];
  try { skills = await gradeSkills(repo, actor, grade); } catch { return NextResponse.json({ error: "That grade is not set up." }, { status: 404 }); }
  return new NextResponse(Buffer.from(teacherMadeTemplateXlsx(grade, skills)), {
    headers: { "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store", "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Content-Disposition": `attachment; filename="teacher-made-review-grade-${grade}.xlsx"` },
  });
}
