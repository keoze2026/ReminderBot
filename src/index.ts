import dotenv from 'dotenv';
import { Bot } from 'grammy';
import type { Chat, Message } from 'grammy/types';

// Load secrets + message structures from the .env file in the project root.
dotenv.config();

// ─────────────────────────────────────────────────────────────────────────────
// Tiny logger
// ─────────────────────────────────────────────────────────────────────────────
type Level = 'debug' | 'info' | 'warn' | 'error';
const LEVELS: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
let threshold = LEVELS.info;

function emit(level: Level, message: string, meta?: unknown): void {
  if (LEVELS[level] < threshold) return;
  const line = `${new Date().toISOString()} [${level.toUpperCase().padEnd(5)}] ${message}`;
  if (level === 'error') meta !== undefined ? console.error(line, meta) : console.error(line);
  else meta !== undefined ? console.log(line, meta) : console.log(line);
}
const log = {
  debug: (m: string, meta?: unknown) => emit('debug', m, meta),
  info: (m: string, meta?: unknown) => emit('info', m, meta),
  warn: (m: string, meta?: unknown) => emit('warn', m, meta),
  error: (m: string, meta?: unknown) => emit('error', m, meta),
};

// ─────────────────────────────────────────────────────────────────────────────
// Config (all read from .env)
// ─────────────────────────────────────────────────────────────────────────────
interface Config {
  botToken: string;
  /** Group ids to listen in; empty = every group the bot is in. */
  groups: string[];
  timezone: string;
  defaultTzLabel: string;
  reminderLeadMs: number;
  pauseKeywords: string[];
  /** Global, case-insensitive — matches every identifier token in a message. */
  idRegex: RegExp;
  reminderTemplate: string;
  /** Fixed messages posted automatically Mon–Fri at the time each one states. */
  constantReminders: string[];
}

const DEFAULT_ID_PATTERN = '(?=[A-Za-z0-9]*[A-Za-z])(?=[A-Za-z0-9]*\\d)[A-Za-z0-9]+|\\d{3,6}';

function required(name: string): string {
  const v = process.env[name];
  if (!v || !v.trim()) {
    throw new Error(`Missing required environment variable: ${name}. See .env.example.`);
  }
  return v.trim();
}
function optional(name: string, fallback: string): string {
  const v = process.env[name];
  return v && v.trim() ? v.trim() : fallback;
}
function keywords(name: string, fallback: string): string[] {
  return optional(name, fallback)
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}
function idList(name: string): string[] {
  return optional(name, '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function loadConfig(): Config {
  const logLevel = optional('LOG_LEVEL', 'info').toLowerCase() as Level;
  if (logLevel in LEVELS) threshold = LEVELS[logLevel];

  const idPattern = optional('ID_PATTERN', DEFAULT_ID_PATTERN);
  const leadMin = Number(optional('REMINDER_LEAD_MIN', '1'));
  if (!Number.isFinite(leadMin) || leadMin < 0) {
    throw new Error('REMINDER_LEAD_MIN must be zero or a positive number.');
  }

  let idRegex: RegExp;
  try {
    // Whole-token, global match so we grab every "Q15" / "C4v" / "1768".
    idRegex = new RegExp(`\\b(?:${idPattern})\\b`, 'gi');
  } catch (e) {
    throw new Error(`ID_PATTERN is not a valid regular expression: ${(e as Error).message}`);
  }

  const config: Config = {
    botToken: required('TELEGRAM_BOT_TOKEN'),
    groups: idList('TELEGRAM_GROUPS'),
    timezone: optional('TIMEZONE', 'America/New_York'),
    defaultTzLabel: optional('DEFAULT_TZ_LABEL', 'EST'),
    reminderLeadMs: leadMin * 60_000,
    pauseKeywords: keywords('PAUSE_KEYWORDS', 'pause'),
    idRegex,
    reminderTemplate: optional('REMINDER_TEMPLATE', 'Pause {id} - {time}'),
    constantReminders: optional('CONSTANT_REMINDERS', '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  };

  if (config.pauseKeywords.length === 0) {
    throw new Error('PAUSE_KEYWORDS must contain at least one phrase.');
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: config.timezone });
  } catch {
    throw new Error(`TIMEZONE "${config.timezone}" is not a valid IANA timezone.`);
  }
  return config;
}

// ─────────────────────────────────────────────────────────────────────────────
// Timezone helpers
// ─────────────────────────────────────────────────────────────────────────────

/** Milliseconds that `timeZone` is offset from UTC at the given instant. */
function tzOffsetMs(timeZone: string, at: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at);
  const map: Record<string, number> = {};
  for (const p of parts) if (p.type !== 'literal') map[p.type] = Number(p.value);
  const hour = map.hour === 24 ? 0 : map.hour;
  const asUtc = Date.UTC(map.year, map.month - 1, map.day, hour, map.minute, map.second);
  return asUtc - at.getTime();
}

