import { inboundEmailConfigured, inboundEmailOf } from './inbound-email-env';

const on = {
  INBOUND_EMAIL_ENABLED: true,
  INBOUND_EMAIL_DOMAIN: 'in.example.test',
  MAILGUN_WEBHOOK_SIGNING_KEY: 'ci-only-mailgun-signing-key',
};

describe('inbound email settings (D-300)', () => {
  it('should give the domain and key only when switched on with both set', () => {
    expect(inboundEmailOf(on)).toEqual({
      domain: 'in.example.test',
      signingKey: 'ci-only-mailgun-signing-key',
    });
    expect(inboundEmailOf({ ...on, INBOUND_EMAIL_ENABLED: false })).toBeNull();
    expect(inboundEmailOf({ ...on, INBOUND_EMAIL_DOMAIN: undefined })).toBeNull();
    expect(inboundEmailOf({ ...on, MAILGUN_WEBHOOK_SIGNING_KEY: undefined })).toBeNull();
  });

  it('should require the domain and key once switched on', () => {
    expect(inboundEmailConfigured(on)).toBe(true);
    expect(inboundEmailConfigured({ INBOUND_EMAIL_ENABLED: false })).toBe(true);
    expect(inboundEmailConfigured({ ...on, INBOUND_EMAIL_DOMAIN: undefined })).toBe(false);
    expect(inboundEmailConfigured({ ...on, MAILGUN_WEBHOOK_SIGNING_KEY: undefined })).toBe(false);
  });
});
