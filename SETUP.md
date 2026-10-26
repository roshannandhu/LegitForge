# Legit Forge — accounts, setup and automation plan

Part 1 records where every account, ID and setting lives and what is left to do. Part 2 is the
full plan for the WhatsApp automation system, SEO and launch. The website itself is specified in
`PLAN.md` (§9 covers the original WhatsApp and n8n design; Part 2 here refines it).

**No secrets in this file, ever.** Passwords and tokens live only in a password manager and in
encrypted secret stores (GitHub Actions secrets → Cloudflare). This repository is not a safe place
for them. If a secret is ever pasted into a chat, a file or a screenshot, rotate it.

Last reviewed: 3 October 2026. Current website decisions in `PLAN.md` supersede older release
instructions below. Account IDs record setup context; they do not prove a service is connected.

## Current website release and unverified account setup

The studio site has been deployed at `https://legitforge.pages.dev`: Pages fronts the
`legitforge-web` OpenNext Worker, D1 and R2. The last production browser check passed; a local
admin check was skipped, so it is not evidence of a successful admin sign-in test. Local Wrangler
OAuth has worked through the LegitForge account's membership in the owner's Cloudflare account.
The last inspected GitHub deploy was missing its Cloudflare API token; repair the repository
secrets separately and never copy credentials into this document.

Admin authentication now uses Google ID-token verification, signed sessions and an allow-list,
not Cloudflare Access. Business contact/legal/social details are owned in Admin → Company.
The current site uses a compact homepage, deeper inner-page demonstrations, custom written quotes
and MR Signage last. See `web/README.md` for the checked Worker → cache tags → Pages release order.

Still to verify in the account: custom domain, Google authorised origins for any new domain,
production Turnstile key pair, Web Analytics/Search Console/Business Profile, D1 recovery
retention, admin owner access, current company details and optional Browser Rendering.
The real WhatsApp webhook/bot, n8n deployment, team notifications and AI system below remain
future work. Website enquiry notification is optional and its missing setup must remain visible;
storing an enquiry successfully is not proof that somebody received an alert.

---

## Business

| Item | Value |
|---|---|
| Trade name | Legit Forge |
| Type | Proprietorship (Roshan Raj M) |
| Udyam number | UDYAM-KL-08-0118659 (public; verify on udyamregistration.gov.in) |
| Location | Feroke, Kozhikode, Kerala, India |
| Activities (NIC) | 62012 Web-page designing · 62020 Computer consultancy |
| Business email | legitforge@gmail.com |
| GST | Exempted (below threshold) |

The full address is on the Udyam certificate. Use it **exactly** the same on Meta, Google Business
Profile and the website.

---

## Meta / WhatsApp Cloud API

| Item | Value |
|---|---|
| Business portfolio ID | 554954349988257 |
| App | Legit Forge Bot |
| App ID | 1828060321515264 |
| Use case | Connect with customers through WhatsApp → Integrate with API |
| Test number | +1 555 193 6315 |
| Test Phone number ID | 1407419142444585 |
| WhatsApp Business Account ID | 2890191351360065 |
| API Setup page | https://developers.facebook.com/apps/1828060321515264/whatsapp-business/wa-dev-console/ |
| Graph API version | v25.0 |

The test number can message only the recipient numbers verified on the API Setup page (up to 5).
The real business number is added in "Step 2. Production setup", once the bot works.

---

## Supabase (bot brain: conversations, AI memory, team status, escalations)

| Item | Value |
|---|---|
| Project ref | htnkzplobqoghnuvmyup |
| Region | ap-south-1 (Mumbai) |
| Host (session pooler, IPv4) | aws-0-ap-south-1.pooler.supabase.com |
| Port | 5432 |
| Database | postgres |
| User | postgres.htnkzplobqoghnuvmyup |
| SSL | required |

Use the **session pooler** from n8n. Free projects pause after about a week without activity, so
keep a daily n8n ping or move to Pro before launch.

Website content, form leads and the admin stay in **Cloudflare D1** (see `web/`). WhatsApp leads are
sent to the Worker so every lead appears in `/admin`.

---

## Secrets: where each one lives (never the values)

