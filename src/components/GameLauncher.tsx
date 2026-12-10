import { useEffect, useRef, useState } from 'react';

export default function GameLauncher() {
  const [open, setOpen] = useState(false);
  const closeButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let sequence = '';
    let timer: number | undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target || target.isContentEditable || target.closest('input, textarea, select') || event.metaKey || event.ctrlKey || event.altKey || event.key.length !== 1 || event.repeat) return;
      window.clearTimeout(timer);
      sequence = (sequence + event.key.toLowerCase()).slice(-8);
      if (sequence.endsWith('admin')) {
        // Leave time for the existing admin121 administrator shortcut.
        timer = window.setTimeout(() => {
          sequence = '';
          setOpen(true);
        }, 800);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => { window.removeEventListener('keydown', onKeyDown); window.clearTimeout(timer); };
  }, []);

  useEffect(() => {
    if (!open) return;
    const previousFocus = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeButton.current?.focus();
    return () => { document.body.style.overflow = overflow; previousFocus?.focus(); };
  }, [open]);

  if (!open) return null;
  return <div className="game-overlay" role="dialog" aria-modal="true" aria-label="Car Soccer">
    <div className="game-frame">
      <div className="game-toolbar">
        <strong>Car Soccer</strong>
        <div><button ref={closeButton} type="button" className="btn" onClick={() => setOpen(false)}>Close</button></div>
      </div>
      <iframe title="Car Soccer game" src={`${import.meta.env.BASE_URL}car-soccer/`} allow="fullscreen; gamepad" allowFullScreen />
    </div>
  </div>;
}
