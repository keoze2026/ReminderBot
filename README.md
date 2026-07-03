# Pause Reminder Bot

A Telegram bot that watches a group for pause requests and, **one minute before**
each stated time, posts a formatted reminder back to the group.

```
"Pause q15 at 3:30pm"                       ─►  3:29 PM  "Pause Q15 - 3:30 PM EST"
"1768 pause 3:30"                           ─►  3:29 PM  "Pause 1768 - 3:30 PM EST"
"Q15 Pause Time - 3:45 PM EST"              ─►  3:44 PM  "Pause Q15 - 3:45 PM EST"
"Auto pause Q15 at 3:30 and C4v at 4:30"    ─►  3:29 PM  "Pause Q15 - 3:30 PM EST"
                                                4:29 PM  "Pause C4V - 4:30 PM EST"
```

The identifier(s) (`Q15`, `C4v`, `1768`, …) are the "main content"; the time can
be written in almost any form — `3:30`, `3:30pm`, `3:45 PM EST`, `3pm`, `3 PM`,
or a bare `at 3` (→ 3:00).

**A single message may hold several requests, and several ids may share one time:**

```
"Auto pause Q15 at 3:30 and C4v at 4:30"   →  "Pause Q15 - 3:30 PM EST"
                                               "Pause C4V - 4:30 PM EST"
"pause 1626 and 7182 2:07"                 →  "Pause 1626 and 7182 - 2:07 PM EST"
"pause 1626, 7182 at 2:07"                 →  "Pause 1626 and 7182 - 2:07 PM EST"
```

Each id binds to the time that follows it, so ids listed together before one time
are combined into a single reminder, while `<id> at <time>` pairs stay separate.

## Setup

1. Create a bot with [@BotFather](https://t.me/BotFather) and copy the token.
2. Add the bot to your group **as an admin** (so it can read messages and post).
3. Configure it:
   ```bash
   cp .env.example .env
   # then edit .env — set TELEGRAM_BOT_TOKEN and TELEGRAM_GROUPS
   ```
4. Install and run:
   ```bash
   npm install
   npm run dev      # watch mode (tsx)
   # or
   npm run build && npm start
   ```

No `/start` is ever needed — the bot reads every group message automatically.
Because it is a **group admin**, Telegram's privacy mode is bypassed, so it sees
plain messages like `Pause Q15 at 3:30` without them being addressed to it. (If
you'd rather not make it admin, disable privacy mode in @BotFather:
`/setprivacy` → your bot → *Disable*.)

## Running it 24/7

The bot uses long polling, so it just needs a process kept alive. Pick one:

**PM2** (cross-platform — Windows or Linux):
```bash
npm install -g pm2
npm run pm2:start      # build + start under PM2
pm2 save && pm2 startup   # keep it running across reboots (follow the printed command)
pm2 logs pause-reminder-bot
```

**systemd** (Linux VPS): edit and install [`deploy/reminderbot.service`](deploy/reminderbot.service):
```bash
sudo cp deploy/reminderbot.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now reminderbot
```

Both auto-restart the bot if it crashes. Requests that arrive during a brief
restart are caught up automatically (Telegram retains updates ~24h; already-past
times are skipped).

## Configuration

Everything sensitive **and** every message structure lives in `.env` (nothing is
hard-coded). See [`.env.example`](.env.example) for the full, commented list.
Key knobs:

| Variable | Meaning |
| --- | --- |
| `TELEGRAM_BOT_TOKEN` | Bot token from BotFather. |
| `TELEGRAM_GROUPS` | Comma-separated group ids to listen in (empty = every group). |
| `TIMEZONE` | IANA zone used to interpret times and compute "today". |
| `DEFAULT_TZ_LABEL` | Zone label echoed when the message omits one (e.g. `EST`). |
| `REMINDER_LEAD_MIN` | Minutes before the stated time to fire (default `1`). |
| `PAUSE_KEYWORDS` | Words that mark a message as a pause request. |
| `ID_PATTERN` | Regex for the identifier tokens (`Q15`, `C4v`, `1768`, …). |
| `REMINDER_TEMPLATE` | Output format. `{id}` and `{time}` are substituted. |
| `CONSTANT_REMINDERS` | Comma-separated fixed messages posted Mon–Fri (see below). |

### Constant reminders

Beyond the request-driven reminders, the bot can post a fixed set of messages on
its own, **every Monday–Friday**, **one minute before** the time stated inside
each message (same `REMINDER_LEAD_MIN` lead as the rest), to every group in
`TELEGRAM_GROUPS`. Set them comma-separated in `.env`:

```ini
CONSTANT_REMINDERS=Q15 Pause Time - 3:45 PM EST, C4V Pause Time - 4:29 PM EST
```

Each entry is sent **verbatim** (`Q15 …` fires 3:44 PM for a 3:45 pause, `C4V …`
fires 4:28 PM for 4:29). Times follow the same rules as everything else (PM
default, IANA zone from `TIMEZONE`). Weekends are skipped; leave the value empty
to disable. `TELEGRAM_GROUPS` must be set — that's where they're posted.

## Notes

- **Times default to PM in the configured zone** unless the message states
  otherwise (`3:30` → 3:30 PM EST; `9:00 AM` or `3:45 PM EST` override it).
- Minutes are optional: `3pm`, `3 PM`, and `at 3` all mean 3:00. A bare number
  is only read as a time when it carries an am/pm or follows `at`, so a plain
  number like `1768 pause 3` is ignored (write `1768 pause at 3` or `3pm`).
- If a stated time has already passed today, that request is ignored (logged,
  not scheduled).
- Identifiers are upper-cased in the reminder (`q15` → `Q15`, `C4v` → `C4V`).
- A second request for the same id in the same group **reschedules** it.
- `TIMEZONE` (a real IANA zone) drives the actual clock; `DEFAULT_TZ_LABEL` is
  only the text echoed in the reminder. Keep them consistent.
- Scheduled reminders are held in memory, so a restart clears anything not yet
  fired. Telegram's own pending-message backlog is dropped on start.
- Transient network/DNS errors at startup are retried automatically with backoff
  (the process no longer exits on a blip).
- **Run only one instance per bot token.** Telegram allows a single long-polling
  consumer, so two copies fight and log `409 Conflict`. Don't run `npm run dev`
  (or `npm start`) at the same time as the PM2/systemd copy — pick one. A brief
  409 during a restart overlap is normal and self-heals.
