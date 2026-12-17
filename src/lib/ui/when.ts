/**
 * Friendly time of a past moment: "just now", "5 min ago", "today at 15:34",
 * "yesterday at 15:34", "Mon at 15:34" (within a week), else "16 Dec, 15:34"
 * (with the year when it isn't this year).
 */
export function fmtWhen(at: Date | string | number, now: number = Date.now()): string {
  const d = new Date(at);
  const ms = now - d.getTime();
  if (ms >= 0 && ms < 60_000) return 'just now';
  if (ms >= 0 && ms < 60 * 60_000) return `${Math.floor(ms / 60_000)} min ago`;
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const startOf = (t: number) => {
    const x = new Date(t);
    x.setHours(0, 0, 0, 0);
    return x.getTime();
  };
  const days = Math.round((startOf(now) - startOf(d.getTime())) / 86_400_000);
  if (days === 0) return `today at ${time}`;
  if (days === 1) return `yesterday at ${time}`;
  if (days > 1 && days < 7) return `${d.toLocaleDateString([], { weekday: 'short' })} at ${time}`;
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  const date = d.toLocaleDateString([], {
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
  return `${date}, ${time}`;
}
