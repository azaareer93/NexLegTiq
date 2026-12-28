import { quarantineReason } from './email-intake';

describe('the sender rule (D-300)', () => {
  const ok = { fileArchived: false, spamFlagged: false, senderIsUser: true, senderVerified: true };

  it("should take in an active office user's vouched-for, clean mail", () => {
    expect(quarantineReason(ok)).toBeNull();
  });

  it.each([
    [{ ...ok, senderIsUser: false }, 'UNKNOWN_SENDER'],
    [{ ...ok, senderVerified: false }, 'UNVERIFIED_SENDER'],
    [{ ...ok, spamFlagged: true }, 'SPAM'],
    [{ ...ok, fileArchived: true }, 'FILE_ARCHIVED'],
    // The first reason that applies is the one the OM reads.
    [
      { fileArchived: true, spamFlagged: true, senderIsUser: false, senderVerified: false },
      'FILE_ARCHIVED',
    ],
    [{ ...ok, spamFlagged: true, senderIsUser: false }, 'SPAM'],
  ] as const)('should hold %j as %s', (facts, reason) => {
    expect(quarantineReason(facts)).toBe(reason);
  });
});
