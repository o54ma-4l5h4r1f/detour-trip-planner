/**
 * Marker markup without inline `style=""` (the Content-Security-Policy forbids style attributes). `html` must be built
 * only from closed sets (class names from enums, numbers, `iconSvg`): never from place names or other data. Styles go
 * through the CSSOM (`element.style`), which CSP allows.
 */
export function markup(html: string, style?: (root: HTMLElement) => void): HTMLElement {
  const holder = document.createElement('div');
  holder.innerHTML = html;
  const root = holder.firstElementChild as HTMLElement;
  style?.(root);
  return root;
}
