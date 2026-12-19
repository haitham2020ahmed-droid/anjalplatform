"use server";
import { repo, requireActor } from "@/server/auth/next";
import { ForbiddenError } from "@/server/auth/rbac";
import { ValidationError } from "@/server/curriculum-admin";
import { decideTeacherMade, teacherMadeWaiting, type WaitingQuestion } from "@/server/curriculum-map/teacher-made";

type Out<T> = { ok: true; value: T } | { ok: false; message: string };
const known = (e: unknown) => e instanceof ValidationError || e instanceof ForbiddenError;
async function run<T>(fn: () => Promise<T>): Promise<Out<T>> {
  try { return { ok: true, value: await fn() }; } catch (e) { if (known(e)) return { ok: false, message: (e as Error).message }; throw e; }
}
const ADMIN = { roles: ["SCHOOL_ADMIN" as const, "SUPER_ADMIN" as const] };

/** 📝 Approve teacher-made questions into the shared bank, or keep them private to their teacher. */
export async function teacherMadeDecideAction(ids: string[], decision: "APPROVE" | "KEEP_PRIVATE"): Promise<Out<WaitingQuestion[]>> {
  const actor = await requireActor(ADMIN);
  return run(async () => { await decideTeacherMade(repo, actor, { ids, decision }, new Date()); return teacherMadeWaiting(repo, actor); });
}