| Name | What | Stored in |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | Deploys the site | GitHub Actions secret |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare account | GitHub Actions secret |
| `WA_ACCESS_TOKEN` | Meta **permanent** system-user token | Bot Worker secret (`wrangler secret put … -c bot/wrangler.jsonc`) |
| `WA_APP_SECRET` | Meta App settings → Basic → App secret (webhook signatures) | Bot Worker secret |
| `WA_VERIFY_TOKEN` | Random phrase for the Meta webhook check | Bot Worker secret |
| `TELEGRAM_BOT_TOKEN` | Team alert bot (@BotFather) | n8n credentials |
| Supabase database password | Postgres login | Password manager + n8n credentials |
| `N8N_SHARED_KEY`, `N8N_CALLBACK_SECRET` | Worker ↔ n8n authentication | GitHub Actions secret → Cloudflare, and n8n |
| `TEAM_WHATSAPP` | No longer used: WhatsApp staff are the active members of Admin → Team, matched by the sender's WhatsApp number | -- |
| `SUPABASE_SECRET_KEY` | Supabase secret API key (`sb_secret_…`) | Bot Worker secret |
| `GROQ_API_KEY`, `GEMINI_API_KEY` | AI providers for the bot | Bot Worker secret |

Keep a copy of every value in a password manager (for example Bitwarden) under legitforge@gmail.com.

---

## Status

- [x] Udyam registration
- [x] Meta Business portfolio and app
- [x] WhatsApp test number claimed
- [ ] Test message received on a personal phone, and replied "Hi"
- [ ] Meta business verification submitted (Udyam certificate, same name and address)
- [x] Supabase project in Mumbai
- [ ] Supabase database password reset (the first one was exposed in chat)
- [ ] Supabase connector added at claude.ai/customize/connectors
- [ ] n8n: choose Cloud or VPS
- [ ] Telegram team group and alert bot
- [x] Website deployed on Cloudflare Pages → OpenNext Worker
- [ ] Business details and WhatsApp destination reviewed in Admin → Company (owners only)

---

# Part 2 — The plan

## The WhatsApp bot as built (16 Oct 2026) — read this first

The bot is code in `web/bot/` (a separate Cloudflare Worker, `legitforge-bot`), not n8n. It
**supersedes §3–§9 below** (n8n orchestrator, Telegram claim button, Chatwoot, call ladder,
Calendar, the AI gateway chain), which are kept only as background.

**What a client sees:** "Hi" → a menu of our services (or "Something else / chat") → pick a
language (English, Malayalam, Manglish, Hindi, Kannada) → name, business, what they need, when.
They can ask questions at any point: the bot answers from approved answers, or says it is
checking with the team. If nobody answers within 10 minutes it tells them the team will reply
within 2 hours (or after 10 a.m. when closed). STOP stops all messages.

**What the team sees (on your own WhatsApp):**
- `#K7Q2 question · Ravi (Ravi Bakery) · Website · Malayalam` and the question. Swipe-reply with
  the answer (or write `#K7Q2 your answer`). The client gets it in their language.
- Then "Save this for next time?" with **Approve / Edit / Reject**. Only approved answers are
  reused, so the bot learns without repeating a one-off or wrong answer.
- `#K7Q2 new lead (brief complete)` with every detail and a wa.me link. The lead is already in
  Admin → Leads. Swipe-reply to write to the client through the bot.
- `#K7Q2 take` = you chat with them yourself through the bot (their messages come to you);
  `#K7Q2 bot` hands back.
- Send the bot number any message once a day (e.g. "hi"): WhatsApp only allows free alerts to you
  within 24 hours of your last message; otherwise the bot uses the `team_alert` template (small
  charge per message).

