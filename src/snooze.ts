// The times a chat can be snoozed until: four hours from now, then those Gmail offers, written as it does.

const SOON = 4 * 3_600_000;
const MORNING = 8;
const EVENING = 18;

/** `hour` o'clock, `days` from now, by this computer's clock. */
const at = (now: Date, days: number, hour: number) =>
  new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour).getTime();

export function snoozeChoices(now = new Date()): { label: string; until: number }[] {
  const day = now.getDay(); // 0 is Sunday.
  const choices = [{ label: "In 4 hours", until: now.getTime() + SOON }];
  if (now.getHours() < EVENING - 1) choices.push({ label: "Later today", until: at(now, 0, EVENING) });
  choices.push({ label: "Tomorrow", until: at(now, 1, MORNING) });
  // From Friday on, Saturday is tomorrow or here.
  if (day >= 1 && day <= 4) choices.push({ label: "This weekend", until: at(now, 6 - day, MORNING) });
  // Monday, unless tomorrow is.
  if (day !== 0) choices.push({ label: "Next week", until: at(now, 8 - day, MORNING) });
  return choices;
}

/** When a chat comes back: the time today, with the day this week, or the date further off. */
export function snoozeWhen(ts: number, now = new Date()): string {
  const d = new Date(ts);
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const days = Math.round((at(d, 0, 0) - at(now, 0, 0)) / 86_400_000);
  if (days === 0) return time;
  if (days > 0 && days < 7) return `${d.toLocaleDateString([], { weekday: "short" })} ${time}`;
  const year = d.getFullYear() === now.getFullYear() ? undefined : "2-digit";
  return `${d.toLocaleDateString([], { month: "short", day: "numeric", year })}, ${time}`;
}
