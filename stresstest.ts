/**
 * Stress test — drives the real parsePauses/resolve/displayTime from src/index.ts
 * against a battery of messages. Run:  npx tsx stresstest.ts
 * Uses a fixed "now" so results are deterministic.
 */
import { loadConfig, parsePauses, resolve, displayTime, joinIds } from './src/index';

const config = loadConfig();
const NOW = new Date('2026-07-03T14:00:00Z'); // 10:00 AM America/New_York (EDT)

function run(msg: string): string {
  const pauses = parsePauses(msg, config);
  if (pauses.length === 0) return '· ignored (not a pause request)';
  const lines: string[] = [];
  for (const p of pauses) {
    const r = resolve(p, NOW, config);
    const tz = p.tzLabel ?? config.defaultTzLabel;
    const label = joinIds(p.ids);
    if (!r) {
      lines.push(`⏱  ${label}: stated time already passed today → skipped`);
    } else {
      const fire = new Intl.DateTimeFormat('en-US', {
        timeZone: config.timezone, hour: '2-digit', minute: '2-digit', hour12: true,
      }).format(r.fireAt);
      lines.push(`✓  "Pause ${label} - ${displayTime(r.hour24, r.minute, tz)}"  (fires ${fire})`);
    }
  }
  return lines.join('\n     ');
}

const groups: Record<string, string[]> = {
  'Core formats': [
    'Pause q15 at 3:30pm',
    '1768 pause 3:30',
    'Q15 Pause Time - 3:45 PM EST',
    'Auto pause Q15 at 3:30 and C4v at 4:30',
  ],
  'Multiple campaigns (3+)': [
    'Auto pause Q15 at 3:30, C4v at 4:30 and X9 at 5:15',
    'pause 1768 at 2:00, 1769 at 2:30, 1770 at 3:00, 1771 at 3:30',
  ],
  'AM/PM + noon/midnight edges': [
    'pause 1768 at 9:00 AM',
    'pause Q15 at 11:59 PM',
    'pause Q15 at 12:00 PM',
    'pause Q15 at 12:30',
    'pause Q15 at 12:00 AM',
  ],
  'Timezone handling': [
    'pause Q15 at 3:30 PM PST',
    'pause Q15 at 3:30 EDT',
    'pause Q15 at 3:30 pm blah',
  ],
  'Formatting robustness': [
    'PAUSE Q15 AT 3:30',
    'pause     q15     at    3:30',
    'pause\nQ15\nat 3:30',
    'pause Q15 @ 3:30',
    '3:30 pause Q15',
    '⏸️ pause Q15 at 3:30pm please 🙏',
  ],
  'Identifier edge cases': [
    'pause C4v at 4:30',
    'pause AB12CD at 3:30',
    'pause 999 at 3:30',
    'pause 12 at 3:30',
  ],
  'Should be IGNORED': [
    'Good morning team',
    'pause everyone',
    'meeting at 3:30',
    "let's pause the campaign",
    'pause Q15',
  ],
  'Already passed today (now=10:00 AM)': [
    'pause Q15 at 1:00 AM',
    'pause Q15 at 9:30 AM',
  ],
  'Multiple ids, one shared time (new)': [
    'pause 1626 and 7182 2:07',
    'pause 1626, 7182 2:07',
    'pause 1626 and 7182 at 2:07 PM EST',
    'pause 1626, 7182, 9999 at 3pm',
    'Auto pause 1626 and 7182 at 2:07 and Q15 at 4:30',
    'pause 1626 7182 3:30',
  ],
  'Bare-hour times (new)': [
    'pause Q15 at 3pm',
    'pause Q15 at 3 PM',
    'pause Q15 at 3',
    'pause Q15 at 3 PM EST',
    'Auto pause Q15 at 3 and C4v at 4',
    'pause Q15 at 3pm and C4v at 4pm',
    '1768 pause 3',
    'pause Q15 at 11 am',
  ],
  'Adversarial': [
    'pause Q15 at 25:99',
    'pause Q15 at 3 pm',
    'pause Q15 at 3:30-4:30',
    'pause Q15 at 3:30 and again at 3:30',
  ],
};

console.log(`now = ${NOW.toISOString()} (10:00 AM ${config.timezone})\n`);
for (const [name, msgs] of Object.entries(groups)) {
  console.log(`━━ ${name} ${'━'.repeat(Math.max(0, 50 - name.length))}`);
  for (const m of msgs) {
    console.log(`  "${m.replace(/\n/g, '\\n')}"\n     ${run(m)}`);
  }
  console.log();
}
