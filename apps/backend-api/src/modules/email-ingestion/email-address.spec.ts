import { EMAIL_TOKEN, fileEmailAddress, newEmailToken, tokenOfAddress } from './email-address';

describe('file email addresses (D-300)', () => {
  it('should make 26-character lower-case base32 tokens that differ every time', () => {
    const tokens = new Set(Array.from({ length: 200 }, () => newEmailToken()));
    expect(tokens.size).toBe(200);
    for (const token of tokens) expect(token).toMatch(EMAIL_TOKEN);
  });

  it('should read the token back from the address, whatever its case or display name', () => {
    const token = newEmailToken();
    const address = fileEmailAddress(token, 'in.example.com');
    expect(address).toBe(`f-${token}@in.example.com`);
    expect(tokenOfAddress(address, 'in.example.com')).toBe(token);
    expect(tokenOfAddress(address.toUpperCase(), 'in.example.com')).toBe(token);
    expect(tokenOfAddress(`"Case file" <${address}>`, 'IN.example.com')).toBe(token);
  });

  it.each([
    ['another domain', (t: string) => `f-${t}@example.com`],
    ['a sub-domain of the intake domain', (t: string) => `f-${t}@x.in.example.com`],
    ['a sub-address', (t: string) => `f-${t}+tag@in.example.com`],
    ['no prefix', (t: string) => `${t}@in.example.com`],
    ['a short token', (t: string) => `f-${t.slice(1)}@in.example.com`],
    ['characters outside base32', (t: string) => `f-${t.slice(1)}1@in.example.com`],
  ])('should refuse %s', (_case, address) => {
    expect(tokenOfAddress(address(newEmailToken()), 'in.example.com')).toBeNull();
  });
});
