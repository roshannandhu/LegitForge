# Legit Forge website: agent guide

The full plan is ../PLAN.md. Read the relevant section before building anything.
Architecture, kept current: ../ARCHITECTURE-WEBSITE.md (the site) and ../ARCHITECTURE-WHATSAPP.md (the bot).
PLAN §1.6 (clean-UI rules) and §4.8 (three-viewport contract) are mandatory review gates.

## Active Working Directives
- **Working Directory**: Always work in the `web/` directory. All application code, tests, and configuration live in `web/`.
- **Target Branch**: Always branch from and target `main-exh9xw`.
- **Verification**: Run `npm run test:backend` (442 tests on 31 Dec 2026, including the WhatsApp bot's) and `npm run build` inside `web/`; review page markup directly or inspect generated static files since browser checks (`check.mjs`) require an active dev server.

## Current owner decisions (7 October 2026)
- WhatsApp enquiry bot (16 Oct 2026, owner's decisions; supersedes SETUP.md Part 2 §3–§9): a separate
  Worker in bot/ (below). Menu → language (English, Malayalam, Manglish, Hindi, Kannada) → name,
  business, need, timeline; questions answered from approved knowledge or asked to the team on
  their personal WhatsApp; a team answer is reused only after a team member taps Approve.
  Gemini free + Groq free by the owner's choice (phones/emails redacted, privacy page names both).
  n8n/Telegram remain only for website-form alerts.
- Home "What we offer" shows each service with its demo beside it (components/sections/services.tsx,
  the "fires" layout; the quote entry uses QuoteDemo). Owner's call, 16 Oct 2026, reversing the 3 Oct
  compact home. Preserve the intro, Anybody font, forge palette and retained motion.
- MR Signage is LAST in service lists, pricing/quotation rows, enquiry options and summaries.
  This supersedes historical MR-first instructions in PLAN §22.3.
- The owner retains the trust steel-split opening effect, controlled by scrolling: begin with
  the full heading readable, hold closed for 25% of remaining travel, then seek the split through
  the remaining 75%. Travel ends when the section's bottom reaches the header (not the heading), and
  the halves move linearly: slower and even (owner, 16 Oct; still no pin). Scrolling down opens; scrolling up closes again, even after completion.
  No timer/autoplay or permanent latch. Keep the paused timeline mounted, strike hallmarks once,
  freeze behind menu/intro/hidden tab, and preserve the painted frame while resizing/rebasing. All viewports remain unpinned;
  reduced motion/no-JS/failed loading show static content. Fix timing rather than removing it.
- Six service URLs; websites/apps remain together with clear sections. Service page (16 Oct
  2026): heading with the service's demo beside it (PageHead `aside`; under it on phones) → what
  we build → quotes and timelines → FAQ → contact. No projects, "what's included", preparation
  checklist, "more detail" disclosures or visible demo caption (the owner removed them); the
  Compare and LiveTest examples are gone. Old /#quotation and /#app-example land on the home demos.
  Keep costs/scope visible and sample figures labelled. No fictional client
  quotations, measured-demo claims, ranking guarantees or new mandatory care/ownership terms.
- Custom written quotes after scoping, no invented starting prices/budget bands/client metrics.
- Describe simulations as illustrative. Never call a scripted stopwatch a measured real reply.
- Google sessions/allow-list are current admin architecture; never restore Cloudflare Access.
- Analytics retains only bounded aggregate events for 13 months; no names, phone/message text,
  IPs or session identifiers. Admin shows the last 30 days plus enquiry-delivery state.

## Stack
- Next.js 16 (App Router, TypeScript) on Cloudflare Workers via @opennextjs/cloudflare
- Tailwind CSS v4; tokens live in app/globals.css — never hard-code hex in components
- GSAP + ScrollTrigger for page motion, loaded after hydration: use `useGsap`/`loadGsap` from
  lib/gsap.ts. A static `import ... from 'gsap'` in a component puts 44 KB back in the first load.
  No WebGL in the hero (PLAN §6.2a, §6.2c)
- Team section only, both lazy-loaded when #team is near: React Three Fiber + Rapier
  (components/lanyard, every screen with WebGL2 + motion, phones included; touch taps flip,
  never drag) and `motion` inside the vendored FlipCard
  (components/react-bits). Nothing else may import them.
- Fonts: Anybody self-hosted subset (see Performance; it replaced Archivo on 2026-09-29), Big Shoulders Stencil via next/font/google.
- Palette "Tempered Steel" (2026-09-29, the owner's pick over the common cream-and-orange look): night is
  pure black with gold (the coin's) and a black label; day is steel white with black ink and a gold label.
  Keep lib/theme-colors.ts PAGE_BG, lib/og.tsx T and forge-canvas's first colours in step with globals.css.
  Gold, never red or orange (the owner's call, 30 Sep): --forge-hot/--forge-deep are the coin's gold and rim
  bronze, the dark heat runs straw gold to bright gold, the intro coin glows gold. Brand logos keep their colours.
- Theme: lib/boot.ts THEME_BOOT puts the dark/light class on <html> in <head>, before first paint.
  next-themes' own script runs in <body>, so without it a dark device painted light for a few frames.
- Hero (the Teardown, PLAN §6.2c, seven layers: SEO, web, WhatsApp, n8n, quote, warranty, NFC): data lib/teardown.ts · component components/hero/teardown.tsx ·
  live screens components/hero/layer-screens.tsx · their flows components/hero/teardown-flows.ts
- First-visit intro (the Hallmark Strike, PLAN §6.1b): components/intro, pure CSS. lib/boot.ts
  decides it before first paint. Clear localStorage `lf-intro-seen` to see it again.
- Logo: the coin seal (LEGIT FORGE on the rim and across the centre, no symbol), CoinMark in components/ui/icons.tsx (also app/icon.svg and mark() in lib/card-art.ts;
  keep all three in step). Its gold and steel are fixed hex in both themes, like a real coin: the
  one allowed exception to the token rule.
- SEO files: app/robots.ts, app/sitemap.ts, app/llms.txt/route.ts (llmstxt.org summary: services,
  published work and posts), app/icon.svg + app/apple-icon.tsx (the seal), app/not-found.tsx
  (noindex, no canonical). Every inner page has breadcrumbs (Breadcrumbs / PageHead in
  components/pages/page-head.tsx).
  People's pages are at the site root, from their name (legitforge.pages.dev/roshanraj:
  lib/team.ts handleFor/withPaths → Member.path, app/[member], components/team/member-profile.tsx);
  /team/<slug> 308-redirects there, and is the page itself only when the name gives no free
  handle. Link to a person with m.path, never `/team/${slug}`. A new top-level route or public/
  folder goes in RESERVED (lib/team.ts), or a person's name could take its address.
  Titles, descriptions, keywords, JSON-LD (Person, the studio's employee list) and llms.txt are
  built from Admin → Team and Company by lib/team-seo.ts: never hard-code a name. Legal-page CSS lives in globals.css: the root 404 imports it.
- Share images: lib/og.tsx draws every card (1200 × 630, next/og); each route has an
  opengraph-image.tsx and twitter-image.tsx, except case studies: an uploaded cover, else /og/work/<slug>. They must stay static (generateStaticParams +
  dynamicParams = false): the font files in assets/og are read at build time, never on Workers.
- Admin (PLAN §7.8): app/admin (pages, Server Actions in actions.ts), lib/admin (auth, D1 queries),
  app/api/admin/upload (R2), app/media (serves R2 images). Setup: README "Admin".
  Sign-in is Google only (lib/admin/auth.ts; no Cloudflare Access): /admin/sign-in renders
  Google's button, POST /api/admin/session verifies the ID token (Google's keys, the client ID in
  lib/admin/google.ts, email_verified, the nonce from its GET) and sets the HMAC-signed
  __Host-lf_admin cookie (ADMIN_SESSION_KEY secret). Allowed: owners in the ADMIN_EMAILS secret
  plus D1 admin_emails (Admin → Access). Every request re-checks the cookie AND the allow-list.
  Each Google token signs in once (D1 admin_sign_ins, keyed by nonce; also the sign-in log), and
  "Sign out everywhere" (D1 admin_security) refuses older sessions. Only owners manage Access.
  /admin/* sends an ENFORCED CSP (next.config.ts adminCsp) and X-Frame-Options: DENY. The dev
  bypass exists only under `next dev` (NODE_ENV check): laptop builds embed .env.local values.
  Deploy: .github/workflows/deploy-cloudflare.yml runs scripts/cf-setup.mjs (D1, R2, site URL),
  first runs local typecheck/backend/build/Worker/browser and mocked enquiry gates, then
  the migrations, deploys the checked build, marks the data tags changed for the new build ("Live data on
  the new pages"), the Pages deploy, then cf-setup.mjs --post (HASH_SALT, ADMIN_SESSION_KEY, once)
  and a read-only production smoke matching BUILD_REVISION. See README for paired rollback.
  "Add from GitHub" (app/admin/projects/github-add.tsx + projectFromGithubAction): image + repo link →
  draft project; the brief is lib/admin/github.ts repoBrief (GitHub data only, no AI; numbers are
  never invented). The ADMIN'S BROWSER reads public repos (fetchRepoData, browser: true) and sends
  the data; the server checks it (repoDataFrom) and writes the brief (briefFrom). When the browser
  can't (API out of requests: a phone's mobile network shares one IP), the server reads GitHub
  itself (serverRepoData): the API only with GITHUB_TOKEN, else the public repo PAGE (fetchRepoPage:
  its embedded react-app JSON + the raw README), which the API's 60/hour limit doesn't cover. The
  owner must never see a rate-limit message (their rule): an unreadable or private repo offers
  "Create from the name only" (BriefError.nameOnly). If GitHub reshapes the page, fetchRepoPage
  throws and that offer appears; re-probe sidebarAbout / codeViewLayoutRoute.
  Private repos: a GitHub App (lib/admin/github-app.ts, D1 github_app, migration 0009). An owner
  creates it with GitHub's manifest flow (Admin → Projects → Private repos → form POST to
  github.com/settings/apps/new, the one form-action exception in adminCsp; GitHub returns to
  /admin/github with a code and our HMAC-signed state). Its private key is AES-GCM sealed with
  ADMIN_SESSION_KEY in D1, never in a file or the chat. Team members install it and pick repos;
  privateRepoAccess mints a one-hour token for just that repo. The cloud sandbox's proxy blocks
  api.github.com: test with a fixture server via GITHUB_API_BASE (only `next dev` with ADMIN_DEV_BYPASS).
  briefFrom never turns a starter template's README (create-next-app, Vite, CRA), a code block, a
  how-to section or an English word ("next", "express", "react to") into the title, summary,
  stack or tags; no filler summary (the owner writes it); drafts get no "Live" stamp.
  tests/github-brief.test.ts holds the real template READMEs: add one there for a new false match.
- Projects on public pages come from lib/work.ts: published D1 rows, else nothing (sections hide,
  /work shows an empty state). The placeholders in content.ts/pages.ts show only in a build made
  with SHOW_PLACEHOLDERS=1 (local design work; `SHOW_PLACEHOLDERS=1 npm run check` covers the
  work and 3D team tests). Public pages never print [bracketed] text (lib/placeholder.ts: isPh,
  priceText; empty SITE fields are left out); `npm run check` ONLY=seo fails if any shows. Never import PROJECTS/CASE_STUDIES in a page again; use getProjects().
  Case study (components/work/case-study.tsx): the lead is the one-line summary, the client and
  result share one line, and a block shows only what the owner filled in (no empty heading, no
  summary standing in for the challenge). The next project is one link, not a second card.
  Share image and CreativeWork image both come from lib/work.ts shareImage.
  People the same way: lib/team.ts getTeam() (tag 'team'), never TEAM/MEMBER_DETAILS in a page.
  Client components get toCards(team) only, so bios stay on the server.
- Company details (email, WhatsApp number and greeting, social links, legal name, city, GSTIN)
  live in D1 `company` (one row, Admin → Company, owners only; lib/company.ts, tag 'company').
  Server components: `await getCompany()`; client components: `useCompany()`
  (components/company-context.tsx, provided by the root layout). Build links with waLink(company)
  and shownEmail(company) from lib/site.ts. SITE holds only fixed facts (name, url, hours):
  never add contact fields back to it.

- Agreements (Admin → Agreements, 31 Dec 2026): lib/agreements.ts (plain D1 functions, tests/agreements.test.ts), D1
  `agreements` (0028), app/admin/agreements, the client's page app/agreement/[token] (+ sign/ and pdf/ route handlers),
  components/agreement (agreement-doc.tsx is the ONE renderer for the screen, print, the PDF and the admin preview).
  The token is the only access: keep the page uncached (also the regex in cf-pages/_worker.js), noindex, no-referrer, and
  out of the site chrome, chat and analytics (`bare` in components/layout/public-only.tsx). Sent text and signed rows are
  frozen by database triggers: never add an edit path; a correction is "make void, write a new one". A void agreement can
  be unvoided (0029: void → sent only, never carrying a signature); a signed one never changes. Our side names no person
  unless the admin types one (owner, 31 Dec): with the field empty, the company's legal name is stored and shown. Text is rendered as
  text (parseBody), the signature only as a server-checked M/L path: no dangerouslySetInnerHTML here. The PDF is
  Cloudflare's headless Chrome printing the page (`env.BROWSER.quickAction('pdf')`, a POST so the front door never
  retries it), kept in private R2 under agreements/; without it the page opens the browser's print dialog (?print=1).
  `wrangler dev`'s local browser has no quickAction, so locally it is always the print dialog: check a real PDF in
  production with "Download unsigned PDF" on a sent agreement. Don't import @cloudflare/puppeteer in that route (the
  bundle takes a second copy, +112 KiB gzip).
  Malayalam: Noto Sans Malayalam via next/font in agreement-doc.tsx only. The signer's raw IP address is kept on purpose
  (signing evidence; the privacy page says so): the one exception to "no raw IPs".
  Signer proof (owner, 31 Dec): by default the signer signs in with Google first (`require_google`, optional
  `allowed_email`); the ID token is verified on the server with lib/admin/auth.ts verifyGoogleIdToken and the
  agreement's own nonce (lib/agreements.ts googleNonce), and the verified name/email/sub are stored with the signature.
  Never take the signer's Google identity from a form field.
  E-document additions (migration 0030, 1 Jan 2027): the signer may add a photo of a signature or seal instead of
  drawing (`signature_image`; signature_path is then ''), and we may print our own seal (`issuer_seal`, frozen at send
  and hashed only when present, so older fingerprints still reproduce). Both are small JPEG data URLs the browser makes
  (sign-form.tsx PhotoInput) and the server re-checks (validImage: PNG/JPEG first bytes, at most 150,000 characters);
  they live in the row on purpose: no R2 object, no extra route, and the PDF render needs no second fetch. They only
  ever reach an <img src>. `signer_place` is Cloudflare's city/region/country for the signer's IP (else cf-ipcountry).
  The payment request (`pay_amount`, `pay_upi`; setPayment, upiLink) shows only on the signed copy's PAGE: it is
  deliberately not frozen, not hashed, not printed and not in the PDF, so an admin sets or clears it at any time.
  LIVE on its own Worker, not on the site: `legitforge-agreements` (agreements.wrangler.jsonc, worker.ts
  AGREEMENTS_ONLY allow-list; README "Agreements app"), at https://legit-forge-agreement.pages.dev through its own
  Pages front door (cf-pages-agreements/). Never run `wrangler pages project create` inside web/: this wrangler
  deploys the folder as a Worker instead (README). Production D1 has 0028, 0029 and 0030 applied by hand (0030 on 1 Jan 2027,
  before the Worker that signs with its columns was deployed: keep that order for any later one) while 0025–0027 are
  still pending: the site Worker in production is the 22 Oct build, and the pilot on this branch is NOT deployed.
  Never deploy wrangler.jsonc (the site) as a side effect of an Agreements change.

## WhatsApp bot (bot/, Worker `legitforge-bot`)
- Files: bot/worker.ts (webhook, client steps, team protocol, cron), bot/io.ts (WhatsApp, Supabase
  REST, Groq/Gemini chat, embeddings, redact, signature), bot/text.ts (every fixed message per
  language, menus, prompts), bot/supabase/schema.sql (owner runs it), bot/seed.ts (site FAQs as
  approved answers), bot/wrangler.jsonc. Tests: tests/bot.test.ts with tests/bot-fakes.ts.
- Nothing in app/ or lib/ may import bot/ (the website Worker must stay small); bot/ may import lib/.
  No SDKs: plain fetch. Bot bundle measured 34 KiB gzip (phase 3); a turn stops starting new work near 48 calls or 18 s (io.ts room()) and the cron finishes it.
- Shares the website's D1 (writes `leads`, source 'whatsapp', column `language` from 0011); never
  applies migrations (no migrations_dir). Chats, team questions and learned answers live in Supabase.
- Inbound messages are stored before Meta gets its 200 (Supabase down → 500, Meta retries); one turn
  per client at a time (contacts.busy_until); the */2 cron retries stuck turns and sends the
  10-minute "team will reply" message (lib/business-hours.ts).
- The core path never needs AI: fixed questions per language. AI only extracts, answers from
  approved knowledge, translates team answers and drafts the Q&A for Approve. Groq first; Malayalam,
  Manglish and Kannada are written only by Gemini (busy → fixed text + team). redact() before every
  AI call. Price, deadline or contract questions about their own project always go to the team.
- Team protocol: alerts start with #CODE; swipe-reply or "#CODE text" answers; "#CODE take" / "#CODE bot".
  Outside a member's 24-hour window the bot uses the approved utility template `team_alert`.
- Brief (phase 3): name → business → need → the service's own question (text.ts DETAILS; not for
  "Something else") → websites they like (websites and apps) → timeline; both have a Skip button.
  Voice notes: Groq Whisper (same GROQ_API_KEY). Photos/documents/videos go to the website's R2
  bucket MEDIA under leads/<lead id>/ (private: app/media serves only projects/ and team/; admins get
  them from app/admin/leads/files/[...key]); leads.files and leads.brief from D1 migration 0012.
  One reminder 3 h after a client goes quiet mid-brief (working hours). Published work for the
  service is sent after the brief.
- Team (phase 4): client alerts go in turns (worker.ts alertTurns/route/passOn): first whoever has
  the service ticked in Admin → Team → WhatsApp alerts (D1 bot_team, 0013; the bot's service keys
  live in lib/wa-services.ts so the admin can use them), the others 10 minutes later unless someone
  took it up (Supabase `alerts`); upset/urgent reach everyone not off. Team commands "busy [2h]",
  "off [3d]", "free", "who", "#CODE update: …" (the `project_update` template after 24 h).
  Website form leads reach the team through the bot (leads.wa_alerted_at); relays set
  leads.first_reply_at (Admin → Leads shows the 2-hour promise); a 10 a.m. summary on working days.
- Sales (phase 5): a call the client's way (how:wa|ph|meet → slot:<minutes>), free half hours
  from the Google Calendar (bot/calendar.ts, the GOOGLE_* secrets; without them the team arranges
  it), a Meet link, a reminder 30 min before (Supabase `calls`); "#CODE quote <link>" (lead →
  quoted, their next message goes to the team), "#CODE pay <amount>" (the member confirms; Razorpay
  link or UPI ID, bot/pay.ts); a review request for Won leads (GOOGLE_REVIEW_URL), then one
  referral ask; one revival template after 30 quiet days (REVIVE_TEMPLATE, off by default).
- Admin (phase 6): Admin → WhatsApp (dashboard, answers, settings) and Admin → Leads → Chat read
  Supabase through the bot's private RPC entrypoint (bot/admin.ts BotAdmin; the website's service
  binding BOT, typed in lib/admin/bot.ts): the website holds no Supabase key, and the bot deploys
  first. Pause/away/after-hours and saved replies ("#CODE /code") are D1 bot_settings and
  bot_replies (0015); every bot message to a client is stored at the end of its run (flushOut);
  leads.score (hot = everyone at once) and leads.page; a monthly report on the 1st.
  tests/runtime.mjs maps 'cloudflare:workers' to tests/stubs/cloudflare-workers.mjs.
- Channels (phase 7, bot/channels.ts): a client's id carries its channel ("web:<uuid>", "fb:<psid>",
  "ig:<igsid>"); io.ts wa() sends web replies into Supabase (messages.options holds the buttons)
  and Messenger/Instagram through Meta's Send API (FB_PAGE_TOKEN; quick replies, no templates).
  The website's bubble (components/chat, shown only when NEXT_PUBLIC_WEB_CHAT=1 at build; the
  panel loads on the first tap) talks to the site's own /api/chat, which forwards to the bot over
  the BOT binding (BotAdmin.fetch → worker.ts webChat): one origin, the bot's address never on the
  site, and the bot has no public /chat. It takes only a button of the bot's latest message with
  buttons (never a made-up id), at most 4 KB, and D1 bot_limits (0016, atomic counters) allows 10
  messages a minute per chat and new chats 20 an hour per address (a salted hash) and 100 in all.
  These channels give no number, so the brief ends with the contact step (a WhatsApp number or
  email, read by contactFrom, never by an AI). Their leads are source 'whatsapp' with the channel
  as the page and no WhatsApp consent (CHANNEL_SQL in lib/wa-services.ts counts them apart).
  Instagram texts are cut to 1,000 bytes (channels.ts parts). A team member's reply on Messenger or
  Instagram after 24 hours goes with Meta's HUMAN_AGENT tag (7 days; the bot never uses it).
  Messenger/Instagram webhooks use the same /webhook and app secret.