/** The Date at which the given wall-clock time occurs in `timeZone`. */
function wallTimeToDate(
  y: number,
  mo: number,
  d: number,
  hour: number,
  minute: number,
  timeZone: string,
): Date {
  const guess = Date.UTC(y, mo - 1, d, hour, minute, 0);
  const offset = tzOffsetMs(timeZone, new Date(guess));
  return new Date(guess - offset);
}

/** Year/month/day of `at` as seen in `timeZone`. */
function ymdInTz(at: Date, timeZone: string): { y: number; mo: number; d: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(at);
  const map: Record<string, number> = {};
  for (const p of parts) if (p.type !== 'literal') map[p.type] = Number(p.value);
  return { y: map.year, mo: map.month, d: map.day };
}

// ─────────────────────────────────────────────────────────────────────────────
// Parsing — a message may hold several "<id> at <time>" pairs.
// ─────────────────────────────────────────────────────────────────────────────

// "8:48", "08:48 AM", "3:45 pm EST", "3:30PM", and bare hours "3pm" / "at 3".
// Minutes are optional; a bare number only counts as a time when it carries an
// am/pm or follows "at" (see findTimes), so ids like "1768" aren't misread.
// The timezone alternative only matches real tz abbreviations, so a following
// word like "and"/"at" is never swallowed into the time span (which would
// corrupt id↔time distances when grouping). Each trailing part carries its own
// optional leading space, so "3:30 EDT" (tz, no am/pm) still captures the zone.
const TIME_RE = /\b(\d{1,2})(?::(\d{2}))?(?:\s*([ap]\.?m\.?))?(?:\s*([ecmp][sd]t|utc|gmt))?/gi;

interface TimeToken {
  index: number;
  end: number;
  hour: number;
  minute: number;
  ampm: 'AM' | 'PM' | null;
  tzLabel: string | null;
}
interface IdToken {
  index: number;
  end: number;
  id: string;
}

/**
 * A resolved pause: one or more identifiers that share a single time. Several
 * ids grouped on one time (e.g. "pause 1626 and 7182 2:07") yield one combined
 * reminder ("Pause 1626 and 7182 - 2:07 PM EST").
 */
interface Pause {
  ids: string[]; // upper-cased, in message order
  hour: number;
  minute: number;
  ampm: 'AM' | 'PM' | null;
  tzLabel: string | null;
}

function findTimes(text: string): TimeToken[] {
  const out: TimeToken[] = [];
  for (const m of text.matchAll(TIME_RE)) {
    if (m.index === undefined) continue;
    const hour = parseInt(m[1], 10);
    const hasMinutes = m[2] !== undefined;
    const minute = hasMinutes ? parseInt(m[2], 10) : 0;
    if (hour > 23 || minute > 59) continue;
    const raw = m[3] ? m[3].replace(/\./g, '').toUpperCase() : null;
    const ampm = raw === 'AM' || raw === 'PM' ? raw : null;
    // A bare number (no ":minutes") is only a time if it has an am/pm or
    // follows "at" — otherwise it's a stray number or an id like "1768".
    const precededByAt = /\bat\s+$/i.test(text.slice(0, m.index));
    if (!hasMinutes && !ampm && !precededByAt) continue;
    const tzLabel = m[4] ? m[4].toUpperCase() : null;
    out.push({ index: m.index, end: m.index + m[0].length, hour, minute, ampm, tzLabel });
  }
  return out;
}

function findIds(text: string, idRegex: RegExp, times: TimeToken[]): IdToken[] {
  const out: IdToken[] = [];
  for (const m of text.matchAll(idRegex)) {
    if (m.index === undefined) continue;
    const start = m.index;
    const end = start + m[0].length;
    // Drop tokens that live inside a time span (e.g. "30pm" from "3:30pm").
    if (times.some((t) => start < t.end && end > t.index)) continue;
    out.push({ index: start, end, id: m[0] });
  }
  return out;
}