**Where things live:** files clients send in the website's R2 bucket `legitforge-media` under
`leads/<lead id>/` (private, 90 days; open them from Admin → Leads); leads in Cloudflare D1 (Admin → Leads, same table as the form); chats,
team questions and learned answers in Supabase (`web/bot/supabase/schema.sql`). AI: Groq and
Google Gemini, both free tiers (the owner's choice). Phone numbers and emails are removed before
anything reaches them. Gemini's free tier may keep what it receives, which Meta's WhatsApp terms
do not allow for chat data: turning on Gemini billing in Google AI Studio fixes this with no code
change, and is recommended before real client traffic.

**Setup, in order** (secret values never go in this file or a chat):
1. Meta app → WhatsApp → API Setup: add both team phones and one spare "client" phone as test
   recipients. Create a system user with a permanent token (`whatsapp_business_messaging`,
   `whatsapp_business_management`); copy the App secret; choose a random verify token.
2. Supabase: SQL editor → paste and run `web/bot/supabase/schema.sql` (a new project). A project
   that already ran an older schema.sql instead runs each new migration once, in order, before the
   new bot is deployed: `002_phase1.sql`, `003_phase2.sql`, `004_phase3.sql`, `005_phase4.sql`, `006_phase5.sql`, … (each says what it
   needs). The website's D1 migrations (e.g. `0012_whatsapp_brief.sql`: the lead's brief and files)
   must also be applied before the bot is deployed (the website deploy does this). Settings → API keys →
   create a secret key (`sb_secret_…`). Reset the database password (the old one was exposed).
3. Google AI Studio and the Groq console: create one API key each; check the model names in
   `web/bot/wrangler.jsonc` still exist.
4. Deploy (`npx wrangler deploy -c bot/wrangler.jsonc` from `web/`, or the GitHub workflow), then
   set the secrets: `npx wrangler secret put <NAME> -c bot/wrangler.jsonc` for WA_ACCESS_TOKEN,
   WA_APP_SECRET, WA_VERIFY_TOKEN,
   SUPABASE_SECRET_KEY, GROQ_API_KEY, GEMINI_API_KEY.
5. Meta → WhatsApp → Configuration: callback URL
   `https://legitforge-bot.roshannandhu1100.workers.dev/webhook`, the verify token, subscribe to
   `messages`.
6. Proofread the Malayalam, Manglish, Hindi and Kannada messages in `web/bot/text.ts`, then load
   the website's FAQ answers: `GEMINI_API_KEY=… SUPABASE_SECRET_KEY=… npx tsx bot/seed.ts`.
