import type React from 'react';
import { useEffect, useRef } from 'react';
import { telemetryEngine } from '@/shared/lib/stores/telemetry-store';

const BAR_COUNT = 16;

function applyEqualizerBars(barNodes: HTMLCollection, bars: readonly number[]): void {
  const count = Math.min(barNodes.length, bars.length);
  for (let i = 0; i < count; i++) {
    const bar = barNodes.item(i);
    if (bar instanceof HTMLElement) {
      bar.style.transform = `scaleY(${((bars[i] ?? 35) / 100).toFixed(4)})`;
    }
  }
}

/**
 * Isolated Telemetry Equalizer Visualizer (Zero-Re-render Fiber Architecture)
 * Bypasses React Fiber reconciliation via useRef direct DOM mutations for the 16 audio bars.
 * Respects `prefers-reduced-motion: reduce` by settling onto static server snapshot without 60Hz RAF subscription.
 */
export const EqualizerVisualizer: React.FC = () => {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const controller = new AbortController();
    const { signal } = controller;
    const barNodes = container.children;

    const mediaQuery =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;

    let unsubscribe: (() => void) | null = null;

    const syncSubscription = () => {
      if (signal.aborted) return;

      if (mediaQuery?.matches) {
        unsubscribe?.();
        unsubscribe = null;
        applyEqualizerBars(barNodes, telemetryEngine.getServerSnapshot().equalizerBars);
        return;
      }

      if (!unsubscribe) {
        unsubscribe = telemetryEngine.subscribe(() => {
          if (signal.aborted) return;
          applyEqualizerBars(barNodes, telemetryEngine.getSnapshot().equalizerBars);
        });
      }
    };

    syncSubscription();
    mediaQuery?.addEventListener('change', syncSubscription, { signal });

    return () => {
      controller.abort();
      unsubscribe?.();
      unsubscribe = null;
    };
  }, []);

  const initialBars = telemetryEngine.getServerSnapshot().equalizerBars;

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      className="flex items-end justify-between h-12 pt-2 gap-1"
    >
      {Array.from({ length: BAR_COUNT }).map((_, idx) => (
        <div
          key={idx}
          className={`flex-1 h-full origin-bottom rounded-[2px] ${
            idx > 11 ? 'bg-accent-cyan' : 'bg-sky-400/45'
          }`}
          style={{ transform: `scaleY(${((initialBars[idx] ?? 35) / 100).toFixed(4)})` }}
        />
      ))}
    </div>
  );
};