- Languages (the upgrade): nine reply styles, each language in its script and romanised (en, ml +
  mg Manglish, hi + hg Hinglish, kn + kg Kanglish, ta + tg Tamil/Tanglish). text.ts guessLang reads
  the script, then romanised everyday words (ROMAN_WORDS, weighted), then English; short replies
  never decide, nor does one romanised word in an English sentence (a name). A first message whose
  language and service are clear (text.ts clearService: exactly one service, in words that mean
  it) skips the menu and the language list (fields.lang_auto; "language" changes it and resumes
  the question, the menu or the welcome-back included); a detected
  language follows two clear messages in another one, a chosen one stays. Malayalam, Kannada and
  Tamil styles are written by Gemini first; a voice note never switches the style. Typed commands
  in every language: language, menu, back, cancel (only while the brief is asked, never over a call
  or a quote), talk to a person (a request, not a sentence that mentions one) (text.ts *_ASK). A
  typed number or option title answers the bot's latest buttons only when they are the step's own
  (worker.ts optionFor STEP_TAPS: never a call offer or DELETE MY DATA; numbers need 2+ options);
  a list or buttons Meta refused (not merely slow) go out as numbered text (io.ts orNumbered).
  MONEY lives in lib/wa-services.ts (the admin checks phrases with it). tests/language.test.ts
  holds the real phrases.
