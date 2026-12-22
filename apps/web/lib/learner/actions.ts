"use server";

import { getLearnerLessonContexts } from "@/lib/catalogue/service";
import {
  getCurrentLearnerId,
  isLessonId,
  recordLessonCompleted,
  recordLessonStarted,
} from "@/lib/learner/lesson-progress";
import type { LessonCompletionResult } from "@/lib/learner/types";

const CANNOT_COMPLETE_ERROR = "This lesson can't be marked complete right now.";
const CANNOT_START_ERROR = "This lesson can't be started right now.";

/**
 * Checks everything about a request that does not depend on what it is for, and returns the learner and lesson to
 * act on, or the error to send back.
 *
 * The learner is taken from the authenticated session, never from the request. The argument crosses a network
 * boundary, so it is validated here, and only a published lesson the learner can open can be written.
 */
async function resolveRequest(
  input: { lessonId: string },
  failure: string,
): Promise<{ learnerId: string; lessonId: string } | { error: string; ok: false }> {
  const learnerId = await getCurrentLearnerId();

  if (!learnerId) {
    return { error: "You are not signed in.", ok: false };
  }

  const lessonId = typeof input === "object" && input !== null ? (input as { lessonId?: unknown }).lessonId : undefined;

  if (!isLessonId(lessonId)) {
    return { error: failure, ok: false };
  }

  const lesson = (await getLearnerLessonContexts()).find((context) => context.lesson.id === lessonId)?.lesson;

  if (!lesson || lesson.availability !== "available") {
    return { error: failure, ok: false };
  }

  return { learnerId, lessonId };
}

/**
 * Records that the signed-in learner has started a lesson, so it shows as in progress. Safe to call repeatedly, and
 * it never takes a completed lesson back.
 */
export async function startLesson(input: { lessonId: string }): Promise<LessonCompletionResult> {
  const request = await resolveRequest(input, CANNOT_START_ERROR);

  if ("error" in request) {
    return request;
  }

  return (await recordLessonStarted(request.learnerId, request.lessonId))
    ? { ok: true }
    : { error: CANNOT_START_ERROR, ok: false };
}

/**
 * Marks a lesson as completed for the signed-in learner, saved in `lesson_progress`. Completing it again changes
 * nothing.
 *
 * Completion is still asserted by the caller: there is no record of exercise attempts yet, so this cannot check that
 * every exercise was answered (see DOCS/lesson-progress.md).
 */
export async function completeLesson(input: { lessonId: string }): Promise<LessonCompletionResult> {
  const request = await resolveRequest(input, CANNOT_COMPLETE_ERROR);

  if ("error" in request) {
    return request;
  }

  return (await recordLessonCompleted(request.learnerId, request.lessonId))
    ? { ok: true }
    : { error: CANNOT_COMPLETE_ERROR, ok: false };
}
