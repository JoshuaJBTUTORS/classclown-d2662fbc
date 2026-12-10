import { describe, it, expect } from 'vitest';
import { ukInstant, ukTimeOf, addUkDays, ukDayShift } from './ukWallClock';

describe('UK wall clock across clock changes', () => {
  it('6pm before clocks go back is 17:00 UTC', () => {
    expect(ukInstant('2026-10-22', '18:00').toISOString()).toBe('2026-10-22T17:00:00.000Z');
  });
  it('6pm after clocks go back is 18:00 UTC and still 6pm UK', () => {
    const d = ukInstant('2026-10-29', '18:00');
    expect(d.toISOString()).toBe('2026-10-29T18:00:00.000Z');
    expect(ukTimeOf(d)).toBe('18:00');
  });
  it('weekly step from summer keeps 6pm UK', () => {
    const next = addUkDays('2026-10-22', 7);
    expect(ukTimeOf(ukInstant(next, '18:00'))).toBe('18:00');
  });
  it('6pm after clocks go forward in March is 17:00 UTC', () => {
    expect(ukInstant('2027-04-01', '18:00').toISOString()).toBe('2027-04-01T17:00:00.000Z');
  });
});

describe('moving a whole series to another day', () => {
  it('Friday 1pm to the following Sunday 3pm moves forward 2 days, not back 5', () => {
    expect(ukDayShift(ukInstant('2026-12-11', '13:00'), ukInstant('2026-12-13', '15:00'))).toBe(2);
  });
  it('Sunday to the next day Monday moves forward 1 day', () => {
    expect(ukDayShift(ukInstant('2026-12-13', '15:00'), ukInstant('2026-12-14', '15:00'))).toBe(1);
  });
  it('same day, new time does not move the date', () => {
    expect(ukDayShift(ukInstant('2026-12-11', '13:00'), ukInstant('2026-12-11', '23:30'))).toBe(0);
  });
  it('a move of more than a week keeps only the weekday change', () => {
    expect(ukDayShift(ukInstant('2026-12-11', '13:00'), ukInstant('2026-12-20', '15:00'))).toBe(2);
  });
});
