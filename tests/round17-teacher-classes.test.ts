/**
 * 🩹 Round 17 (owner, 21 Nov 2026): a teacher of two classes sees both on Home, adds a student to either one, and
 * moves a student from one of their classes to another. FAKE data only.
 */
import { before, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { SqliteRepo } from "../scripts/db/sqlite-repo";
import { resolveActor } from "../src/server/auth/actor";
import type { Actor } from "../src/server/auth/rbac";
import { seedTestEnvironment } from "../src/server/seeding/test-env";
import { teacherRoster } from "../src/server/teacher/assign";
import { teacherHomeData } from "../src/server/teacher/home";
import { addClassStudent } from "../src/server/teacher/class-accounts";
import { MOVE_OTHER_GRADE_MESSAGE, moveTargets, moveToClass } from "../src/server/teacher/class-students";
import { demoDatabase } from "./helpers/db";

describe("🩹 round 17: a teacher with two classes", () => {
  let repo: SqliteRepo; let t1: Actor; let t2: Actor; let t3: Actor; let admin: Actor;
  let a: string; let b: string; let c: string; // a, b: Grade 4 (both taught by t1 after setup); c: Grade 5 (t1 too)
  before(async () => {
    ({ repo } = await demoDatabase());
    await seedTestEnvironment(repo, { root: process.cwd(), passwordHash: "x".repeat(60), practice: "none" });
    const who = async (u: string) => resolveActor(repo, (await repo.findUnique("User", { username: u }))!);
    [t1, t2, t3, admin] = await Promise.all(["test.teacher.1", "test.teacher.2", "test.teacher.3", "test.admin"].map(who));
    a = (await teacherRoster(repo, t1))[0].id; b = (await teacherRoster(repo, t2))[0].id; c = (await teacherRoster(repo, t3))[0].id;
    const me = (await repo.findUnique("Teacher", { userId: t1.userId }))!;
    for (const id of [b, c]) await repo.create("ClassTeacher", { classId: id, teacherId: me.id });
    const g = async (id: string) => Number((await repo.findUnique("Grade", { id: (await repo.findUnique("Class", { id }))!.gradeId }))!.level);
    assert.equal(await g(a), await g(b), "a and b: same grade");
    assert.notEqual(await g(a), await g(c), "c: another grade");
  });

  test("Home lists every class of the teacher, and ?classId picks the one shown", async () => {
    const h = await teacherHomeData(repo, t1, null);
    assert.equal(h.classes.length, 3);
    assert.equal((await teacherHomeData(repo, t1, b)).klass!.id, b);
  });

  test("Add Student goes to the class chosen in the form", async () => {
    const r = await addClassStudent(repo, t1, { classId: b, username: "round17.newkid" });
    const st = (await repo.findUnique("Student", { userId: r.userId }))!;
    assert.equal((await repo.findMany("ClassMembership", { classId: b, studentId: st.id, leftAt: null })).length, 1);
  });

  test("move: own classes of the same grade only; the student's membership moves, history kept", async () => {
    assert.deepEqual((await moveTargets(repo, t1, a)).map((x) => x.id), [b], "teacher: same grade only");
    const sid = (await teacherRoster(repo, t1)).find((x) => x.id === a)!.students[0].id;
    const r = await moveToClass(repo, t1, { fromClassId: a, toClassId: b, studentId: sid });
    assert.equal(r.className.length > 0, true);
    assert.equal((await repo.findMany("ClassMembership", { classId: a, studentId: sid, leftAt: null })).length, 0, "left the old class");
    assert.equal((await repo.findMany("ClassMembership", { classId: b, studentId: sid, leftAt: null })).length, 1, "in the new class");
    assert.ok((await repo.findMany("ClassMembership", { classId: a, studentId: sid })).length === 1, "old membership kept (leftAt), not deleted");
    // back again (re-opens the old membership row)
    await moveToClass(repo, t1, { fromClassId: b, toClassId: a, studentId: sid });
    assert.equal((await repo.findMany("ClassMembership", { classId: a, studentId: sid, leftAt: null })).length, 1);
    // another grade: not for a teacher
    await assert.rejects(moveToClass(repo, t1, { fromClassId: a, toClassId: c, studentId: sid }), (e: Error) => e.message === MOVE_OTHER_GRADE_MESSAGE);
    // a class the teacher does not teach / a student not in the class
    await assert.rejects(moveToClass(repo, t2, { fromClassId: b, toClassId: a, studentId: sid }), /do not teach|not in your class/);
  });

  test("the school admin may move across grades (the student's grade changes)", async () => {
    assert.ok((await moveTargets(repo, admin, a)).some((x) => x.id === c));
    const sid = (await teacherRoster(repo, t1)).find((x) => x.id === a)!.students[1].id;
    await moveToClass(repo, admin, { fromClassId: a, toClassId: c, studentId: sid });
    const st = (await repo.findUnique("Student", { id: sid }))!;
    assert.equal(String(st.gradeId), String((await repo.findUnique("Class", { id: c }))!.gradeId));
  });
});