- Learning (the upgrade): knowledge has versions (an edit of an approved answer is a new row that
  supersedes the old, kept; worker.ts newVersion), 'archived', and review_at (past it, not
  matched; the end of that day, India time). Every approval (WhatsApp Approve, Admin save or
  "Use it") supersedes approved ones for the same question (≥ SURE); an old Edit prompt never
  brings back a replaced answer, and wins go to the version in use. Regional
  phrases (D1 bot_phrases, 0017; "phrase mg: … = …" or Admin → Settings) are reading hints the AI
  gets when a message holds one (glossary), never facts or prices. AI requests a day in all are
  capped (AI_DAILY_CAP, D1 bot_limits `ai:<day>`); past it, fixed text and the team, never another
  provider; the team's and admin's saves are counted but never blocked. A number a website or
  Messenger visitor typed is never used to erase WhatsApp leads (it is not verified). Admin → WhatsApp → Questions answers open questions (BotAdmin.answerQuestion: relayed
  like a member's reply, a pending draft for Answers); the dashboard shows the bot's health; the
  chat viewer takes a chat over / hands it back and sets the reply language.
- WhatsApp Web (Baileys) instead of the Cloud API (WA_TRANSPORT=baileys, on now; SETUP.md
  step 13): web/gateway (its own package and tsconfig, excluded from the site's tsc and bundles;
  Node 24 runs index.ts directly) holds the WhatsApp Web login and passes each message to the
  bot's /webhook as a Meta-shaped, WA_APP_SECRET-signed webhook; the bot's sends, read receipts,
  file downloads and Admin → WhatsApp → Connection (QR, pairing code, log out; owners only) go to
  the gateway signed the same way (io.ts waPost/gatewayCall/media). Lists and buttons become polls
  with numbered options (gateway/convert.ts toBaileys; a vote comes back as a list tap); no
  templates and no 24-hour window (canText, openWindows). tests/gateway.test.ts tests the
  conversions; bot tests run whole chats through a fake gateway (gw.test).
  Where it runs (owner, 18 Oct): Render's free web service, the laptop as the backup
  (gateway/start.cmd + a cloudflared quick tunnel it starts itself). It registers its own address
  (POST /gateway on the bot: signed, ≤5 min old, https; D1 bot_settings gateway_url, read by io.ts
  gatewayBase, the BAILEYS_URL secret overrides it); the */2 cron pings its /health (keeps Render
  awake). With SUPABASE_URL + SUPABASE_SECRET_KEY the login and open polls are Supabase rows
  (gateway/store.ts, table wa_auth from bot/supabase/009_gateway.sql; Baileys' helpers are passed in
  so the site's tests need no Baileys install), so a restart or a move keeps the link. Never run
  two gateways for one number.
- Admin → WhatsApp → Live (app/admin/whatsapp/page.tsx, refreshes every 15 s): every stage a
  message passes, each green/gold/red with its reason, from BotAdmin.monitor() (keys reported as
  set or not, never values; D1 heartbeats `beat:cron|hook|badsig|sbfail|gw|gwdown` written by
  worker.ts beat()), the QR inline while not linked (owners), where clients are in the brief and the
  latest messages. The WhatsApp section has tabs (app/admin/whatsapp/layout.tsx).
- The admin has its own bar (app/admin/layout.tsx); the public header, footer, embers and smooth
  scrolling never render under /admin (components/layout/public-only.tsx, like ChatBubble and
  Analytics). Shared admin styles live in app/admin/admin.css: `.admin-table.is-stacked` + td
  data-label turns a table into cards under 768 px; titles are 28–40 px; no inline styles.
- When the AI cannot tell what a message means (extract kind "unclear"), the bot asks once, in
  their style (TEXT.unclear); a second time the team gets it as a question, and learning follows.
- Fixed text in bot/text.ts must stay within WhatsApp limits (tests check them): list rows ≤ 10,
  row title ≤ 24, buttons ≤ 3 with titles ≤ 20.

## Commands
- npm run dev              local development (port 3000)
- npm run build            production build
- npm run test:backend     validation/auth/enquiry route regression tests (local fakes)
- node scripts/preflight.mjs  checked OpenNext build in isolated local Worker + browser/enquiry gates
- node scripts/smoke.mjs   GET-only route/revision/admin gate (BASE, EXPECTED_REVISION)
- npx tsc --noEmit         typecheck
- npm run check            headless-Chrome gate: §4.8 audit at 375/768/1440 + the team layers.
                           BASE=http://localhost:3300 for a `next start` build. Screenshots: .check/
- Hero review: /?qa=0.2 (tear down) /?qa=0.36 website /?qa=0.47 WhatsApp /?qa=0.58 n8n
                           /?qa=0.7 quote /?qa=0.81 warranty /?qa=0.99 (snapped back); ?lead=web|wa|n8n|quote|warranty
- npm run db:migrate:local apply migrations/ to the local D1 (needed once before dev/preview)
- npm run preview          the real Worker (worker.ts + bindings) at http://localhost:8787
- npm run cf-typegen       regenerate cloudflare-env.d.ts after changing wrangler.jsonc

## Rules that are easy to break
- Animate only transform, opacity, filter, clip-path and CSS custom properties.
  Never width/height/margin, and never backdrop-filter on animated elements.
- The hero's no-JS / motion-off frame is the finished exploded stack. Each layer's position, tilt
  and scale are CSS variables (--x --y --tilt --s) with server-rendered slot values; GSAP animates
  the same variables, so if you move a slot in lib/teardown.ts, both stay in step.
- Services: MR Signage (TVs/tablets subscription, kind 'signage', /services/digital-signage)
  is last everywhere. Custom quotes use truthful scope-first wording; subscription quotes are per
  screen/month. No fake starting prices or placeholder budget bands.
- Service pages say each fact once (lib/pages.ts): `price`/`timeline` are a few words (the
  "Quotes and timelines" boxes and /services), their conditions live once in `priceNote`; a
  FAQ never restates a card, the price note or another answer.
- Service demos (DemoPlayer): DEMOS[kind] is the intro (builds the finished frame once), then
  FLOWS[kind] keeps the demo working forever as a repeat:-1 timeline: no reset, no fade (plan F).
  Each cycle ends where the next begins; rotating text uses txt() (keeps React's text node) and
  never adds or removes nodes. DemoPlayer snapshots text and classes and restores them, with
  flow.revert(), when motion goes off. Pauses off screen. `npm run check` fails a demo that
  stops changing or fades its box out. Hidden step text: lib/demo-transcripts.ts, keep it true.
- Punch-ins (components/motion/punch-in.tsx): marks with [data-punch] inside a PunchIn are struck
  in once on view; without JS or motion they are simply there.
- "Now" (open/closed, reply-by, forge status) is computed in the browser only: lib/business-hours.ts.
- Live screens (layer-screens.tsx) are FINAL frames; flows play them from start states. Hide
  things until their turn with set(), never a short from() (it snaps back to visible).
- Screen UIs are sized in cqw: the container is the glass / phone screen, never the .ls itself.
- The hero never pins and has no scroll animation (the owner's call): its one timeline plays on
  a clock (teardown.tsx `driver`: tear down, 4.2 s per layer, snap back, hold, loop), only while
  on screen and the tab is visible; a chip seeks the loop to its layer. Every screen shows the
  whole 780 × 760 drawing (phones: callout type sized in screen px). FIT_NOW sets the stage
  scale before first paint; keep its formula in step with fitFor() in lib/teardown.ts.
- Services named in the hero (the callouts) must stay real text in the served HTML.
- Theme: follows the device (next-themes "system"). The lever's choice lasts only while browsing
  (THEME_BOOT: 30 min, renewed per page view, dropped on reload / new visit). The lever swaps
  class + color-scheme itself in one step (one full restyle; no disableTransitionOnChange), holds
  GSAP and the embers during the swap, and on lite devices fades a PAGE_BG veil (opacity only)
  instead of the View Transition circle. Only leaf components may call useTheme (a section that
  reads it re-renders whole on every switch).
- Inline <head> scripts live in lib/boot.ts. A string exported from a 'use client' file reaches
  a Server Component as a client reference, not text.
- Every Server Action and admin route calls requireAdmin()/adminIdentity() itself: actions are
  public POST endpoints. Route handlers use revalidateTag('projects', { expire: 0 }); only
  actions may call updateTag.
- lib/work.ts never reads D1 during `next build`: the dev bindings would bake local test data
  into production pages. But the build must still TAG the pages: getProjects/getTeam/
  getTestimonials go through atBuild (lib/build-cache.ts) at build, or updateTag() never
  re-renders the prerendered home, /work and /team (the admin's edits never showed).
- No page may set `dynamicParams = false`: every page carries a data tag (the root layout reads
  'company'), and once a tag expires (each deploy, each admin save) Next 16 answers such a page
  with 404 (NoFallbackError). Use `dynamicParams = true` + notFound(). `npm run check` fails on
  it. OG image routes are the exception (they read no data, so nothing expires them).
- Never add `export const runtime = 'edge'` (OpenNext uses the Node.js runtime).
- Two Cloudflare-only fixes, keep both: wrangler.jsonc "keep_names": false (esbuild's __name() inside
  next-themes' inline script threw on every page), and worker.ts running HTML through
  lib/doctype-first.ts (cached pages came out with Next's <script noModule> before <!DOCTYPE html>:
  quirks mode). Neither shows under `next start`; test with `npx wrangler dev` after a build.
- Share images use Anybody too: assets/og/Anybody-Wide-*.ttf, cut by scripts/og-fonts.py from
  app/fonts/anybody-latin.woff2 (rerun both scripts when copy gains a character).
- The prior Worker measured 2799.72 KiB gzip and 23 ms startup. Re-measure each release and
  verify current account limits/CPU; startup is not request CPU. A client component's
  `import()` of browser-only code (three.js, Rapier, FlipCard) sits inside
  `if (!process.env.NEXT_RUNTIME)` (team.tsx), or the server bundle takes it too (+1.1 MB).
  Measure: `npx opennextjs-cloudflare build && npx wrangler deploy --dry-run --outdir <tmp>`.
- The public address is legitforge.pages.dev: the Pages project in cf-pages/ serves the static
  folders in cf-pages/_routes.json and forwards the rest to the Worker (service binding SITE).
  A new top-level folder in public/ belongs in that exclude list, or every file in it costs a
  Worker request.
- Binding types: cf-typegen runs with --include-runtime=false. Wrangler's full runtime types
  redeclare fetch, Response and DOM Element and break the browser code. The binding types
  come from cloudflare-bindings.d.ts instead; add a line there for any new binding kind.
- Never edit an applied migration; add migrations/000N_*.sql.
- D1 enforces foreign keys: clear what points at a row before deleting it (lib/admin/db.ts
  deleteProject clears favourites and credits). Image R2 keys are content hashes and can be
  shared by two rows: delete the object only when no row still uses it. One cover per project.
- A lead is stored before its notification. Alerts run after the response; delivery status must
  remain visible when n8n is missing/fails. Never retry an outbound alert blindly without receiving
  workflow idempotency. Mock all enquiry POSTs in browser checks; no real customer/test messages.
- Copy lives in lib/content.ts (home) and lib/pages.ts (inner pages: services, case studies,
  member bios); pages pass it to client components as props.
  Importing content.ts into a 'use client' file ships all of it to the browser.
- Inner pages: app/pages.css + components/pages (PageHead with breadcrumbs, CtaBand, JsonLd).
  Blocks use .page-block on a .wrap: set padding-top only, or you erase .wrap's side padding.
- Home #work is the React Bits AccordionGallery (JS-CSS, vendored: components/react-bits/
  accordion-gallery.jsx, keep its `LF:` additions if you swap in the official file) wired in
  components/work/work-gallery.tsx: expandRatio 0.52, trigger "hover", all panels equal until
  pointed at (defaultIndex -1, the owner's rule). Mouse: hover extends, leaving the row makes them
  equal again, one click opens the project. Touch: first tap opens, a tap on the open panel opens
  the project. The open panel shows a brief description only (client, title, 2-line summary).
  Projects are chosen in Admin → Projects (★ "Show on the home page", admin order; none starred
  → all published: lib/work.ts getHomeProjects). Panels keep data-project-card + .project-cover.
  More than 5 (MANY in work-gallery.tsx): the same panels in one sideways-scrolling row
  (.ag-scroll/.ag-viewport, fixed strip and open widths) that drifts left to right while on
  screen (pauses on hover, keyboard focus, touch and the ← → buttons; rests at the end, glides
  back), with a progress bar and arrows under it. Motion off: no drift.
- Team: any number of people (Admin → Team: add, reorder, remove). One full-bleed strip scrolls
  sideways in every layer. The 3D canvas is full width with headroom (sections.css
  .team-canvas, HEAD in team-lanyards.jsx: keep them equal), its camera follows the strip's
  scrollLeft, and only cards within a column of the view get a band and an atlas.
- Team cards: public/lanyard/card.glb is the React Bits card with its branded texture
  stripped; the art is drawn at runtime by lib/card-art.ts. Don't ship React Bits' lanyard.png.

## Performance on budget phones (measure at 360px with 4-6x CPU throttling before and after)
- Never remove or simplify an animation, the intro, the embers or the Anybody font for speed
  (the owner's rule). Improve how the same thing is built and drawn instead.
- Lite mode: html[data-lite] (LITE_BOOT in lib/boot.ts) for <=3 GB RAM, <=4 cores,
  Data Saver or 2G. Same site; only the order of work changes (data-near rules below, GSAP after
  idle). `?lite=1` / `?lite=0` force it. `npm run check` forces it off; `LITE=1 npm run check` audits it.
- Never write per-frame CSS variables on <html> (the whole page restyles): put them on the element
  that reads them (--scroll-energy lives on .heat-rod).
- Lenis only on fine-pointer screens, imported on demand; use lib/lenis-store.ts, never lenis/react.
- No container queries in the hero: live screens size in --cq (1 % of their screen width).
- No backdrop-filter on phones; no permanent will-change on unpinned layers.
- useGsap setups run one per task (lib/gsap.ts queue). Frames a setup requests (ScrollTrigger's
  full-page refresh after a pin) are held and run one per frame once the queue is empty, so
  pins share one refresh. DemoPlayer builds its timelines only when near the screen.
- The embers canvas starts one frame after first paint (forge-canvas.tsx): reading sizes and
  colours during hydration forced a full restyle. lib/business-hours.ts reuses one formatter.
- Lite phones keep hero cards 3–7 (≤767px) and every demo (≤479px) out of the first layout until
  a plain IntersectionObserver sets data-near (teardown.tsx, demo-player.tsx; placeholder heights
  in sections.css: re-measure them if a demo's phone height changes). Safety nets: motion off, and
  data-lite-all 8 s after load if no observer ran (lib/boot.ts).
- Heat is scoped: each [data-heat] section computes --heat-color/--heat-ink from its own
  --heat (globals.css, attr(data-heat type(<number>)); heat-director.tsx sets it inline where
  typed attr() is missing). Only .site-header/.site-footer/.phone-menu get the current value
  (one IntersectionObserver, written when it changes); heat.value eases for the embers. Never
  write --heat on <html> again: that restyled all ~2,400 elements at every section boundary.
  A new strip between sections that uses heat colours needs its own data-heat.
- Below-the-fold client sections (Compare, LiveTest, Team, Quench) are wrapped in
  HydrateWhenNear (components/motion/hydrate-when-near.tsx): server HTML from the first paint,
  React takes over within 600px. Page-wide observers must re-observe on `lf:hydrated`.
  Don't wrap sections that pin (Process) or anything above the fold.
- Anybody is self-hosted (next/font/local, app/fonts/anybody-latin.woff2, one 44 KB subset, both
  axes trimmed to what we use: weight 400–900, width 88–112 %; the full ranges made the home
  page's first layout 3.5x slower on phones). A weight or width outside them needs subset-font.py. It arrives in time for the first layout, which spares a
  full re-layout on swap. New Latin character in copy → scripts/subset-font.py (check names it).
- content-visibility: only the home sections after the Cleave (globals.css, each with its measured
  height per breakpoint; 2026-09-29, the owner's call). Measured on this page: Lighthouse phone median
  74 -> 83, scrolling unchanged at 4x CPU (no frame over 50 ms, no layout shift). Never the hero or
  the Cleave (a pin); four skipped sections sit above Process, so lib/gsap.ts refreshes ScrollTrigger
  once when each first renders. A new home section or a big height change: re-measure --cv-h.
  (An earlier try that skipped sections and cards everywhere slowed load and scroll.)
- Team section rebuild (server markup + attached flip/drag) was measured and skipped: the whole
  section costs ~240 ms on a lite phone; HydrateWhenNear defers its hydration instead.

## Before saying a task is done
- Typecheck, npm run test:backend, OpenNext build, node scripts/preflight.mjs and production
  read-only smoke pass (browser gate covers 375, 768 and 1440, themes and reduced motion).
- Deploy Worker → invalidate four tags for .next/BUILD_ID → publish the matching Pages assets.
  Capture prior Worker/Pages IDs and a pre-migration D1 bookmark; don't deploy an unchecked rebuild.
- No horizontal overflow at any width; no spacing value outside the 4px scale.

## Staff access (B7, owner policy of 25 Oct 2026)
- Admin → Team (D1 `team_members`) is the ONE roster for WhatsApp and for the Website Admin; every authorized person has the same access, no person, id code, env number or setting is special. Deactivating a member (`setMemberActiveRow`, lib/admin/db.ts) clears their WhatsApp verification, pending code and bound Google account; reactivation restores none of it (a fresh `VERIFY` code and a new Google sign-in are needed).
- WhatsApp staff = an ACTIVE Admin → Team member with a WhatsApp number, and the message comes from exactly that number (WhatsApp reports the sender; the gateway signs the webhook with `WA_APP_SECRET`; a hidden-number LID chat is never staff; lib/staff-verification.ts) + not the studio's own number (Admin → Company). No VERIFY code: the owner removed it on 2026-10-26, so a typo in a saved number gives access to that number's owner (check numbers when saving; saves are audited). `OWNER_WHATSAPP`/`TEAM_WHATSAPP`, `bot_settings.owner_whatsapp`, `team_permissions` and `bot_team` grant nothing. `/dev`: the safe commands for all staff; `/dev fix` and deploy/push/etc. blocked for everyone.
- Website Admin = an active Team member's Google account (`google_email`, bound to `google_sub` by the first sign-in; migration 0027, lib/admin/team-access.ts) or a break-glass `ADMIN_EMAILS` email (audited every sign-in). D1 `admin_emails` grants nothing. No `isOwner`; `requireAdmin()` first in every server action (tests/website-team-access.test.ts).
