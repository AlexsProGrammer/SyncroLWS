/** A web address as typed, with `https://` added; null if it is not http or https. */
export function normalizeUrl(text: string): string | null {
  const value = text.trim();
  if (!value || /\s/.test(value)) return null;
  // `localhost:3000` and `example.com:8080` are addresses, `mailto:x` is not.
  const hasScheme = /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(value);
  try {
    const url = new URL(hasScheme ? value : `https://${value}`);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname ? url.href : null;
  } catch {
    return null;
  }
}
