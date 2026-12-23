import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import { freshServerOffsetMs } from '../photos/server-clock.ts';
import { countdownParts } from '../social/model.ts';

/**
 * Time left until `targetMs`, an instant from the SERVER (the circle's shared reveal time), measured on the server's clock when its offset is
 * known and fresh. One timer that wakes only when the visible text changes (once a minute, once a second in the last 90 s); it stops while the
 * app is in the background and recomputes at once on return (a changed time zone or clock needs nothing special: the target is absolute).
 * `onDue` fires once when the time is reached.
 */
export function useCountdown(targetMs: number, onDue?: () => void): { text: string; due: boolean; remainingMs: number } {
  const read = () => targetMs - (Date.now() + (freshServerOffsetMs() ?? 0));
  const [remaining, setRemaining] = useState(read);
  const dueRef = useRef(onDue);
  const fired = useRef(false);
  useEffect(() => {
    dueRef.current = onDue;
  });
  useEffect(() => {
    fired.current = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      const r = targetMs - (Date.now() + (freshServerOffsetMs() ?? 0));
      setRemaining(r);
      if (r <= 0) {
        if (!fired.current) {
          fired.current = true;
          dueRef.current?.();
        }
        return;
      }
      timer = setTimeout(tick, countdownParts(r).nextTickMs + 20);
    };
    tick();
    const sub = AppState.addEventListener('change', (s) => {
      if (timer) clearTimeout(timer);
      timer = undefined;
      if (s === 'active') tick();
    });
    return () => {
      sub.remove();
      if (timer) clearTimeout(timer);
    };
  }, [targetMs]);
  return { text: countdownParts(remaining).text, due: remaining <= 0, remainingMs: Math.max(0, remaining) };
}
