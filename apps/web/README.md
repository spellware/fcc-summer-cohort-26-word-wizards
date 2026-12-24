# Web

Frontend for Word Wizards.

## Local Development

1. Copy the `.env.example` file to `.env.local`.
2. Have supabase running, see the root readme for more info.
3. Go to `127.0.0.1:54323`
4. Click _Connect_ button in the top left corner.
   ![Connect button.](https://i.imgur.com/zN9Rnah.png)
5. Grab the env values for a Next.js app.
   ![env values for Next.js.](https://i.imgur.com/BodL96w.png)
6. Add the service-role key as `SUPABASE_SERVICE_ROLE_KEY` in `.env.local`. It is shown by `npx supabase status` (as
   `service_role key` or `Secret`). It is server only and must never be prefixed with `NEXT_PUBLIC_`. The app uses it
   to save lesson progress, because learners are not allowed to write that table themselves.
7. Follow the instructions in the root readme to start the app.

Lessons are seeded by `supabase/seeds/seed.sql`. Reset the local database (`npx supabase db reset`) to pick them up,
or saving progress will report that the lesson can't be saved.
