import {
  signMailgun,
  SIGNATURE_MAX_AGE_SECONDS,
  verifyMailgunSignature,
} from './mailgun-signature';

const KEY = 'ci-only-mailgun-signing-key';
const NOW = Date.UTC(2026, 11, 28, 12, 0, 0);
const at = (offsetSeconds: number) => String(Math.floor(NOW / 1000) + offsetSeconds);

function signed(offsetSeconds = 0, token = 'a'.repeat(50)) {
  const timestamp = at(offsetSeconds);
  return { timestamp, token, signature: signMailgun(KEY, timestamp, token) };
}

describe('verifyMailgunSignature (D-300)', () => {
  it('should accept a fresh signature made with the signing key', () => {
    expect(verifyMailgunSignature(signed(), KEY, NOW)).toBe('valid');
    expect(verifyMailgunSignature(signed(-SIGNATURE_MAX_AGE_SECONDS), KEY, NOW)).toBe('valid');
  });

  it('should refuse another key, a changed token or timestamp, and a malformed signature', () => {
    const good = signed();
    expect(verifyMailgunSignature(good, 'another-signing-key-0000', NOW)).toBe('invalid');
    expect(verifyMailgunSignature({ ...good, token: `${good.token}x` }, KEY, NOW)).toBe('invalid');
    expect(verifyMailgunSignature({ ...good, timestamp: at(1) }, KEY, NOW)).toBe('invalid');
    expect(verifyMailgunSignature({ ...good, signature: 'zz' }, KEY, NOW)).toBe('invalid');
    expect(verifyMailgunSignature({ ...good, timestamp: '-1' }, KEY, NOW)).toBe('invalid');
  });

  it('should call a signature outside the window stale', () => {
    expect(verifyMailgunSignature(signed(-SIGNATURE_MAX_AGE_SECONDS - 1), KEY, NOW)).toBe('stale');
    expect(verifyMailgunSignature(signed(10 * 60), KEY, NOW)).toBe('stale');
  });

  it('should call a post without the three fields missing', () => {
    expect(verifyMailgunSignature({}, KEY, NOW)).toBe('missing');
    expect(verifyMailgunSignature({ ...signed(), signature: '' }, KEY, NOW)).toBe('missing');
  });
});
