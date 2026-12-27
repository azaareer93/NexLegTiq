import dayjs from 'dayjs';
import type { Dayjs } from 'dayjs';

/** Case, spacing, Arabic diacritics and tatweel, and alef forms set aside: "أحمد" and "احمد" are the same name. */
function normalized(name: string): string {
  return name
    .normalize('NFC')
    .replace(/[\u064B-\u0652\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .toLocaleLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The colleague a suggestion's hint names (D-299), only when exactly one fits: the full name, the first name, or a
 * part of the name of at least three letters. A pick the user can change, never an assignment by itself.
 */
export function matchAssignee(
  hint: string | null,
  people: readonly { readonly id: string; readonly fullName: string }[],
): string | undefined {
  const wanted = hint ? normalized(hint) : '';
  if (wanted.length < 2) return undefined;
  const fits = (fullName: string): boolean => {
    const name = normalized(fullName);
    if (name === wanted || name.split(' ')[0] === wanted) return true;
    return wanted.length >= 3 && ` ${name} `.includes(` ${wanted} `);
  };
  const found = people.filter((person) => fits(person.fullName));
  return found.length === 1 ? found[0]?.id : undefined;
}

/** A suggestion's deadline as a date: the recording day plus its days (D-299), or none. */
export function suggestedDue(recordedAt: string, dueInDays: number | null): Dayjs | null {
  return dueInDays === null ? null : dayjs(recordedAt).startOf('day').add(dueInDays, 'day');
}
