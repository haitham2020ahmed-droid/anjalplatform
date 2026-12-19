"use server";
import { repo, requireActor } from "@/server/auth/next";
import { ForbiddenError } from "@/server/auth/rbac";
import { ValidationError } from "@/server/curriculum-admin";
import { analyzeTeacherMade, createTeacherMade, type TmAnalysis, type TmCreateInput } from "@/server/curriculum-map/teacher-made";

type Out<T> = { ok: true; value: T } | { ok: false; message: string };
const known = (e: unknown) => e instanceof ValidationError || e instanceof ForbiddenError;
async function run<T>(fn: () => Promise<T>): Promise<Out<T>> {
  try { return { ok: true, value: await fn() }; } catch (e) { if (known(e)) return { ok: false, message: (e as Error).message }; throw e; }
}
const TEACHER = { roles: ["TEACHER" as const], permission: "assignments:create" as const };

/** 📝 Step 1: read the teacher's file (base64) — valid rows, problems by row, each lesson's suggested skill. */
export async function teacherMadeAnalyzeAction(grade: number, fileName: string, base64: string): Promise<Out<TmAnalysis>> {
  const actor = await requireActor(TEACHER);
  return run(() => analyzeTeacherMade(repo, actor, Number(grade), new Uint8Array(Buffer.from(String(base64 ?? ""), "base64")), String(fileName ?? "")));
}

/** 📝 Step 2: make the questions and the Review; the page then opens it in the Review Builder. */
export async function teacherMadeCreateAction(input: TmCreateInput): Promise<Out<{ grade: number; rev: string; questions: number }>> {
  const actor = await requireActor(TEACHER);
  return run(() => createTeacherMade(repo, actor, input, new Date()));
}
