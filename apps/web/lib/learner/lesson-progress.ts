import { cache } from "react";

import type { LessonProgressStatus } from "@/lib/catalogue/types";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";

/**
 * A learner's saved progress in one lesson, as stored in `lesson_progress`.
 *
 * Lessons are identified by slug. The mocked catalogue's lesson ids are the slugs of the `lessons` rows, which is the
 * only place the two are joined, so the catalogue can move to real ids without touching callers.
 */
export type SavedLessonProgress = {
  attemptCount: number;
  progress: number;
  score?: number;
  status: LessonProgressStatus;
};

/** Lesson slugs are lowercase words joined by hyphens, as the `slug_format` check on `lessons` requires. */
const LESSON_SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_LESSON_SLUG_LENGTH = 100;

export function isLessonId(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_LESSON_SLUG_LENGTH && LESSON_SLUG_PATTERN.test(value);
}

/**
 * The signed-in learner's id, or `null` when nobody is signed in. Looked up once per request.
 *
 * This is the only place identity comes from: the authenticated session, never a value the caller supplies.
 */
export const getCurrentLearnerId = cache(async (): Promise<string | null> => {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  return user?.id ?? null;
});

const STATUSES: readonly string[] = ["not_started", "in_progress", "completed"];

/** Reads one joined row defensively: anything malformed is skipped rather than trusted. */
function parseRow(row: unknown): [string, SavedLessonProgress] | null {
  if (typeof row !== "object" || row === null) {
    return null;
  }

  const { attempt_count, lessons, progress_percent, score_percent, status } = row as Record<string, unknown>;
  const lesson = Array.isArray(lessons) ? lessons[0] : lessons;
  const slug = typeof lesson === "object" && lesson !== null ? (lesson as { slug?: unknown }).slug : undefined;

  if (
    !isLessonId(slug) ||
    typeof status !== "string" ||
    !STATUSES.includes(status) ||
    typeof progress_percent !== "number"
  ) {
    return null;
  }

  return [
    slug,
    {
      attemptCount: typeof attempt_count === "number" ? attempt_count : 0,
      progress: progress_percent,
      ...(typeof score_percent === "number" ? { score: score_percent } : {}),
      status: status as LessonProgressStatus,
    },
  ];
}

/**
 * The current learner's saved progress, by lesson slug. Looked up once per request.
 *
 * Read with the learner's own session, so row level security limits it to their rows. The explicit `user_id` filter
 * repeats that on purpose: a policy change must not be able to widen this read. Empty when nobody is signed in, and
 * when the read fails, so a database problem shows the learner the unsaved state instead of breaking the page.
 */
export const getSavedLessonProgress = cache(async (): Promise<ReadonlyMap<string, SavedLessonProgress>> => {
  const learnerId = await getCurrentLearnerId();

  if (!learnerId) {
    return new Map();
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("lesson_progress")
    .select("status, progress_percent, score_percent, attempt_count, lessons!inner(slug)")
    .eq("user_id", learnerId);

  if (error || !Array.isArray(data)) {
    console.error("Could not read lesson progress", error?.message);

    return new Map();
  }

  return new Map(data.map(parseRow).filter((entry) => entry !== null));
});

/** The `lessons.id` of a published lesson, or `null` if there is none. */
async function findPublishedLessonId(db: ReturnType<typeof createServiceClient>, slug: string): Promise<number | null> {
  const { data, error } = await db
    .from("lessons")
    .select("id")
    .eq("slug", slug)
    .eq("status", "published")
    .eq("is_deleted", false)
    .maybeSingle();

  if (error) {
    console.error("Could not look up the lesson", error.message);
  }

  return typeof data?.id === "number" ? data.id : null;
}

/**
 * Records that the learner has started a lesson. Calling it again changes nothing, and it never takes a lesson back
 * from `completed`: an existing row, whatever its status, is left alone. Returns `false` if nothing could be saved.
 *
 * `learnerId` must come from the authenticated session. Only valid on the server.
 */
export async function recordLessonStarted(learnerId: string, slug: string): Promise<boolean> {
  const db = createServiceClient();
  const lessonId = await findPublishedLessonId(db, slug);

  if (lessonId === null) {
    return false;
  }

  const { error } = await db.from("lesson_progress").upsert(
    {
      lesson_id: lessonId,
      progress_percent: 0,
      started_at: new Date().toISOString(),
      status: "in_progress",
      user_id: learnerId,
    },
    { ignoreDuplicates: true, onConflict: "user_id,lesson_id" },
  );

  if (error) {
    console.error("Could not record the lesson as started", error.message);
  }

  return !error;
}

/**
 * Records a lesson as completed at 100%. Calling it again changes nothing: there is one row per learner and lesson,
 * and the time of the first completion is kept. Returns `false` if nothing could be saved.
 *
 * Two idempotent steps rather than one upsert, because an upsert would overwrite `completed_at` on every repeat:
 * create the row as completed if there is none, then promote a row that is not completed yet.
 *
 * `learnerId` must come from the authenticated session. Only valid on the server.
 */
export async function recordLessonCompleted(learnerId: string, slug: string): Promise<boolean> {
  const db = createServiceClient();
  const lessonId = await findPublishedLessonId(db, slug);

  if (lessonId === null) {
    return false;
  }

  const now = new Date().toISOString();

  const created = await db.from("lesson_progress").upsert(
    {
      completed_at: now,
      lesson_id: lessonId,
      progress_percent: 100,
      started_at: now,
      status: "completed",
      user_id: learnerId,
    },
    { ignoreDuplicates: true, onConflict: "user_id,lesson_id" },
  );

  if (created.error) {
    console.error("Could not record the lesson as completed", created.error.message);

    return false;
  }

  const promoted = await db
    .from("lesson_progress")
    .update({ completed_at: now, progress_percent: 100, status: "completed" })
    .eq("user_id", learnerId)
    .eq("lesson_id", lessonId)
    .neq("status", "completed");

  if (promoted.error) {
    console.error("Could not record the lesson as completed", promoted.error.message);
  }

  return !promoted.error;
}
