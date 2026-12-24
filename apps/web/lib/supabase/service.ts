import { createClient } from "@supabase/supabase-js";
import "@/envConfig";

/**
 * A Supabase client that acts as `service_role`, which bypasses row level security.
 *
 * Server only. The key is not a `NEXT_PUBLIC_` variable, so Next.js never inlines it into browser code, and this
 * refuses to run in a browser as a second guard. Use it only for writes the database does not let a learner make
 * themselves (see the `lesson_progress` grants), and only after the caller's identity has been taken from the
 * authenticated session. It never holds a session of its own.
 *
 * Create one per operation, as with the session client in `./server.ts`.
 */
export function createServiceClient() {
  if (typeof window !== "undefined") {
    throw new Error("The service-role Supabase client can only be created on the server.");
  }

  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!key) {
    throw new Error("SUPABASE_SERVICE_ROLE_KEY is not set. It is needed to save learner progress.");
  }

  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}