/**
 * Bind each identifier to the time that *follows* it — the "<id> at <time>"
 * grammar — so "1626 and 7182 2:07" attaches both ids to 2:07 and
 * "Q15 at 3:30, C4v at 4:30" keeps them apart. An id with no following time
 * (e.g. "3:30 pause Q15") falls back to the last time. Ids sharing a time are
 * grouped together, preserving message order.
 */
function groupByTime(times: TimeToken[], ids: IdToken[]): Map<number, IdToken[]> {
  const groups = new Map<number, IdToken[]>();
  for (const id of ids) {
    let ti = times.findIndex((t) => t.index >= id.end);
    if (ti < 0) ti = times.length - 1; // no following time → last (preceding) one
    const arr = groups.get(ti) ?? [];
    arr.push(id);
    groups.set(ti, arr);
  }
  return groups;
}

export function parsePauses(text: string, config: Config): Pause[] {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!config.pauseKeywords.some((k) => normalized.toLowerCase().includes(k))) return [];

  const times = findTimes(normalized);
  if (times.length === 0) return [];
  const ids = findIds(normalized, config.idRegex, times);
  if (ids.length === 0) return [];

  const groups = groupByTime(times, ids);
  const pauses: Pause[] = [];
  for (let ti = 0; ti < times.length; ti++) {
    const arr = groups.get(ti);
    if (!arr || arr.length === 0) continue;
    arr.sort((a, b) => a.index - b.index);
    // De-dupe ids within a group, keeping first appearance.
    const seen = new Set<string>();
    const idList: string[] = [];
    for (const { id } of arr) {
      const up = id.toUpperCase();
      if (!seen.has(up)) (seen.add(up), idList.push(up));
    }
    const t = times[ti];
    pauses.push({ ids: idList, hour: t.hour, minute: t.minute, ampm: t.ampm, tzLabel: t.tzLabel });
  }
  return pauses;
}

