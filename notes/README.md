# Sheet Music Note Labeler: website setup

A website where invited people sign in, label their sheet music (letter names above and below the
notes), fix mistakes, and keep a private library of their labeled PDFs.

- **Logins, saved songs and files:** Supabase (free plan).
- **Website hosting:** Netlify (free). Any static host works.
- **AI fixes** ("Fix it" box and Double-check): Claude, through a small Supabase function that holds
  your Anthropic API key. Optional; those buttons stay hidden until the key is set.

Takes about 20 minutes. You don't need to install anything.

---

## 1. Create the Supabase project

1. Go to <https://supabase.com>, sign up, and click **New project**. Pick any name and a database
   password (save it somewhere), then wait a minute while it's created.
2. Open **SQL Editor** → **New query**, paste everything from `supabase/setup.sql`, and click **Run**.
   This creates the private song library and the private file storage.
3. Open **Authentication** → **Sign In / Providers** and switch **off** "Allow new users to sign up".
   Only people you invite can then get an account.
4. Open **Project Settings** → **API** (or the **Connect** button) and copy two values:
   - **Project URL** (looks like `https://abcdefgh.supabase.co`)
   - the **anon** / **publishable** key (a long string; this one is safe to put in a website)

## 2. Put your settings into the website

Open `config.js` in a text editor and paste the two values between the quotes:

```js
SUPABASE_URL: "https://abcdefgh.supabase.co",
SUPABASE_KEY: "your-anon-or-publishable-key",
```

Never paste the **service_role** / **secret** key here.

## 3. Put the website online

1. Go to <https://app.netlify.com/drop> (sign up if asked).
2. Drag the whole `sheet-music-website` folder onto the page. Netlify gives you an address like
   `https://cheerful-otter-123.netlify.app`. In **Site configuration** → **Change site name** you can
   rename it, for example `my-sheet-music.netlify.app`.
3. Back in Supabase: **Authentication** → **URL Configuration** → set **Site URL** to your Netlify
   address and save. Invitation and password-reset emails then link to your site.

To update the site later, drag the folder onto **Deploys** in your Netlify site again.

## 4. Invite people (yourself first)

In Supabase: **Authentication** → **Users** → **Invite user** → type an email address. That person
gets an email, clicks the link, lands on your site, and chooses a password. After that they sign in
with their email and password. Each person only ever sees their own songs.

"Forgot your password?" on the sign-in screen emails a reset link. Supabase's built-in email is
limited to a few emails per hour. For more, add your own email sender under
**Authentication** → **Emails** → **SMTP settings**.

## 5. Turn on the AI fixes (optional, free)

The "Fix it" box and Double-check need an AI key. Google's Gemini API has a **free tier**:

1. Go to <https://aistudio.google.com/apikey>, sign in with a Google account, and click **Create API key**.
   No credit card is needed.
2. In Supabase: **Edge Functions** → **Secrets** → add a secret named `GEMINI_API_KEY` with that key.
3. Reload the website. Double-check and Fix it switch on.

About the free tier: it allows only a limited number of requests per minute and per day, so the site checks
one line at a time and waits and retries when Google says "too many requests". A long song can take a few
minutes, and if the daily limit runs out, try again the next day. Google's terms for the free tier may allow
it to use what you send to improve its products, so check them when you create the key.

Prefer Claude (paid per use)? Add `ANTHROPIC_API_KEY` instead. If both keys are set, the free Gemini key is used.
The function is already deployed as `claude` (with "Verify JWT" off); to redeploy it from the command line:

```bash
supabase functions deploy claude --no-verify-jwt
```

---

## What's in this folder

| File | What it is |
|---|---|
| `index.html` | The website (sign-in, labeler, library, AI fixes) |
| `config.js` | Your Supabase settings (step 2) |
| `engine-v8.js` | The note reader (runs in the browser) |
| `transcribe.js` | "Video of a piano song → sheet music": listens to a video or recording, watches the keyboard when the video shows one, and writes printed-style sheet music (runs in the browser) |
| `piano/` | Real grand-piano recordings for "Play what's written" (see `piano/CREDITS.txt`) |
| `basic-pitch/` | The AI note finder used by "Video/audio → sheet music" (Spotify's Basic Pitch model + TensorFlow.js, Apache-2.0, see `basic-pitch/LICENSE.txt`). Runs in the browser; the audio never leaves the device. |
| `supabase.js`, `pdf.min.js`, `pdf.worker.min.js`, `pdf-lib.min.js`, `fontkit.umd.min.js` | Libraries the site uses, included so nothing loads from elsewhere |
| `DejaVuSansCondensed-Bold.ttf` | Font for the blue letters |
| `supabase/setup.sql` | Database and storage setup (step 1) |
| `supabase/functions/claude/index.ts` | The AI function (step 5) |

## Privacy

- Sheet music is read in the person's browser, and videos and recordings are listened to in the browser too (they are never uploaded).
- Labeled sheet music is only uploaded when they press
  **Save to my library**, and then only to your Supabase project.
- The database rules and storage rules in `setup.sql` let each signed-in person read and change only
  their own songs and files.
- When someone uses **Fix it** or **Double-check**, pictures of their labeled pages and the list of
  notes are sent to Anthropic's API to get the answer.
