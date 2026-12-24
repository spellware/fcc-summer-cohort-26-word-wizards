import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";

import {
  getCurrentLearnerId,
  getSavedLessonProgress,
  isLessonId,
  recordLessonCompleted,
  recordLessonStarted,
} from "./lesson-progress";
import { createFakeDatabase, type FakeDatabase } from "./test-support";

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));

const ALICE = "11111111-1111-4111-8111-111111111111";
const BOB = "22222222-2222-4222-8222-222222222222";

let db: FakeDatabase;

function connect(database: FakeDatabase, signedInAs: string | null) {
  vi.mocked(createClient).mockResolvedValue(database.sessionClient(signedInAs) as never);
  vi.mocked(createServiceClient).mockReturnValue(database.serviceClient() as never);
}

beforeEach(() => {
  db = createFakeDatabase();
  connect(db, ALICE);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("isLessonId", () => {
  it.each(["animal-names", "drinks", "a1-b2"])("accepts %s", (id) => {
    expect(isLessonId(id)).toBe(true);
  });

  it.each([
    "",
    " ",
    "Animal-Names",
    "animal_names",
    "animal--names",
    "-animal",
    "animal-",
    "../x",
    "a,b",
    "a".repeat(101),
    5,
    null,
    undefined,
    {},
  ])("rejects %j", (id) => {
    expect(isLessonId(id)).toBe(false);
  });
});

describe("getCurrentLearnerId", () => {
  it("is the signed-in user's id from the session", async () => {
    expect(await getCurrentLearnerId()).toBe(ALICE);
  });

  it("is null when nobody is signed in", async () => {
    connect(db, null);

    expect(await getCurrentLearnerId()).toBeNull();
  });
});

describe("recordLessonStarted", () => {
  it("saves the lesson as in progress at 0%", async () => {
    expect(await recordLessonStarted(ALICE, "animal-sounds")).toBe(true);

    expect(db.progressFor(ALICE)).toMatchObject([
      { progress_percent: 0, slug: "animal-sounds", status: "in_progress", user_id: ALICE },
    ]);
    expect(db.progressFor(ALICE)[0]?.started_at).toEqual(expect.any(String));
  });

  it("does not create a second row when called again", async () => {
    await recordLessonStarted(ALICE, "animal-sounds");
    await recordLessonStarted(ALICE, "animal-sounds");

    expect(db.progressFor(ALICE)).toHaveLength(1);
  });

  it("never takes a completed lesson back", async () => {
    await recordLessonCompleted(ALICE, "animal-sounds");
    await recordLessonStarted(ALICE, "animal-sounds");

    expect(db.progressFor(ALICE)).toMatchObject([{ progress_percent: 100, status: "completed" }]);
  });

  it("keeps the time the lesson was first started", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-19T10:00:00Z") });
    await recordLessonStarted(ALICE, "animal-sounds");
    vi.setSystemTime(new Date("2026-12-19T11:00:00Z"));
    await recordLessonStarted(ALICE, "animal-sounds");

    expect(db.progressFor(ALICE)[0]?.started_at).toBe("2026-12-19T10:00:00.000Z");
  });

  it("refuses a lesson that has no published row, writing nothing", async () => {
    expect(await recordLessonStarted(ALICE, "no-such-lesson")).toBe(false);
    expect(db.progress).toHaveLength(0);
  });

  it("refuses a lesson that is not published or is deleted", async () => {
    const lesson = db.lessons.find((candidate) => candidate.slug === "animal-sounds");

    Object.assign(lesson ?? {}, { status: "draft" });
    expect(await recordLessonStarted(ALICE, "animal-sounds")).toBe(false);

    Object.assign(lesson ?? {}, { is_deleted: true, status: "published" });
    expect(await recordLessonStarted(ALICE, "animal-sounds")).toBe(false);
    expect(db.progress).toHaveLength(0);
  });

  it("reports a failed write", async () => {
    db.failOn("lesson_progress", "upsert");

    expect(await recordLessonStarted(ALICE, "animal-sounds")).toBe(false);
  });
});

describe("recordLessonCompleted", () => {
  it("saves the lesson as completed at 100%", async () => {
    expect(await recordLessonCompleted(ALICE, "animal-sounds")).toBe(true);

    expect(db.progressFor(ALICE)).toMatchObject([
      { progress_percent: 100, slug: "animal-sounds", status: "completed", user_id: ALICE },
    ]);
    expect(db.progressFor(ALICE)[0]?.completed_at).toEqual(expect.any(String));
  });

  it("completes a lesson that was started, on the same row", async () => {
    await recordLessonStarted(ALICE, "animal-sounds");
    const [started] = db.progressFor(ALICE);

    expect(await recordLessonCompleted(ALICE, "animal-sounds")).toBe(true);

    expect(db.progressFor(ALICE)).toHaveLength(1);
    expect(db.progressFor(ALICE)[0]).toMatchObject({
      id: started?.id,
      progress_percent: 100,
      started_at: started?.started_at,
      status: "completed",
    });
    expect(db.progressFor(ALICE)[0]?.completed_at).toEqual(expect.any(String));
  });

  it("does not create duplicate rows on repeat completion", async () => {
    await recordLessonCompleted(ALICE, "animal-sounds");
    await recordLessonCompleted(ALICE, "animal-sounds");
    await recordLessonCompleted(ALICE, "animal-sounds");

    expect(db.progressFor(ALICE)).toHaveLength(1);
  });

  it("keeps the time of the first completion when repeated", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-19T10:00:00Z") });
    await recordLessonCompleted(ALICE, "animal-sounds");
    vi.setSystemTime(new Date("2026-12-20T10:00:00Z"));
    await recordLessonCompleted(ALICE, "animal-sounds");

    expect(db.progressFor(ALICE)[0]?.completed_at).toBe("2026-12-19T10:00:00.000Z");
  });

  it("keeps each learner's row apart", async () => {
    await recordLessonCompleted(ALICE, "animal-sounds");
    await recordLessonCompleted(BOB, "animal-sounds");

    expect(db.progressFor(ALICE)).toHaveLength(1);
    expect(db.progressFor(BOB)).toHaveLength(1);
    expect(db.progress).toHaveLength(2);
  });

  it("refuses a lesson that has no published row, writing nothing", async () => {
    expect(await recordLessonCompleted(ALICE, "no-such-lesson")).toBe(false);
    expect(db.progress).toHaveLength(0);
  });

  it.each(["upsert", "update"] as const)("reports a failed %s", async (mode) => {
    await recordLessonStarted(ALICE, "animal-sounds");
    db.failOn("lesson_progress", mode);

    expect(await recordLessonCompleted(ALICE, "animal-sounds")).toBe(false);
  });
});

