// What Noop says while an answer is on its way: a light line that changes every few seconds, so the wait is not a blank.
// The lines are about thinking in general. They never name a step, a file or a tool: nobody reports those here, and a
// made-up one would read as progress.

/** How long one line stays. */
export const LINE_MS = 4200;
/** From here on the wait is long, and every other line says so. */
export const LONG_MS = 45_000;

type Line = readonly [en: string, zh: string];

const FIRST: Line[] = [
  ["Heard you, thinking it over", "听到了，想一想"],
  ["Got it, give me a moment", "收到，容我想想"],
  ["Let me think about that", "这就想，稍等一下"],
];
const LINES: Line[] = [
  ["Listening to it once more, both ears up", "竖起耳朵，再听一遍"],
  ["Getting the story straight", "把来龙去脉理一理"],
  ["Weighing what matters", "掂量一下轻重"],
  ["Arguing with myself, politely", "跟自己辩论一轮"],
  ["Looking for the shortest way to say it", "找一个最短的说法"],
  ["Showing the long words out", "把啰嗦的句子请出去"],
  ["Dusting off the answer", "给答案掸掸灰"],
  ["Sleeves up, tea poured", "挽起袖子，沏好茶"],
  ["Over one more hill", "再翻一座山就到"],
  ["A little closer to the scriptures", "离真经又近了一步"],
];
const LONG: Line[] = [
  ["This one deserves a longer think", "这个问题值得多想一会儿"],
  ["Still on it, not daydreaming", "还在想，没有走神"],
  ["A good answer is on its way, on foot", "好答案在路上，走得有点慢"],
];

/** The line to show `elapsed` ms into the wait that began at `since`: the same one wherever and whenever it is drawn. */
export function waitingLine(since: string, elapsed: number): Line {
  const step = Math.max(0, Math.floor(elapsed / LINE_MS)) || 0;
  // each wait starts somewhere else in the lines
  const seed = Math.floor((Date.parse(since) || 0) / 1000);
  if (step === 0) return FIRST[seed % FIRST.length];
  const long = step - Math.ceil(LONG_MS / LINE_MS);
  if (long >= 0 && long % 2 === 0) return LONG[(long / 2) % LONG.length];
  return LINES[(seed + step) % LINES.length];
}

const seen = new Map<string, number>();
/** When this device first showed the wait that began at `since` by the hub's clock, which may be minutes off this one. */
export function firstSeen(since: string, now = Date.now()): number {
  const known = seen.get(since);
  if (known !== undefined) return known;
  if (seen.size >= 20) seen.delete(seen.keys().next().value!);
  seen.set(since, now);
  return now;
}
