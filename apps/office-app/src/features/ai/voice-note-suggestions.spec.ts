import { matchAssignee, suggestedDue } from './voice-note-suggestions';

const PEOPLE = [
  { id: 'omar', fullName: 'Omar Saleh' },
  { id: 'sara', fullName: 'Sara Haddad' },
  { id: 'samir', fullName: 'Samir Haddad' },
  { id: 'ahmad', fullName: 'أحمد عودة' },
];

describe('voice note suggestions (D-299)', () => {
  it('should preselect the one colleague a hint names, by full name, first name or a whole part', () => {
    expect(matchAssignee('Omar Saleh', PEOPLE)).toBe('omar');
    expect(matchAssignee('  omar ', PEOPLE)).toBe('omar');
    expect(matchAssignee('Saleh', PEOPLE)).toBe('omar');
    // Arabic spelling variants: hamza on the alef, diacritics.
    expect(matchAssignee('احمد', PEOPLE)).toBe('ahmad');
    expect(matchAssignee('أَحْمَد عودة', PEOPLE)).toBe('ahmad');
  });

  it('should preselect nobody when the hint is missing, short, unknown or fits two people', () => {
    expect(matchAssignee(null, PEOPLE)).toBeUndefined();
    expect(matchAssignee('S', PEOPLE)).toBeUndefined();
    expect(matchAssignee('Haddad', PEOPLE)).toBeUndefined();
    expect(matchAssignee('Lina', PEOPLE)).toBeUndefined();
    // Never a part of a word: "Sam" is not "Samir".
    expect(matchAssignee('Sam', PEOPLE)).toBeUndefined();
  });

  it('should date a suggestion from the recording day, or not at all', () => {
    expect(suggestedDue('2026-12-22T07:00:00.000Z', 7)?.format('YYYY-MM-DD')).toBe('2026-12-29');
    expect(suggestedDue('2026-12-22T07:00:00.000Z', 0)?.format('YYYY-MM-DD')).toBe('2026-12-22');
    expect(suggestedDue('2026-12-22T07:00:00.000Z', null)).toBeNull();
  });
});
