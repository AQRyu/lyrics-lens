import { describe, expect, it } from 'vitest';
import { formatMaskedKeyPreview, maskSecretText } from '../secretMask.ts';

describe('secretMask', () => {
  it('redacts Gemini AIza keys in error strings', () => {
    const fakeKey = 'AIzaSyFakeExampleKey1234567890abcdEFGH';
    const raw = `Request failed for key ${fakeKey} with status 403`;
    expect(maskSecretText(raw)).toBe('Request failed for key [redacted] with status 403');
  });

  it('redacts credential query parameters and headers', () => {
    const urlErr = 'GET https://generativelanguage.googleapis.com/v1beta/models?key=secret_abc_123&pageSize=1 failed';
    expect(maskSecretText(urlErr)).toBe(
      'GET https://generativelanguage.googleapis.com/v1beta/models?key=[redacted]&pageSize=1 failed'
    );

    const headerErr = 'Rejected header x-goog-api-key: my-secret-value-999 and Authorization: Bearer tok_987654321';
    expect(maskSecretText(headerErr)).toBe(
      'Rejected header x-goog-api-key: [redacted] and Authorization: Bearer [redacted]'
    );
  });

  it('redacts explicitly supplied known secrets regardless of format', () => {
    const customSecret = 'custom-token-987654321';
    expect(maskSecretText(`Upstream echoed ${customSecret} twice: ${customSecret}`, [customSecret])).toBe(
      'Upstream echoed [redacted] twice: [redacted]'
    );
  });

  it('respects maxLength when provided', () => {
    const longMsg = 'A'.repeat(400);
    expect(maskSecretText(longMsg, [], 120)).toHaveLength(120);
  });

  it('formats masked last-4 key previews safely', () => {
    expect(formatMaskedKeyPreview('')).toBe('');
    expect(formatMaskedKeyPreview('   ')).toBe('');
    expect(formatMaskedKeyPreview('short')).toBe('••••');
    expect(formatMaskedKeyPreview('AIzaSyFakeExampleKey12345678907xQ2')).toBe('•••••7xQ2');
    expect(formatMaskedKeyPreview('  AIzaSyFakeExampleKey12345678907xQ2  ')).toBe('•••••7xQ2');
  });
});
