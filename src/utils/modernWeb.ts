/**
 * Modern Web Guidance progressive enhancement utilities:
 * - Conditional input-switch-polyfill loader (only when native <input type="checkbox" switch> is missing)
 * - <dialog closedby="any"> pointerdown/pointerup light-dismiss fallback (Safari)
 * - Top-layer exit animation detection (canTransitionDisplay + supportsTopLayerExit + data-closing)
 */

let switchPolyfillLoaded = false;

export function ensureSwitchPolyfill() {
  if (switchPolyfillLoaded || typeof window === 'undefined') return;
  if (!('switch' in HTMLInputElement.prototype)) {
    switchPolyfillLoaded = true;
    import('input-switch-polyfill').catch(() => {
      // graceful fallback to styled native checkbox
    });
  }
}

let cachedDisplayTransition: boolean | undefined;

export function canTransitionDisplay(): boolean {
  if (cachedDisplayTransition !== undefined) return cachedDisplayTransition;
  if (
    typeof window === 'undefined' ||
    !window.CSS?.supports?.('transition-behavior', 'allow-discrete') ||
    !document.body
  ) {
    return false;
  }
  const probe = document.createElement('div');
  probe.style.cssText =
    'transition: display 1s allow-discrete !important; display: block;';
  document.body.appendChild(probe);
  getComputedStyle(probe).display;
  probe.style.display = 'none';
  cachedDisplayTransition = getComputedStyle(probe).display === 'block';
  probe.remove();
  return cachedDisplayTransition;
}

export function supportsTopLayerExit(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean(window.CSS?.supports?.('overlay', 'auto')) &&
    canTransitionDisplay()
  );
}

export async function closeTopLayerDialog(
  dialog: HTMLDialogElement | null,
  returnValue = '',
): Promise<void> {
  if (!dialog || !dialog.open) return;

  if (!supportsTopLayerExit()) {
    dialog.setAttribute('data-closing', '');
    const animations = dialog.getAnimations({ subtree: true });
    if (animations.length > 0) {
      await Promise.race([
        Promise.allSettled(animations.map((a) => a.finished)),
        new Promise((r) => setTimeout(r, 400)),
      ]);
    }
    if (!dialog.hasAttribute('data-closing')) return;
    dialog.removeAttribute('data-closing');
  }

  if (dialog.open) {
    dialog.close(returnValue);
  }
}

/**
 * Attach Safari fallback for <dialog closedby="any"> (pointerdown + pointerup outside dialog box)
 * and route Esc/cancel through closeTopLayerDialog for smooth exit animations.
 */
export function attachDialogFallbacks(
  dialog: HTMLDialogElement,
  onClosed?: (returnValue: string) => void,
): () => void {
  const isOutside = (e: PointerEvent) => {
    const r = dialog.getBoundingClientRect();
    return (
      e.clientX < r.left ||
      e.clientX > r.right ||
      e.clientY < r.top ||
      e.clientY > r.bottom
    );
  };

  let pressedOutside = false;

  const onPointerDown = (e: PointerEvent) => {
    pressedOutside = isOutside(e);
  };

  const onPointerUp = (e: PointerEvent) => {
    if (pressedOutside && isOutside(e)) {
      closeTopLayerDialog(dialog);
    }
    pressedOutside = false;
  };

  const onCancel = (e: Event) => {
    if (!supportsTopLayerExit()) {
      e.preventDefault();
      closeTopLayerDialog(dialog);
    }
  };

  const onClose = () => {
    const val = dialog.returnValue;
    dialog.returnValue = '';
    onClosed?.(val);
  };

  const needsClosedByFallback =
    typeof HTMLDialogElement !== 'undefined' &&
    !('closedBy' in HTMLDialogElement.prototype);

  if (needsClosedByFallback && dialog.getAttribute('closedby') === 'any') {
    dialog.addEventListener('pointerdown', onPointerDown);
    dialog.addEventListener('pointerup', onPointerUp);
  }
  dialog.addEventListener('cancel', onCancel);
  dialog.addEventListener('close', onClose);

  return () => {
    if (needsClosedByFallback) {
      dialog.removeEventListener('pointerdown', onPointerDown);
      dialog.removeEventListener('pointerup', onPointerUp);
    }
    dialog.removeEventListener('cancel', onCancel);
    dialog.removeEventListener('close', onClose);
  };
}
