import { useEffect, useRef } from 'react';

// Dialogs can stack (for example a lead opened from the activity panel). Only
// the one opened last should react to Escape, so one press closes one dialog.
const openDialogs: symbol[] = [];

export function useEscapeKey(active: boolean, onEscape: () => void) {
  const handler = useRef(onEscape);
  handler.current = onEscape;

  useEffect(() => {
    if (!active) return;
    const id = Symbol('dialog');
    openDialogs.push(id);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (openDialogs[openDialogs.length - 1] !== id) return;
      event.preventDefault();
      handler.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      const index = openDialogs.indexOf(id);
      if (index >= 0) openDialogs.splice(index, 1);
    };
  }, [active]);
}