/** Join ids for display: "A", "A and B", "A, B and C". */
export function joinIds(ids: string[]): string {
  if (ids.length <= 1) return ids[0] ?? '';
  if (ids.length === 2) return `${ids[0]} and ${ids[1]}`;
  return `${ids.slice(0, -1).join(', ')} and ${ids[ids.length - 1]}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Scheduling
// ─────────────────────────────────────────────────────────────────────────────

function to24(hour12: number, ampm: 'AM' | 'PM'): number {
  const h = hour12 % 12;
  return ampm === 'PM' ? h + 12 : h;
}

/** Written hour + am/pm → 24h hour, defaulting to PM when am/pm is unstated. */
function hour24Of(hour: number, ampm: 'AM' | 'PM' | null): number {
  if (ampm) return to24(hour, ampm);
  if (hour >= 1 && hour <= 12) return to24(hour, 'PM');
  return hour; // 0 or 13-23, already 24h
}

interface Resolved {
  fireAt: Date; // target minus the lead
  targetAt: Date; // the stated pause time
  hour24: number;
  minute: number;
}

/**
 * Turn a parsed pause into a concrete fire time today, in the configured zone.
 * Times default to PM unless the message states AM/PM. Returns null if the
 * (lead-adjusted) time is already in the past.
 */
export function resolve(pause: Pause, now: Date, config: Config): Resolved | null {
  const { y, mo, d } = ymdInTz(now, config.timezone);

  const hour24 = hour24Of(pause.hour, pause.ampm);
  if (hour24 < 0 || hour24 > 23) return null;

  const targetAt = wallTimeToDate(y, mo, d, hour24, pause.minute, config.timezone);
  const fireAt = new Date(targetAt.getTime() - config.reminderLeadMs);
  if (fireAt.getTime() <= now.getTime()) return null;
  return { fireAt, targetAt, hour24, minute: pause.minute };
}

/** "3:45 PM EST" from a resolved 24h time. */
export function displayTime(hour24: number, minute: number, tzLabel: string): string {
  let h12 = hour24 % 12;
  if (h12 === 0) h12 = 12;
  const ampm = hour24 < 12 ? 'AM' : 'PM';
  return `${h12}:${String(minute).padStart(2, '0')} ${ampm} ${tzLabel}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// Constant reminders — fixed messages posted automatically Mon–Fri.
// ─────────────────────────────────────────────────────────────────────────────

interface ConstantReminder {
  text: string; // the literal message to post
  hour24: number; // time of day, from the message's own text
  minute: number;
}

/** Parse a constant-reminder line, pulling the send-time out of its own text. */
export function buildConstantReminder(text: string): ConstantReminder | null {
  const times = findTimes(text.replace(/\s+/g, ' ').trim());
  if (times.length === 0) return null;
  const t = times[0];
  return { text: text.trim(), hour24: hour24Of(t.hour, t.ampm), minute: t.minute };
}

/** The next Mon–Fri occurrence of a wall time, strictly after `now`. */
export function nextWeekday(
  now: Date,
  hour24: number,
  minute: number,
  timeZone: string,
): Date | null {
  const { y, mo, d } = ymdInTz(now, timeZone);
  for (let off = 0; off <= 7; off++) {
    // Noon-UTC anchor normalises month/DST edges when stepping day-by-day.
    const day = ymdInTz(new Date(Date.UTC(y, mo - 1, d + off, 12)), timeZone);
    const target = wallTimeToDate(day.y, day.mo, day.d, hour24, minute, timeZone);
    if (target.getTime() <= now.getTime()) continue;
    const weekday = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(target);
    if (weekday !== 'Sat' && weekday !== 'Sun') return target;
  }
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Bot
// ─────────────────────────────────────────────────────────────────────────────

function normalizeId(value: string): string {
  return value.replace(/^-100/, '').replace(/^-/, '');
}

interface Scheduled {
  timer: NodeJS.Timeout;
  targetAt: Date;
}

async function main(): Promise<void> {
  const config = loadConfig();

  const allowed = new Set(config.groups.map(normalizeId));
  const inScope = (chat: Chat): boolean => {
    if (chat.type !== 'group' && chat.type !== 'supergroup') return false;
    if (allowed.size === 0) return true;
    return allowed.has(normalizeId(String(chat.id)));
  };

  // Keyed by `${chatId}|${id-set}`; re-sending the same id group reschedules it.
  const scheduled = new Map<string, Scheduled>();

  const bot = new Bot(config.botToken);

  const schedule = (chatId: string, pause: Pause, resolved: Resolved): void => {
    const label = joinIds(pause.ids);
    const key = `${chatId}|${[...pause.ids].sort().join('+')}`;
    const existing = scheduled.get(key);
    if (existing) clearTimeout(existing.timer);

    const tzLabel = pause.tzLabel ?? config.defaultTzLabel;
    const timeText = displayTime(resolved.hour24, resolved.minute, tzLabel);
    const reminder = config.reminderTemplate
      .replace(/\{id\}/g, label)
      .replace(/\{time\}/g, timeText);

    const delay = resolved.fireAt.getTime() - Date.now();
    const timer = setTimeout(() => {
      scheduled.delete(key);
      bot.api
        .sendMessage(chatId, reminder)
        .then(() => log.info(`SENT    ${chatId} | "${reminder}"`))
        .catch((e) => log.error(`Failed to send reminder for ${label}`, e));
    }, Math.max(0, delay));

    scheduled.set(key, { timer, targetAt: resolved.targetAt });
    log.info(
      `SCHEDULED ${label} @ ${timeText} — reminder fires ${resolved.fireAt.toISOString()} ` +
        `(in ${Math.round(delay / 1000)}s)`,
    );
  };

  // ── Constant reminders: post fixed messages Mon–Fri at their stated time ────
  const constantTimers: NodeJS.Timeout[] = [];
  const scheduleConstant = (cr: ConstantReminder): void => {
    const now = new Date();
    // Find the next weekday occurrence whose FIRE moment (target − lead) is still
    // in the future. Skipping past occurrences whose fire time has already
    // passed (e.g. starting inside the 1-minute lead window, or re-arming right
    // after a fire) is what prevents an immediate-refire loop.
    let target: Date | null = null;
    let fireAt = 0;
    let probe = now;
    for (let i = 0; i < 8; i++) {
      const t = nextWeekday(probe, cr.hour24, cr.minute, config.timezone);
      if (!t) break;
      const f = t.getTime() - config.reminderLeadMs;
      if (f > now.getTime()) {
        target = t;
        fireAt = f;
        break;
      }
      probe = new Date(t.getTime() + 60_000); // step past this occurrence, try the next
    }
    if (!target) return;

    const timer = setTimeout(() => {
      for (const chatId of config.groups) {
        bot.api
          .sendMessage(chatId, cr.text)
          .then(() => log.info(`CONSTANT ${chatId} | "${cr.text}"`))
          .catch((e) => log.error(`Failed to send constant reminder "${cr.text}" to ${chatId}`, e));
      }
      scheduleConstant(cr); // re-arm for the next weekday
    }, fireAt - Date.now());
    constantTimers.push(timer);
    log.info(
      `CONSTANT scheduled "${cr.text}" — fires ${new Date(fireAt).toISOString()} ` +
        `(pause ${target.toISOString()})`,
    );
  };

  if (config.constantReminders.length > 0) {
    if (config.groups.length === 0) {
      log.warn('CONSTANT_REMINDERS set but TELEGRAM_GROUPS is empty — nowhere to post them.');
    } else {
      for (const raw of config.constantReminders) {
        const cr = buildConstantReminder(raw);
        if (cr) scheduleConstant(cr);
        else log.warn(`Constant reminder has no recognisable time, skipped: "${raw}"`);
      }
    }
  }

  const handleMessage = (m: Message, chat: Chat): void => {
    try {
      if (!inScope(chat)) return;
      const text = (m.text ?? m.caption ?? '').trim();
      if (!text) return;

      const pauses = parsePauses(text, config);
      if (pauses.length === 0) return;

      const now = new Date();
      for (const pause of pauses) {
        const resolved = resolve(pause, now, config);
        if (!resolved) {
          log.info(`IGNORED ${joinIds(pause.ids)} — stated time already passed for today ("${text}")`);
          continue;
        }
        schedule(String(chat.id), pause, resolved);
      }
    } catch (e) {
      log.error('Error handling message', e);
    }
  };

  // Plain text and captioned media; edits too, so a corrected time reschedules.
  bot.on(['message:text', 'message:caption'], (ctx) => handleMessage(ctx.message, ctx.chat));
  bot.on(['edited_message:text', 'edited_message:caption'], (ctx) =>
    handleMessage(ctx.editedMessage, ctx.chat),
  );
  bot.catch((err) => log.error('Bot error', err));

  const stop = async (signal: string): Promise<void> => {
    log.info(`Received ${signal}, shutting down...`);
    for (const { timer } of scheduled.values()) clearTimeout(timer);
    scheduled.clear();
    for (const timer of constantTimers) clearTimeout(timer);
    try {
      await bot.stop();
    } catch (e) {
      log.error('Error during shutdown', e);
    }
    process.exit(0);
  };
  process.once('SIGINT', () => void stop('SIGINT'));
  process.once('SIGTERM', () => void stop('SIGTERM'));

  // A transient network/DNS blip (e.g. ENOTFOUND api.telegram.org) at startup
  // should not kill the bot — keep retrying the connection with backoff.
  for (let attempt = 1; ; attempt++) {
    try {
      const me = await bot.api.getMe();
      log.info(
        `Bot @${me.username} ready. Timezone ${config.timezone}, lead ${config.reminderLeadMs / 60000}m. ` +
          `Groups: ${config.groups.join(', ') || 'all groups it is in'}.`,
      );

      // Long polling: no public URL/webhook or /start needed. drop_pending_updates
      // is false so pause requests sent during a brief restart (Telegram keeps
      // updates ~24h) are caught up automatically — already-passed times are
      // skipped by resolve(), so catching up is safe. grammy retries transient
      // polling errors internally; this loop covers the initial connect.
      await bot.start({
        drop_pending_updates: false,
        allowed_updates: ['message', 'edited_message'],
        onStart: (info) => log.info(`@${info.username} is live and listening for pause requests.`),
      });
      return; // bot.start only resolves after a clean stop() — we're done.
    } catch (e) {
      // Make sure this instance isn't left half-polling before we retry.
      try {
        await bot.stop();
      } catch {
        /* not running — fine */
      }
      const is409 = (e as { error_code?: number })?.error_code === 409;
      const delayMs = is409 ? 10_000 : Math.min(60_000, 2_000 * attempt);
      const hint = is409
        ? 'another instance is polling this bot token (409 Conflict) — ensure only one is running'
        : `connection attempt ${attempt} failed`;
      log.error(`${hint}; retrying in ${delayMs / 1000}s`, e);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
}

// Only launch the bot when run directly (`node dist/index.js`), so tests can
// import the pure functions above without starting a poller.
if (require.main === module) {
  main().catch((e) => {
    log.error('Fatal error', e);
    process.exit(1);
  });
}
