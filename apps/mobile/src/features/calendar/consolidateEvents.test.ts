import { describe, expect, it } from 'vitest';
import { consolidateEvents } from './consolidateEvents';

const day = (d: number, h?: number) => new Date(2026, 11, d, h ?? 0, 0, 0, 0).getTime();

describe('consolidateEvents', () => {
  it('folds same-day all-day to-dos into the timed occasion (the Depo case)', () => {
    const out = consolidateEvents([
      { title: 'Nopirkt tualetes papīru', startAt: day(8), allDay: true, note: '' },
      { title: 'Nopirkt sunītim barību', startAt: day(8), allDay: true, note: '' },
      { title: 'Nopirkt kafiju', startAt: day(8), allDay: true, note: '' },
      { title: 'Aizbraukt uz veikalu Depo', startAt: day(8, 21), allDay: false, note: '' },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]!.title).toBe('Aizbraukt uz veikalu Depo');
    expect(out[0]!.note).toBe('Nopirkt tualetes papīru; Nopirkt sunītim barību; Nopirkt kafiju');
  });

  it('does not repeat items the note already lists', () => {
    const out = consolidateEvents([
      { title: 'Depo', startAt: day(8, 21), allDay: false, note: 'Nopirkt kafiju, tualetes papīru' },
      { title: 'Nopirkt kafiju', startAt: day(8), allDay: true, note: '' },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]!.note).toBe('Nopirkt kafiju, tualetes papīru');
  });

  it('keeps all-day items on days without a timed event, and other days untouched', () => {
    const events = [
      { title: 'Projekta deadline', startAt: day(12), allDay: true, note: '' },
      { title: 'Zobārsts', startAt: day(9, 10), allDay: false, note: '' },
      { title: 'Rēķins', startAt: day(15), allDay: true, note: '' },
    ];
    expect(consolidateEvents(events)).toEqual(events);
  });

  it('keeps several timed events on the same day separate, folding into the earliest', () => {
    const out = consolidateEvents([
      { title: 'Call', startAt: day(8, 15), allDay: false, note: '' },
      { title: 'Lunch', startAt: day(8, 12), allDay: false, note: '' },
      { title: 'Prep slides', startAt: day(8), allDay: true, note: '' },
    ]);
    expect(out.map((e) => e.title)).toEqual(['Call', 'Lunch']);
    expect(out[1]!.note).toBe('Prep slides');
  });
});
