/**
 * Escapes `&`, `<`, `>`, `"` and collapses newlines into spaces so the value can be
 * interpolated into a single-line Datastar HTML fragment.
 */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/[\r\n]+/g, ' ');
}

/**
 * Builds a Datastar `datastar-patch-elements` event that replaces the contents of
 * `selector` with `html`. `html` must be a single line.
 */
export function patchElementsEvent(selector: string, html: string): string {
  return (
    'event: datastar-patch-elements\n' +
    `data: selector ${selector}\n` +
    'data: mode inner\n' +
    `data: elements ${html}\n\n`
  );
}
