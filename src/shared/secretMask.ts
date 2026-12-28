/**
 * Utilities for masking API keys and tokens in error strings and UI previews.
 */

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Scrubs Gemini API keys, credential query parameters, authorization headers,
 * and any explicitly supplied secret values from error or log strings.
 */
export function maskSecretText(
  raw: string,
  knownSecrets: ReadonlyArray<string | undefined | null> = [],
  maxLength?: number
): string {
  let text = String(raw ?? '');
  if (!text) return '';

  for (const secret of knownSecrets) {
    const trimmed = typeof secret === 'string' ? secret.trim() : '';
    if (trimmed.length >= 8) {
      text = text.replace(new RegExp(escapeRegExp(trimmed), 'g'), '[redacted]');
    }
  }

  text = text
    .replace(/AIza[0-9A-Za-z_-]{16,}/g, '[redacted]')
    .replace(/([?&](?:key|api_key|apikey|token|access_token)=)[^&\s"'<>]+/gi, '$1[redacted]')
    .replace(
      /((?:x-goog-api-key|authorization)\s*[:=]\s*(?:Bearer\s+)?)[^\s"',;}\]]+/gi,
      '$1[redacted]'
    );

  if (typeof maxLength === 'number' && maxLength > 0 && text.length > maxLength) {
    return text.slice(0, maxLength);
  }
  return text;
}

/**
 * Formats a safe, non-reversible UI hint showing only the last 4 characters of a key
 * (e.g. "•••••7xQ2"). Returns "" when no key is set, and "••••" for unusually short keys.
 */
export function formatMaskedKeyPreview(apiKey: string | null | undefined): string {
  const trimmed = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!trimmed) return '';
  if (trimmed.length < 8) return '••••';
  return `•••••${trimmed.slice(-4)}`;
}
