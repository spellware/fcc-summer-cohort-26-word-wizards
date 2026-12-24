import { beforeEach, describe, expect, it, vi } from "vitest";

import { getLearnerLessonContexts } from "@/lib/catalogue/service";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";

import { completeLesson, startLesson } from "./actions";
import { createFakeDatabase, type FakeDatabase } from "./test-support";

// Only the two Supabase clients are replaced, by an in-memory database that enforces the unique constraint and the
// read-only access a learner's own session has. The actions, the catalogue service and the progress module are the
// real code.
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));

const ALICE = "11111111-1111-4111-8111-111111111111";
const BOB = "22222222-2222-4222-8222-222222222222";
const NOT_SIGNED_IN = { error: "You are not signed in.", ok: false };
const CANNOT_COMPLETE = { error: "This lesson can't be marked complete right now.", ok: false };
const CANNOT_START = { error: "This lesson can't be started right now.", ok: false };

let db: FakeDatabase;

function signInAs(id: string | null) {
  vi.mocked(createClient).mockResolvedValue(db.sessionClient(id) as never);
}

beforeEach(() => {
  db = createFakeDatabase();
  vi.mocked(createServiceClient).mockReturnValue(db.serviceClient() as never);
  vi.spyOn(console, "error").mockImplementation(() => {});
  signInAs(ALICE);
});

describe("completeLesson authentication", () => {
  it("refuses a signed-out user and writes nothing", async () => {
    signInAs(null);

    expect(await completeLesson({ lessonId: "animal-sounds" })).toEqual(NOT_SIGNED_IN);
    expect(db.progress).toHaveLength(0);
    expect(createServiceClient).not.toHaveBeenCalled();
  });

  it("reports the authentication problem before validating the input", async () => {
    signInAs(null);

    expect(await completeLesson("garbage" as never)).toEqual(NOT_SIGNED_IN);
  });

  it("saves the completion for the signed-in learner", async () => {
    expect(await completeLesson({ lessonId: "animal-sounds" })).toEqual({ ok: true });
    expect(db.progressFor(ALICE)).toMatchObject([
      { progress_percent: 100, slug: "animal-sounds", status: "completed" },
    ]);
  });

  it("takes the learner from the session, never from the request", async () => {
    const result = await completeLesson({ learnerId: BOB, lessonId: "animal-sounds", userId: BOB } as never);

    expect(result.ok).toBe(true);
    expect(db.progressFor(BOB)).toHaveLength(0);
    expect(db.progressFor(ALICE)).toHaveLength(1);
  });

  it("cannot be used by one learner to write another learner's progress", async () => {
    signInAs(BOB);
    await completeLesson({ learnerId: ALICE, lessonId: "describing-animals" } as never);

    expect(db.progressFor(ALICE)).toHaveLength(0);
    expect(db.progressFor(BOB)).toMatchObject([{ slug: "describing-animals" }]);
  });
});

describe("completeLesson validation", () => {
  const long = "a".repeat(101);

  it.each([
    ["null input", null],
    ["string input", "x"],
    ["an empty object", {}],
    ["a missing lesson id", { other: "animal-sounds" }],
    ["an empty lesson id", { lessonId: "" }],
    ["a blank lesson id", { lessonId: "   " }],
    ["a numeric lesson id", { lessonId: 5 }],
    ["an upper-case lesson id", { lessonId: "Animal-Sounds" }],
    ["a lesson id with a comma", { lessonId: "animal-sounds,animal-names" }],
    ["a path-like lesson id", { lessonId: "../animal-sounds" }],
    ["an over-long lesson id", { lessonId: long }],
    ["a 1 MB lesson id", { lessonId: "a".repeat(1_000_000) }],
  ])("rejects %s with the generic error and writes nothing", async (_name, input) => {
    expect(await completeLesson(input as never)).toEqual(CANNOT_COMPLETE);
    expect(db.progress).toHaveLength(0);
    expect(createServiceClient).not.toHaveBeenCalled();
  });

  it("rejects a lesson that does not exist", async () => {
    expect(await completeLesson({ lessonId: "not-a-lesson" })).toEqual(CANNOT_COMPLETE);
    expect(db.progress).toHaveLength(0);
  });

  it("rejects a lesson the learner cannot open", async () => {
    const locked = (await getLearnerLessonContexts()).filter((context) => context.lesson.availability === "locked");

    expect(locked.length).toBeGreaterThan(0);

    for (const { lesson } of locked) {
      expect(await completeLesson({ lessonId: lesson.id }), lesson.id).toEqual(CANNOT_COMPLETE);
    }

    expect(db.progress).toHaveLength(0);
  });

  it("accepts every lesson the learner can open, and every one has a row in the database seed", async () => {
    const open = (await getLearnerLessonContexts()).filter((context) => context.lesson.availability === "available");

    for (const { lesson } of open) {
      expect(await completeLesson({ lessonId: lesson.id }), lesson.id).toEqual({ ok: true });
    }

    expect(db.progressFor(ALICE)).toHaveLength(open.length);
  });
});

