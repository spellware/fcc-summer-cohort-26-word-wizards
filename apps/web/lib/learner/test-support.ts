import { mockLessons } from "@/lib/catalogue/mock-data";

export type FakeRow = Record<string, unknown>;
type Filter = readonly ["eq" | "neq", string, unknown];
type FakeResult = { data: FakeRow[] | null; error: { message: string } | null };

/** Who is making a request: a signed-in learner's session, or the service role. */
type Caller = { userId: string | null } | "service";

const PERMISSION_DENIED = { message: "permission denied for table lesson_progress" };

/**
 * An in-memory stand-in for the two tables the learner's progress touches, shaped like the parts of the Supabase
 * client the app uses. It enforces what the real database does that these tests depend on:
 *
 * - `lesson_progress` has one row per user and lesson (the unique constraint), so a plain upsert replaces and an
 *   `ignoreDuplicates` upsert leaves the row alone.
 * - A learner's session can only read its own progress rows and cannot write at all (row level security and the
 *   grants in the migration). Only the service role can write.
 *
 * Lessons are the mock catalogue's, with slugs equal to the mock ids as in `supabase/seeds/seed.sql`.
 */
export function createFakeDatabase(options: { rowLevelSecurity?: boolean } = {}) {
  const rowLevelSecurity = options.rowLevelSecurity ?? true;
  const lessons: FakeRow[] = mockLessons.map((lesson, index) => ({
    id: index + 1,
    is_deleted: false,
    slug: lesson.id,
    status: lesson.status,
  }));
  const progress: FakeRow[] = [];
  const failures = new Set<string>();
  const tables: Record<string, FakeRow[]> = { lesson_progress: progress, lessons };
  let nextId = 1;
  let clock = 0;

  function query(table: string, caller: Caller) {
    const rows = tables[table];
    const filters: Filter[] = [];
    let mode: "select" | "update" | "upsert" = "select";
    let selection = "";
    let patch: FakeRow = {};
    let upserted: FakeRow = {};
    let ignoreDuplicates = false;
    let conflictColumns: string[] = [];

    const matches = (row: FakeRow) =>
      filters.every(([op, column, value]) => (op === "eq" ? row[column] === value : row[column] !== value));

    function run(): FakeResult {
      if (!rows) {
        return { data: null, error: { message: `no table ${table}` } };
      }

      if (failures.has(`${table}:${mode}`)) {
        return { data: null, error: { message: "injected failure" } };
      }

      const isLearner = caller !== "service";

      if (table === "lesson_progress" && isLearner && mode !== "select") {
        return { data: null, error: PERMISSION_DENIED };
      }

      if (mode === "select") {
        let visible = rows.filter(matches);

        if (table === "lesson_progress" && isLearner && rowLevelSecurity) {
          visible = visible.filter((row) => row.user_id === caller.userId);
        }

        if (table === "lesson_progress" && selection.includes("lessons!inner(slug)")) {
          visible = visible.flatMap((row) => {
            const lesson = lessons.find((candidate) => candidate.id === row.lesson_id);

            return lesson ? [{ ...row, lessons: { slug: lesson.slug } }] : [];
          });
        }

        return { data: visible.map((row) => ({ ...row })), error: null };
      }

      if (mode === "update") {
        for (const row of rows.filter(matches)) {
          Object.assign(row, patch, { updated_at: `t${++clock}` });
        }

        return { data: [], error: null };
      }

      const existing = rows.find((row) => conflictColumns.every((column) => row[column] === upserted[column]));

      if (existing) {
        if (!ignoreDuplicates) {
          Object.assign(existing, upserted, { updated_at: `t${++clock}` });
        }
      } else {
        rows.push({ attempt_count: 0, id: nextId++, score_percent: null, ...upserted, updated_at: `t${++clock}` });
      }

      return { data: [], error: null };
    }

    const builder = {
      eq(column: string, value: unknown) {
        filters.push(["eq", column, value]);

        return builder;
      },
      maybeSingle() {
        const { data, error } = run();

        return Promise.resolve({ data: data?.[0] ?? null, error });
      },
      neq(column: string, value: unknown) {
        filters.push(["neq", column, value]);

        return builder;
      },
      select(columns: string) {
        mode = "select";
        selection = columns;

        return builder;
      },
      // Awaiting the builder runs it, as with the real client.
      // biome-ignore lint/suspicious/noThenProperty: this mimics the thenable query builder of the Supabase client.
      then<T>(resolve: (result: FakeResult) => T, reject?: (reason: unknown) => T) {
        return Promise.resolve(run()).then(resolve, reject);
      },
      update(values: FakeRow) {
        mode = "update";
        patch = values;

        return builder;
      },
      upsert(values: FakeRow, upsertOptions: { ignoreDuplicates?: boolean; onConflict?: string } = {}) {
        mode = "upsert";
        upserted = values;
        ignoreDuplicates = upsertOptions.ignoreDuplicates ?? false;
        conflictColumns = (upsertOptions.onConflict ?? "id").split(",").map((column) => column.trim());

        return builder;
      },
    };

    return builder;
  }

  return {
    /** Makes every `select`, `update` or `upsert` on a table fail, to test the error paths. */
    failOn: (table: string, mode: "select" | "update" | "upsert") => failures.add(`${table}:${mode}`),
    lessons,
    progress,
    /** The saved progress rows for one learner, with lessons shown by slug. */
    progressFor: (userId: string): FakeRow[] =>
      progress
        .filter((row) => row.user_id === userId)
        .map((row) => ({ ...row, slug: lessons.find((lesson) => lesson.id === row.lesson_id)?.slug })),
    serviceClient: () => ({ from: (table: string) => query(table, "service") }),
    /** The client for a request signed in as `userId`, or signed out when it is `null`. */
    sessionClient: (userId: string | null) => ({
      auth: { getUser: async () => ({ data: { user: userId ? { id: userId } : null } }) },
      from: (table: string) => query(table, { userId }),
    }),
  };
}

export type FakeDatabase = ReturnType<typeof createFakeDatabase>;