7. WhatsApp Manager → templates: a **utility** template `team_alert`, English, body e.g.
   "New Legit Forge enquiry {{1}}: {{2}}. Reply to this message to answer." And a **utility**
   template `project_update`, English, body e.g. "Hi {{1}}, an update on your project from Legit
   Forge: {{2}}" (for "#CODE update: …" after a client's 24-hour window).
   Then Admin → Team → WhatsApp alerts: set each member's services and status for the alerts (only active Team members are alerted) and tick the
   services they should hear about first; the others get each enquiry 10 minutes later.
   Phase 5 templates (Meta refuses bodies that are mostly variables or end with one): **utility**
   `call_reminder` ("Hi {{1}}, this is a reminder from Legit Forge: {{2}} Reply here if you need
   another time."), `review_request` ("Hi {{1}}, thank you for choosing Legit Forge! A short Google
   review would help us a lot: {{2}} Thank you!"), and, only if you want cold leads revived and your
   clients agreed to receive offers on WhatsApp (Meta's policy; each costs the marketing rate), a
   **marketing** template whose name goes in `REVIVE_TEMPLATE` (body with {{1}} = the client's name,
   with Meta's "Stop promotions" button: the bot treats it as STOP).
9. Calls on the Google Calendar (optional; without it the team arranges calls in the chat): in the
   Google Cloud project used for the admin sign-in, enable the Google Calendar API, make an OAuth
   client, publish the consent screen (In production: a Testing app's refresh token stops after 7
   days), and get a refresh token for legitforge@gmail.com with the scopes `calendar.events` and
   `calendar.freebusy` (e.g. the OAuth Playground with your own client). Then
   `npx wrangler secret put GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `GOOGLE_REFRESH_TOKEN`
   with `-c bot/wrangler.jsonc`. `CALENDAR_ID` in bot/wrangler.jsonc is legitforge@gmail.com.
10. Admin → WhatsApp (dashboard, answers, chats) reads the bot through the website's `BOT` service
   binding (web/wrangler.jsonc), so the bot must be deployed first (the GitHub workflow does
   this); before that, those pages say the bot is not reachable. D1 migration 0015 (the site
   deploy applies it) holds the bot's pause switch, away messages and saved replies.
11. Payments and reviews (optional): Razorpay keys as the secrets `RAZORPAY_KEY_ID` and
   `RAZORPAY_KEY_SECRET` (payment links), or your UPI ID in `UPI_ID` (bot/wrangler.jsonc); your
   Google review link in `GOOGLE_REVIEW_URL`. Every payment amount is confirmed by the team member
   in WhatsApp before it is sent.
12. More channels (optional, after WhatsApp is settled). First run bot/supabase/007_phase7.sql and
   008_upgrade.sql in Supabase (008 is needed for WhatsApp too: the contact step, the nine
   languages and answer versions; D1 migrations 0016 and 0017, the chat's limits and the regional
   phrases, come with the site deploy). `AI_DAILY_CAP` in bot/wrangler.jsonc caps AI requests a
   day (1500; past it the bot uses fixed text and the team).
   Website chat bubble: set the GitHub repository variable `WEB_CHAT` to `1` (a laptop deploy:
   `$env:NEXT_PUBLIC_WEB_CHAT = '1'`, README) and redeploy: the bubble appears on every public page,
   talks to the site's /api/chat (the bot over the BOT binding, so the bot's address stays private)
   and answers like WhatsApp, ending with an optional WhatsApp number or email.
   Messenger and Instagram, in this order (messages that arrive before the last step are dropped):
   a. Link the Facebook Page and the Instagram professional account to the Meta app; get
      pages_messaging, instagram_manage_messages and the Human Agent permission approved (a
      person's reply after 24 hours, up to 7 days).
   b. Business settings → System users: assign the Page to the system user with those
      permissions and generate a token that does not expire (a Graph API Explorer token stops
      working after an hour). `npx wrangler secret put FB_PAGE_TOKEN -c bot/wrangler.jsonc`.
   c. `FB_PAGE_ID` = the Page's id; `IG_ACCOUNT_ID` = the id from
      `GET /{page-id}?fields=instagram_business_account` (it starts 1784…, not the public
      Instagram user id). Set both in bot/wrangler.jsonc and deploy the bot.
   d. Only then subscribe the Page and Instagram webhooks (messages) to the same callback URL
      and verify token. The bot logs a missing token or a message for another id.
13. WhatsApp Web instead of Meta's Cloud API (Baileys; the owner's choice for now). The bot stays
   on Cloudflare; a small gateway (web/gateway) holds the WhatsApp Web login: on **Render's free
   plan** (main), with **this laptop as the backup**. Unofficial: WhatsApp may ban a number that
   sends a lot of automated messages (Render is a shared datacenter address, a little riskier than
   home), so use the bot's own SIM, never a personal number, and no bulk messages. Menus show as
   WhatsApp polls (tap an option, or type its number): WhatsApp shows no buttons or lists to WhatsApp Web.
   The gateway tells the bot its own address (POST /gateway, signed), so there is no address to
   copy; the login lives in Supabase, so Render and the laptop share one link (one at a time).
   a. The shared secret: run once (it writes `web/gateway/.env` and copies the secret to the clipboard):
      `node -e "const c=require('crypto'),fs=require('fs'),cp=require('child_process');const d='E:/IMP PROJECT 2/legit forge/web/gateway/';const s=c.randomBytes(24).toString('hex');fs.writeFileSync(d+'.env',fs.readFileSync(d+'.env.example','utf8').replace(/^WA_APP_SECRET=.*/m,'WA_APP_SECRET='+s));cp.execSync('clip',{input:s});console.log('Saved')"`
      Paste it as the bot's secret `WA_APP_SECRET` (Cloudflare → Workers & Pages → legitforge-bot →
      Settings → Variables and Secrets → Add → Secret). Also add `SUPABASE_SECRET_KEY`,
      and, recommended, `GROQ_API_KEY` and `GEMINI_API_KEY` there.
   b. Supabase → SQL editor: run `bot/supabase/009_gateway.sql` (the login's table).
   c. Render (free): sign up with GitHub → New → Web Service → `roshannandhu/LegitForge`, branch
      `main-exh9xw`, Root Directory `web/gateway`, Build `npm install`, Start `npm start`, Instance
      Free, Region Singapore. Environment: `BOT_WEBHOOK_URL`
      (https://legitforge-bot.roshannandhu1100.workers.dev/webhook), `WA_APP_SECRET` (the same),
      `WA_PHONE_NUMBER_ID` = `baileys`, `SUPABASE_URL`, `SUPABASE_SECRET_KEY`. Render gives it a
      fixed https://….onrender.com address and the gateway registers it; the bot pings it every 2
      minutes, which keeps a free service awake (750 free hours a month cover one all month).
   d. Link the number: Admin → WhatsApp → Live (or Connection & QR) shows the QR (owners only). On
      the bot's phone: WhatsApp → Settings → Linked devices → Link a device → scan it. On that same
      phone instead: "Link with a code". Live then shows "Linked as +91…, on Render".
   e. Test from the spare phone: "Hi" → the welcome and a service poll; tap or type 1–9. Live shows
      every stage and the message under Latest messages.
   f. The laptop backup (Render down, or to avoid it): suspend the Render service first, install
      `cloudflared` once (`winget install --id Cloudflare.cloudflared -e`), then double-click
      `web/gateway/start.cmd` (it reads the same `.env`, with `SUPABASE_SECRET_KEY` filled in). It
      opens a free tunnel and registers itself: no new QR. Keep it running (a shortcut in
      `shell:startup`; the laptop must not sleep). Back to Render: close it and resume Render.
   g. Back to the Cloud API: empty `WA_TRANSPORT` and Meta's phone number id in
      `WA_PHONE_NUMBER_ID` (bot/wrangler.jsonc). An optional secret `BAILEYS_URL` overrides the
      registered address.
8. Test from the spare phone (team phones always count as team). Then add the new SIM
   (Production setup), get the display name approved, switch the app to Live, change
   `WA_PHONE_NUMBER_ID` in `web/bot/wrangler.jsonc`, and put the new number in Admin → Company.


## 1. Where the project stands

The website (`web/`) is built: the homepage overview, service pages (websites and web apps,
WhatsApp automation, n8n, SEO, NFC, quotation and warranty system), work and case studies, team
with 3D lanyard cards, blog, contact, legal pages and the admin. Earlier Lighthouse/device results
are recorded in PLAN.md as historical measurements; rerun the release checks after changes.

What does **not** exist yet is the product the site sells: the WhatsApp webhook, the real bot and
the n8n workflows. The database tables for it are ready (`wa_processed`, `wa_optouts`,
`demo_sessions`, `leads`), and the "live test" on the home page is a scripted demo until the bot
is live.

## 2. Rules that shape everything

1. **Official Meta WhatsApp Cloud API only.** Unofficial libraries (Baileys, whatsapp-web.js,
   WAHA, Evolution API) break WhatsApp's terms and get numbers banned, usually for good. The
   business number is printed on the site, cards, NFC tags and Google Business Profile, and we sell
   WhatsApp automation to clients, so a ban is not a risk we can take. Unofficial tools are only for
   experiments on a spare SIM.
2. **Business scope.** Our proposed AI talks only about Legit Forge work and hands everything else
   to a person. Verify the current official Meta AI/use-case terms before building or quoting a bot;
   earlier dates and policy summaries in PLAN.md are historical research, not deployment approval.
3. **Pricing.** Verify Meta's current official rate cards and any gateway charges before quoting
   clients. No date-based allowance or fee claim is assumed here. Keep replies short and complete;
   the proposed internal alert channel is Telegram and still needs setup.
4. **24-hour window.** If a person answers more than 24 hours after the client's last message, only
   an approved template can be sent.
5. **Verification is not a blocker.** The bot is built on the free test number. An unverified
   business can use its real number with lower limits; verification (Udyam certificate) raises them.

## 3. Architecture

| Layer | Tool | Job |
|---|---|---|
| WhatsApp gateway | Cloudflare Worker (`/api/whatsapp/webhook`) | Verifies Meta's signature, answers in under a second, ignores duplicates, handles STOP/START, sends replies. Holds the WhatsApp token |
| Orchestrator | n8n | Routing, AI calls, team alerts, calendar, escalation timers, sheet copy |
| AI | LLM gateway (section 7) | Language detection, classification, extraction, replies, summaries |
| Bot memory | Supabase (Postgres) | Conversations, messages, AI chat memory, team status, escalations, claims, language; pgvector knowledge base of our services |
| Website data | Cloudflare D1 | Projects, team, testimonials, **all leads** (WhatsApp leads are posted to the Worker so `/admin` shows every lead) |
| Team view | Google Sheet | Read-only copy of leads made by n8n. The bot never reads it |
| Team alerts | Telegram group + bot | Summaries with a Claim button; free and instant |
| Urgent calls | Exotel or Plivo (India) or Twilio | Voice call to whoever is on duty |
| Human replies | Chatwoot (recommended) or Meta coexistence | Shared inbox for the API number, assignment, bot on/off per chat |
| Scheduling | Google Calendar (legitforge@gmail.com) | Who is free, and booking discovery calls with a Meet link |

Why D1 and Supabase both: D1 is already wired into the website and admin. n8n cannot reach D1
directly, but it has native Postgres and Supabase nodes and "Postgres Chat Memory" for AI agents.
Each database has one job; no data is kept in both.

## 4. Chat modes

Every conversation is in exactly one mode, stored in Supabase, so the AI and a person never both
reply.

| Mode | Who replies | When |
|---|---|---|
| AI qualifying | AI | Default for requests about our listed services: what they need, budget, timeline, similar work |
| Human | A team member; AI silent | Someone claimed the chat, or the client asked for a person |
| AI on a goal | AI, within limits | Nobody is free or it is after hours, with a goal set by the owner or the default goal |

In every mode the AI never quotes beyond the "from" prices on the site, never promises a deadline,
never accepts a contract and never discusses anything outside our business. It says "our team will
confirm that" and flags the chat.

## 5. Escalation ladder (out-of-catalog and important requests)

1. **Detect.** The AI tags each message: listed service / custom or new service / high value /
   upset client / asked for a person. Everything except "listed service" escalates.
2. **Broadcast.** One Telegram message to the team: who, what they want, budget, language, urgency,
   link to the chat, and a **Claim** button. The first person to claim owns it; the others see
   "Claimed by X".
3. **About 5 minutes unclaimed:** voice call to the on-duty person ("Urgent lead, check Telegram").
4. **About 15 minutes unclaimed:** call the next person. The AI tells the client honestly when a
   specialist will reply and keeps collecting details.
5. **Nobody available or after hours:** the chat switches to "AI on a goal" and the owner gets
   "Any goal for this client?". A reply such as "get their budget and book a call Friday" becomes
   the goal. With no reply in about 10 minutes, the default goal applies: collect a full brief and
   book a call.

Availability comes from Google Calendar free/busy plus `/free`, `/busy` and `/off` commands in the
Telegram group. No calls during quiet hours unless the lead is marked urgent. The ladder is what
keeps the "reply within 2 hours" promise printed on the site (`SITE.replyWithin`).

## 6. Google Calendar

1. **Availability:** each team member shares their calendar with legitforge@gmail.com; n8n reads
   free/busy for routing.
2. **Booking:** the AI offers three real free slots as buttons, creates the event with a Google Meet
   link, and sends the approved `call_reminder` template the day before.

## 7. AI models and the LLM gateway

**Routing.** A small, fast model handles about 90% of the work: language detection,
classification, extraction and short replies. A stronger reasoning model is used only for custom
or out-of-catalog requests, upset clients, high-value deals, low-confidence cases and the team
summary. ("Jev model" in the original idea is read as this stronger model; confirm if a specific
model was meant.)

**Gateway with fallback across different providers.** Cloudflare AI Gateway (logs, caching, rate
limits, fallback; already on Cloudflare) or LiteLLM (open source). Order:

1. Cloudflare Workers AI (free daily allowance)
2. Groq or Cerebras free tier
3. Google Gemini or OpenRouter free models
4. A small paid tier as the last step, so the bot never goes silent
5. Optional: an open model on the n8n server

**Not allowed:** several accounts on the same provider to stretch free limits. It breaks their
terms, and linked accounts get banned together, usually mid-conversation.

**Privacy.** Some free tiers may use prompts for training. Strip phone numbers and personal details
before sending, use free tiers only where their terms allow client data, and name the AI providers
in the privacy policy (India's DPDP Act requires consent and disclosure).

**Consistency.** One shared prompt and output format for every model; every AI output is checked
against the format before use, and an invalid answer moves to the next model.

## 8. Languages

WhatsApp allows three reply buttons, or a list of up to ten rows.

1. Detect the language from the first message and confirm: "Continue in Malayalam?" [Yes]
   [Change language].
2. "Change language" opens a list of the supported languages. The choice is stored per client.
3. The AI replies in that language; **team summaries are always in English**.
4. In Chatwoot a person can write in English and translate before sending (always reviewed, never
   automatic).
5. Templates need Meta approval **per language**. Start with English, Malayalam, Hindi and Tamil,
   then add languages the data asks for.

The website stays English; translating it is a separate project.

## 9. Build phases

| Phase | Scope | Why this order |
|---|---|---|
| 1. Launch basics | Webhook, button bot (PLAN §9.6), form and WhatsApp leads → D1 + Telegram alert, Chatwoot, deploy workflow copies secrets into Cloudflare | Works without AI and powers the site's live test |
| 2. Core idea | AI classification and summaries, Claim button, call ladder, Calendar availability and booking, Supabase memory, Sheet copy | Most of the value |
| 3. Scale | AI on a goal, stronger model routing, gateway fallback chain, languages | Built on real conversation data |

**Measure from day one:** first-reply time (the 2-hour promise), share of chats handed to a person,
AI answers a person had to correct, cost per conversation, chats that became booked calls.

**Productise it.** "AI WhatsApp receptionist with team handoff" is a package to sell under the
WhatsApp automation and n8n services. Build it for Legit Forge first, then write the case study.

## 10. Meta setup, step by step

1. Business portfolio at business.facebook.com (name Legit Forge, email legitforge@gmail.com). Done.
2. Developer account at developers.facebook.com. If Meta blocks changing the email on a new device,
   keep the Facebook account's email; legitforge@gmail.com is set on the portfolio and the app.
   Turn on two-factor authentication.
3. App "Legit Forge Bot", use case "Connect with customers through WhatsApp", "Integrate with API".
   Done.
4. Step 1 "Try it out": generate the temporary token, add a personal number as recipient, send the
   sample template, reply "Hi".
5. Business verification: Security Centre → Start verification, name and address exactly as on the
   Udyam certificate.
6. After the bot works (Step 2 "Production setup"): add the business SIM (not active in the normal
   WhatsApp app), get the display name "Legit Forge" approved, create a system user with a
   permanent token (`whatsapp_business_messaging`, `whatsapp_business_management`), add a payment
   method, set the webhook to `https://<domain>/api/whatsapp/webhook`, submit the `quote_ready`
   and `call_reminder` templates (utility).
7. Every week: quality rating and messaging limits in WhatsApp Manager.

## 11. SEO setup (with legitforge@gmail.com)

The site already has per-page titles and descriptions, canonicals, `sitemap.xml`, `robots.txt`,
structured data, share images and `llms.txt`. What remains is outside the code:

0. **Canonical domain.** The current address is `legitforge.pages.dev`. For a custom domain, add
    it to the Pages project, set the `SITE_URL` repository variable, add its Google authorised
    origin, and re-run the checked release (`web/README.md`).
1. **Google Search Console:** add a **Domain** property, verify it with the TXT record in Cloudflare
   DNS, submit `sitemap.xml`, request indexing for the home page.
2. **Google Business Profile:** primary category "Website designer" plus secondary categories,
   service area (Kozhikode), services, photos, hours; verify; send the review link to every client.
   Name, address and phone exactly as on the Udyam certificate and Meta.
3. **Bing Webmaster Tools:** import from Search Console (submits the sitemap too).
4. **Analytics:** the site is cookie-less by design (Cloudflare Web Analytics). Google Analytics 4
   would need a code change and a privacy policy update.
5. **Fill the business details** in owner-only Admin → Company (legal name, city, country, email, WhatsApp
   number, social links) so the footer, legal pages and structured data are complete.
6. **Check:** Rich Results Test on the home, a service and a case study; share previews on WhatsApp
   and LinkedIn; PageSpeed Insights.

## 12. Next actions

1. Reset the Supabase database password.
2. Finish Meta Step 1 (test message received and replied).
3. Submit Meta business verification with the Udyam certificate.
4. Decide n8n Cloud or VPS.
5. Create the Telegram group and alert bot.
6. Verify the current website deployment, business details and external account setup using the
   runbook; keep GitHub credential repair distinct from local OAuth deployment.
7. Connect the Supabase connector at claude.ai/customize/connectors and start a new session.
8. Build Phase 1: webhook, button bot, lead saving, Telegram alert, secrets in the deploy workflow.