describe("the database policy the writes rely on", () => {
  it("does not let a learner's own session write progress", async () => {
    const { error } = await db
      .sessionClient(ALICE)
      .from("lesson_progress")
      .upsert({ lesson_id: 2, status: "completed", user_id: ALICE }, { onConflict: "user_id,lesson_id" });

    expect(error).toBeTruthy();
    expect(db.progress).toHaveLength(0);
  });
});

describe("getSavedLessonProgress", () => {
  it("is empty when nobody is signed in", async () => {
    connect(db, null);

    expect((await getSavedLessonProgress()).size).toBe(0);
  });

  it("is empty for a learner with no saved progress", async () => {
    expect((await getSavedLessonProgress()).size).toBe(0);
  });

  it("reads the learner's saved progress by lesson slug", async () => {
    await recordLessonCompleted(ALICE, "animal-sounds");
    await recordLessonStarted(ALICE, "describing-animals");

    expect(await getSavedLessonProgress()).toEqual(
      new Map([
        ["animal-sounds", { attemptCount: 0, progress: 100, status: "completed" }],
        ["describing-animals", { attemptCount: 0, progress: 0, status: "in_progress" }],
      ]),
    );
  });

  it("includes a score when one was saved", async () => {
    await recordLessonCompleted(ALICE, "animal-sounds");
    Object.assign(db.progress[0] ?? {}, { attempt_count: 2, score_percent: 80 });

    expect((await getSavedLessonProgress()).get("animal-sounds")).toEqual({
      attemptCount: 2,
      progress: 100,
      score: 80,
      status: "completed",
    });
  });

  it("never shows one learner another learner's progress", async () => {
    await recordLessonCompleted(ALICE, "animal-sounds");
    connect(db, BOB);

    expect((await getSavedLessonProgress()).size).toBe(0);
  });

  it("filters by learner itself, even if row level security stopped doing so", async () => {
    const open = createFakeDatabase({ rowLevelSecurity: false });

    connect(open, ALICE);
    await recordLessonCompleted(ALICE, "animal-sounds");
    connect(open, BOB);

    expect((await getSavedLessonProgress()).size).toBe(0);
  });

  it("is empty, and logs, when the read fails", async () => {
    await recordLessonCompleted(ALICE, "animal-sounds");
    db.failOn("lesson_progress", "select");

    expect((await getSavedLessonProgress()).size).toBe(0);
    expect(console.error).toHaveBeenCalled();
  });

  it("skips a row it cannot make sense of", async () => {
    await recordLessonCompleted(ALICE, "animal-sounds");
    await recordLessonCompleted(ALICE, "describing-animals");
    Object.assign(db.progress[0] ?? {}, { status: "mastered" });

    expect([...(await getSavedLessonProgress()).keys()]).toEqual(["describing-animals"]);
  });
});
