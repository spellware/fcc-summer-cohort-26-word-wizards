# Lesson progress

How a learner's lesson progress is saved and shown (issue #71). It replaces the cookie-based mock from #70. The
derivation rules and the completion rule from #70 are unchanged; only where the state is stored changed.

## Where progress comes from

There is one source of truth: the state of each **lesson**. Everything else is derived from it, so a completion shows up
everywhere without anything being updated by hand.

| Value              | How it is derived                                                                                                                                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Lesson state       | The learner's saved row in `lesson_progress`, with the seed fixture in `lib/catalogue/mock-data.ts` as a floor (see below)                                                                                   |
| Theme progress     | The average of its published lessons' progress, rounded. It is 0 for a theme with no lessons                                                                                                                 |
| Catalogue progress | The average of its themes' progress, rounded                                                                                                                                                                 |
| Completed themes   | Themes at exactly 100%                                                                                                                                                                                       |
| Continue Learning  | The first lesson in learning order (catalogue, theme, lesson) that is in progress, otherwise the first that has not been started. Completed and locked lessons are never chosen. `null` when nothing is left |

An average is only reported as 100% when every input is 100%. Without that, rounding would turn 99.5 into 100 and mark
something finished that is not.

Not derived from lesson state: the "today" and "weekly goal" activity cards, and the "next unlock" text. Unlocking is
out of scope (see #42).

### The seed fixture is a floor

The catalogue is still mocked, and the fixture marks some lessons as completed or part-way through, standing in for
work done before the learner arrived. So saved progress never shows a lesson as _less_ far along than the fixture does:

- Opening a lesson the fixture shows as completed saves "in progress", but it still shows as completed.
- Starting a lesson the fixture shows at 60% saves 0%, but it still shows 60%.
- Completing a lesson always shows it as completed at 100%, using the saved row.

When two states are equally far along, the one with the higher percentage is used. Once the catalogue is real and the
fixture is deleted, lesson state is simply the saved row. The rule lives in `getLessonProgress` in
`lib/catalogue/service.ts`.

## When a lesson counts as completed

A lesson is recorded as completed when the player reaches its end and the rule below is met. The rule lives in one
function, `isLessonCompleted` in `lib/learner/lesson-completion-rules.ts`, and its tests are the table of cases.

The player has no skip a learner can choose for no reason. There are two ways to move past an exercise without a
correct answer, and both exist because something went wrong:

| Outcome        | What happened                                                                                                                             |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `passed`       | The learner answered correctly                                                                                                            |
| `unavailable`  | The exercise could not be shown or checked, because its content is missing or inconsistent. The learner never had the chance to answer it |
| `check_failed` | The learner answered, checking failed, and the learner chose "Skip exercise"                                                              |

**The rule:**

- An unavailable exercise does **not** stop the lesson being completed. The learner never saw it, so it is not held
  against them.
- An exercise skipped because checking failed **does**. The learner moved on without a checked answer.
- At least one exercise must have been **passed**, so a lesson in which nothing could be answered is never completed.

This was decided in review of the #70 pull request.

### What the completion screen says

It never claims more than was done:

| Situation                            | Heading and text                                                                                                              |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| Every exercise passed                | "Lesson complete": you completed all N exercises                                                                              |
| Completed, but some were unavailable | "Lesson complete": you completed P of N exercises, and how many were not available                                            |
| Not completed                        | "End of lesson": what was not available, what was skipped because checking failed, and that the lesson is not marked complete |

Only a completed lesson is recorded as completed.

## Where it is stored

The `lesson_progress` table, created by `supabase/migrations/20261013210000_progress_and_unlock_integrity.sql`. There is
one row per learner and lesson (`UNIQUE (user_id, lesson_id)`).

| Column                          | What this work writes                                                  |
| ------------------------------- | ---------------------------------------------------------------------- |
| `status`                        | `in_progress` when a lesson is started, `completed` when it is finished |
| `progress_percent`              | 0 when started, 100 when completed                                     |
| `started_at`                    | When the lesson was first started                                      |
| `completed_at`                  | When the lesson was **first** completed. A repeat never changes it     |
| `score_percent`, `attempt_count` | Not written yet. They need exercise attempts, which are out of scope   |

### Lessons are joined by slug

The catalogue is mocked, so its lesson ids are slugs such as `animal-sounds`. They are the `slug` of the matching
`lessons` row, and `lesson_progress.lesson_id` is that row's id. The only place the two meet is `lib/learner/lesson-progress.ts`.
`supabase/seeds/seed.sql` seeds the ten mock lessons, with slugs equal to the mock ids. **A lesson with no published,
non-deleted row cannot be started or completed**, so a mock lesson added without a seed row will report that it can't
be saved. Reset the local database after pulling the seed.

## Who may write

| Who                               | Reads own rows | Writes |
| --------------------------------- | -------------- | ------ |
| A learner's own session (browser) | Yes            | **No** |
| The server, as `service_role`     | Yes            | Yes    |

This is the migration's policy: row level security allows `SELECT` on a learner's own rows, and `INSERT`, `UPDATE` and
`DELETE` are granted to `service_role` only. So:

- **Reads** use the learner's own session client (`lib/supabase/server.ts`), so the database limits them to the
  learner's rows. The query also filters on `user_id` itself, so a policy change cannot widen it by accident.
- **Writes** go through the server actions `startLesson` and `completeLesson` in `lib/learner/actions.ts`, which use the
  service-role client (`lib/supabase/service.ts`).

Because the service role bypasses row level security, the server action is what keeps one learner out of another's
rows. It does this by:

1. Taking the learner from the authenticated session (`getCurrentLearnerId`), never from the request. Any `learnerId`
   or `userId` in the payload is ignored.
2. Refusing signed-out requests before the service-role client is created at all.
3. Validating the lesson id, and checking that the lesson is one the learner can open.

### Configuration

The service-role key is `SUPABASE_SERVICE_ROLE_KEY`. It is **server only**: it is not a `NEXT_PUBLIC_` variable, so
Next.js never puts it in browser code, and `createServiceClient` refuses to run in a browser. It must be set in every
environment that saves progress (local `.env.local`, CI, any deployment). Without it, saving fails with an error in the
server log and the learner sees that their progress could not be saved.

## Writes are idempotent

| Action           | Row does not exist                       | Row exists, not completed             | Row exists, completed |
| ---------------- | ---------------------------------------- | ------------------------------------- | --------------------- |
| `startLesson`    | Created as `in_progress`, 0%             | Unchanged                             | Unchanged             |
| `completeLesson` | Created as `completed`, 100%             | Promoted to `completed`, 100%         | Unchanged             |

Repeating either never creates a second row, never takes a lesson back from `completed`, and never changes
`completed_at`. Completion is two steps (insert if missing, then promote a row that is not completed) because a single
upsert would overwrite `completed_at` on every repeat. Both steps are safe to repeat and to run at the same time: the
unique constraint decides which insert wins.

The player starts a lesson once when it opens (`startLesson`), best effort: the lesson works the same if it fails. A
learner reviewing a finished lesson triggers a start, which changes nothing.

## What the learner sees

Every page that shows progress reads the learner's saved rows once per request (`getSavedLessonProgress`), so a
completion is still there after a refresh, a restart of the server, a different browser or a different device, and
accounts never see each other's progress. Clearing cookies no longer resets progress; to reset it while testing, delete
the learner's `lesson_progress` rows or run `npx supabase db reset`.

## Limitations

- **Completion is still asserted by the browser.** The server action checks that the learner is signed in and that the
  lesson exists and can be opened, but it cannot check that every exercise was answered, because exercise attempts are
  not recorded yet. A learner can mark a lesson complete by calling the action directly, but only their own progress
  is at stake. Nothing that grants anything (keys, unlocks) may depend on this until completion is verified from
  recorded attempts.
- `score_percent` and `attempt_count` are never written, so saved lessons show no score.
- The seed fixture is a floor for lesson state (above) until the catalogue is real.
- Each page that shows progress makes one extra Supabase `getUser` call to find the learner, and one query for their
  progress rows.
- Three placeholder themes have no lessons, so they stay at 0% and overall progress cannot reach 100%.
