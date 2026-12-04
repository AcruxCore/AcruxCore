/**
 * Copies text to the clipboard on any page, secure or not.
 *
 * The Clipboard API exists only in a secure context (HTTPS or `localhost`). A
 * dashboard served over plain HTTP on a LAN address — a self-hosted install, or
 * the dev server opened from a phone — has `navigator.clipboard` undefined, so
 * this falls back to selecting the text in a hidden text box and running the
 * older `copy` command, which browsers still allow from a click.
 *
 * @param text - The text to copy, as is.
 * @returns `true` when one of the two ways copied it, `false` when the browser
 *   refused both (the caller should say so; the text is still on the page).
 */
export async function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Denied (permissions policy, no focus): try the fallback below.
    }
  }
  return copyWithSelection(text);
}

/**
 * The pre-Clipboard-API copy: put the text in an off-screen text box, select
 * it, run `copy`, and remove the box again, giving focus back to where it was.
 */
function copyWithSelection(text: string): boolean {
  const previous = document.activeElement as HTMLElement | null;
  const box = document.createElement('textarea');
  box.value = text;
  box.setAttribute('readonly', '');
  box.style.position = 'fixed';
  box.style.top = '-1000px';
  box.style.opacity = '0';
  document.body.appendChild(box);
  box.focus();
  box.select();
  let ok = false;
  try {
    ok = typeof document.execCommand === 'function' && document.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    box.remove();
    previous?.focus?.();
  }
  return ok;
}
