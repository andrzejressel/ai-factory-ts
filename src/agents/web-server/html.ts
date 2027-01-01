/**
 * Escapes `&`, `<`, `>`, `"` and collapses newlines into spaces so the value can be
 * interpolated into an HTML fragment.
 */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/[\r\n]+/g, ' ');
}
