import { beforeEach, describe, expect, it, vi } from "vitest";

import { getSavedLessonProgress } from "@/lib/learner/lesson-progress";

import { mockLessonProgress, mockLessons } from "./mock-data";
import {
  getAllThemes,
  getLearnerLessonById,
  getLearnerLessonContexts,
  getLessonProgress,
  getThemeById,
  getThemesByCatalogueId,
} from "./service";

// Saved progress normally comes from the database. Here it is set directly.
vi.mock("@/lib/learner/lesson-progress", () => ({ getSavedLessonProgress: vi.fn() }));

function completed(...lessonIds: string[]) {
  vi.mocked(getSavedLessonProgress).mockResolvedValue(
    new Map(lessonIds.map((id) => [id, { attemptCount: 0, progress: 100, status: "completed" as const }])),
  );
}

beforeEach(() => {
  completed();
});

describe("getLessonProgress", () => {
  it("returns the seed state when nothing has been completed", async () => {
    expect(await getLessonProgress("animal-sounds")).toMatchObject({ progress: 60, status: "in_progress" });
    expect(await getLessonProgress("describing-animals")).toMatchObject({ progress: 0, status: "not_started" });
  });

  it("returns not started for a lesson with no seed entry", async () => {
    expect(await getLessonProgress("meeting-people")).toMatchObject({ progress: 0, status: "not_started" });
  });

  it("shows a completed lesson as completed at 100%", async () => {
    completed("animal-sounds");

    expect(await getLessonProgress("animal-sounds")).toMatchObject({ progress: 100, status: "completed" });
  });

  it("shows a lesson the learner has started as in progress, ahead of a not-started seed state", async () => {
    vi.mocked(getSavedLessonProgress).mockResolvedValue(
      new Map([["describing-animals", { attemptCount: 0, progress: 0, status: "in_progress" as const }]]),
    );

    expect(await getLessonProgress("describing-animals")).toMatchObject({ progress: 0, status: "in_progress" });
  });

  it("uses the saved record for a lesson that has one, not a mix of it and the seed", async () => {
    vi.mocked(getSavedLessonProgress).mockResolvedValue(
      new Map([["animal-sounds", { attemptCount: 3, progress: 100, score: 90, status: "completed" as const }]]),
    );

    expect(await getLessonProgress("animal-sounds")).toEqual({
      attemptCount: 3,
      lessonId: "animal-sounds",
      progress: 100,
      score: 90,
      status: "completed",
    });
  });

  it("never shows a lesson as less far along than the seed state", async () => {
    // animal-names is completed in the seed. Opening it saves "in progress", which must not take that back.
    vi.mocked(getSavedLessonProgress).mockResolvedValue(
      new Map([["animal-names", { attemptCount: 0, progress: 0, status: "in_progress" as const }]]),
    );
    expect(await getLessonProgress("animal-names")).toMatchObject({ progress: 100, status: "completed" });

    // animal-sounds is 60% in progress in the seed. Starting it saves 0%, which must not lower it.
    vi.mocked(getSavedLessonProgress).mockResolvedValue(
      new Map([["animal-sounds", { attemptCount: 0, progress: 0, status: "in_progress" as const }]]),
    );
    expect(await getLessonProgress("animal-sounds")).toMatchObject({ progress: 60, status: "in_progress" });
  });

  it("does not change any other lesson", async () => {
    completed("animal-sounds");

    expect(await getLessonProgress("describing-animals")).toMatchObject({ progress: 0, status: "not_started" });
    expect(await getLessonProgress("animal-names")).toMatchObject({ progress: 100, status: "completed" });
  });

  it("ignores a completion for a lesson that does not exist", async () => {
    completed("not-a-lesson");

    expect(await getLessonProgress("animal-sounds")).toMatchObject({ status: "in_progress" });
  });
});

describe("theme progress", () => {
  it("is derived from the lessons, not stored", async () => {
    const theme = await getThemeById("letters-and-words", "everyday-animals");

    // animal-names 100, animal-sounds 60, describing-animals 0, wild-animals 0
    expect(theme?.progress).toBe(40);
  });

  it("goes up when a lesson in the theme is completed", async () => {
    completed("animal-sounds");

    expect((await getThemeById("letters-and-words", "everyday-animals"))?.progress).toBe(50);
  });

  it("reaches 100 only once every lesson is completed", async () => {
    const lessonIds = mockLessons.filter((lesson) => lesson.themeId === "everyday-animals").map((lesson) => lesson.id);

    completed(...lessonIds.slice(0, -1));
    expect((await getThemeById("letters-and-words", "everyday-animals"))?.progress).toBeLessThan(100);

    completed(...lessonIds);
    expect((await getThemeById("letters-and-words", "everyday-animals"))?.progress).toBe(100);
  });

  it("does not change themes the completed lesson is not in", async () => {
    const before = await getThemeById("letters-and-words", "food-and-drinks");

    completed("animal-sounds");

    expect(await getThemeById("letters-and-words", "food-and-drinks")).toEqual(before);
  });

  it("is on every theme the service returns, and is a valid percentage", async () => {
    for (const theme of await getAllThemes()) {
      expect(theme.progress, theme.id).toBeGreaterThanOrEqual(0);
      expect(theme.progress, theme.id).toBeLessThanOrEqual(100);
    }
  });

  it("is agreed between the list of themes and the single theme", async () => {
    completed("animal-sounds");

    const fromList = (await getThemesByCatalogueId("letters-and-words")).find(
      (theme) => theme.id === "everyday-animals",
    );
    const single = await getThemeById("letters-and-words", "everyday-animals");

    expect(fromList?.progress).toBe(single?.progress);
  });
});

describe("learner lessons", () => {
  it("show the completed state on the lesson page's data", async () => {
    completed("animal-sounds");

    expect(
      (await getLearnerLessonById("letters-and-words", "everyday-animals", "animal-sounds"))?.progress,
    ).toMatchObject({
      progress: 100,
      status: "completed",
    });
  });

  it("lists every published lesson in learning order, with where it lives", async () => {
    const contexts = await getLearnerLessonContexts();

    expect(contexts.length).toBe(mockLessons.filter((lesson) => lesson.status === "published").length);
    expect(contexts[0]).toMatchObject({
      catalogue: { id: "letters-and-words" },
      lesson: { id: "animal-names" },
      theme: { id: "everyday-animals" },
    });
  });

  it("keeps locked lessons locked whatever has been completed", async () => {
    completed("animal-names", "animal-sounds", "describing-animals");

    const wild = (await getLearnerLessonContexts()).find((context) => context.lesson.id === "wild-animals");

    expect(wild?.lesson.availability).toBe("locked");
  });
});
