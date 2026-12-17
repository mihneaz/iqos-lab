import { describe, expect, it } from 'vitest';
import { fmtWhen } from './when';

describe('fmtWhen', () => {
  const now = new Date(2026, 11, 17, 15, 40).getTime();
  const at = (d: number, h: number, m: number, y = 2026, mo = 11) => new Date(y, mo, d, h, m);
  it('formats recent and older times', () => {
    expect(fmtWhen(now - 20_000, now)).toBe('just now');
    expect(fmtWhen(now - 5 * 60_000, now)).toBe('5 min ago');
    expect(fmtWhen(at(17, 9, 5), now)).toMatch(/^today at /);
    expect(fmtWhen(at(16, 15, 34), now)).toMatch(/^yesterday at /);
    expect(fmtWhen(at(14, 8, 0), now)).toMatch(/ at /);
    expect(fmtWhen(at(1, 8, 0), now)).not.toMatch(/ at |2026/);
    expect(fmtWhen(at(1, 8, 0, 2025), now)).toMatch(/2025/);
  });
});
