/** Bootstrap contextual color names used for status alerts. */
export type AlertVariant = 'success' | 'danger' | 'warning' | 'info' | 'secondary';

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
 * Builds a Bootstrap alert as a single-line HTML fragment for a status container.
 * `message` is escaped, so it is safe to pass user-provided text.
 */
export function alertFragment(variant: AlertVariant, message: string): string {
  return `<div class="alert alert-${variant} mb-0 py-2" role="alert">${escapeHtml(message)}</div>`;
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