describe("completeLesson state", () => {
  it("is idempotent: completing twice leaves one row", async () => {
    await completeLesson({ lessonId: "animal-sounds" });
    await completeLesson({ lessonId: "animal-sounds" });

    expect(db.progressFor(ALICE)).toHaveLength(1);
  });

  it("adds to earlier completions", async () => {
    await completeLesson({ lessonId: "animal-sounds" });
    await completeLesson({ lessonId: "describing-animals" });

    expect(db.progressFor(ALICE).map((row) => row.slug)).toEqual(["animal-sounds", "describing-animals"]);
  });

  it("keeps each account's progress apart", async () => {
    await completeLesson({ lessonId: "animal-sounds" });
    signInAs(BOB);
    await completeLesson({ lessonId: "describing-animals" });

    expect(db.progressFor(ALICE).map((row) => row.slug)).toEqual(["animal-sounds"]);
    expect(db.progressFor(BOB).map((row) => row.slug)).toEqual(["describing-animals"]);
  });

  it("completes a lesson that was started, without a second row", async () => {
    await startLesson({ lessonId: "animal-sounds" });
    await completeLesson({ lessonId: "animal-sounds" });

    expect(db.progressFor(ALICE)).toMatchObject([{ progress_percent: 100, status: "completed" }]);
  });

  it("reports when the progress could not be saved", async () => {
    db.failOn("lesson_progress", "upsert");

    expect(await completeLesson({ lessonId: "animal-sounds" })).toEqual(CANNOT_COMPLETE);
  });

  it("reports when the service-role key is not configured", async () => {
    vi.mocked(createServiceClient).mockImplementation(() => {
      throw new Error("SUPABASE_SERVICE_ROLE_KEY is not set.");
    });

    await expect(completeLesson({ lessonId: "animal-sounds" })).rejects.toThrow("SUPABASE_SERVICE_ROLE_KEY");
  });
});

describe("startLesson", () => {
  it("refuses a signed-out user and writes nothing", async () => {
    signInAs(null);

    expect(await startLesson({ lessonId: "animal-sounds" })).toEqual(NOT_SIGNED_IN);
    expect(db.progress).toHaveLength(0);
    expect(createServiceClient).not.toHaveBeenCalled();
  });

  it("saves the lesson as in progress for the signed-in learner", async () => {
    expect(await startLesson({ lessonId: "describing-animals" })).toEqual({ ok: true });
    expect(db.progressFor(ALICE)).toMatchObject([
      { progress_percent: 0, slug: "describing-animals", status: "in_progress" },
    ]);
  });

  it("takes the learner from the session, never from the request", async () => {
    await startLesson({ learnerId: BOB, lessonId: "describing-animals" } as never);

    expect(db.progressFor(BOB)).toHaveLength(0);
    expect(db.progressFor(ALICE)).toHaveLength(1);
  });

  it("is idempotent and never takes a completed lesson back", async () => {
    await completeLesson({ lessonId: "animal-sounds" });
    await startLesson({ lessonId: "animal-sounds" });
    await startLesson({ lessonId: "animal-sounds" });

    expect(db.progressFor(ALICE)).toMatchObject([{ progress_percent: 100, status: "completed" }]);
  });

  it.each([
    ["a lesson that does not exist", { lessonId: "not-a-lesson" }],
    ["an invalid lesson id", { lessonId: "../animal-sounds" }],
    ["a missing lesson id", {}],
  ])("rejects %s with the generic error", async (_name, input) => {
    expect(await startLesson(input as never)).toEqual(CANNOT_START);
    expect(db.progress).toHaveLength(0);
  });

  it("rejects a lesson the learner cannot open", async () => {
    expect(await startLesson({ lessonId: "wild-animals" })).toEqual(CANNOT_START);
    expect(db.progress).toHaveLength(0);
  });
});

describe("saved progress is what the learner sees", () => {
  it("shows a completion after the page is loaded again", async () => {
    await completeLesson({ lessonId: "describing-animals" });

    // A later request: nothing is kept in memory between the write and the read, only the database.
    const lesson = (await getLearnerLessonContexts()).find((context) => context.lesson.id === "describing-animals");

    expect(lesson?.lesson.progress).toMatchObject({ progress: 100, status: "completed" });
  });

  it("does not show one learner's completion to another", async () => {
    await completeLesson({ lessonId: "describing-animals" });
    signInAs(BOB);

    const lesson = (await getLearnerLessonContexts()).find((context) => context.lesson.id === "describing-animals");

    expect(lesson?.lesson.progress).toMatchObject({ progress: 0, status: "not_started" });
  });
});
