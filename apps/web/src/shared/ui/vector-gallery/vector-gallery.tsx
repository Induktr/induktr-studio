import {
  useState,
  useEffect,
  useCallback,
  useRef,
  useSyncExternalStore,
} from 'react';
import type { SyntheticEvent } from 'react';
import { createCompositeSignal } from '../../lib/async/index';
import {
  type AffineMatrix,
  type Dimensions2D,
  type Point2D,
  getMatrixScale,
  zoomAroundAnchor,
  clampMatrixTranslation,
  stabilizeSubpixelDisplacement,
  toCSSMatrix,
} from './index';
import {
  createVectorGalleryStore,
  type VectorGalleryStore,
  type VectorGalleryProps,
} from './index';

interface VectorGalleryComponentProps extends Omit<VectorGalleryProps, 'store'> {
  readonly store?: VectorGalleryStore;
}

export function VectorGallery({
  src,
  alt = 'Vector gallery viewer',
  className = '',
  style,
  minZoom = 0.1,
  maxZoom = 15.0,
  initialZoom = 1.0,
  zoomStep = 1.25,
  showStatusOverlay = true,
  enableWheelZoomWithoutCtrl = false,
  padding = 0,
  onTransformChange,
  children,
  store: externalStore,
}: VectorGalleryComponentProps) {
  // Store instance: external or co-located instance (React Compiler safe lazy state)
  const [internalStore] = useState<VectorGalleryStore>(
    () => externalStore ?? createVectorGalleryStore({ initialZoom }),
  );
  const store = externalStore ?? internalStore;

  // Synchronous, tear-free state read for React and external subscribers
  const state = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getServerSnapshot,
  );

  // DOM element references
  const containerRef = useRef<HTMLElement>(null);
  const contentWrapperRef = useRef<HTMLDivElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [retryState, setRetryState] = useState<{ src: string; count: number }>({
    src,
    count: 0,
  });
  const retryCount = retryState.src === src ? retryState.count : 0;
  const hasError = failedSrc === src;
  const resolvedSrc =
    retryCount > 0 && !src.startsWith('data:') && !src.startsWith('blob:')
      ? `${src}${src.includes('?') ? '&' : '?'}_retry=${retryCount}`
      : src;

  // Status overlay text refs
  const zoomLabelRef = useRef<HTMLSpanElement>(null);
  const coordsLabelRef = useRef<HTMLSpanElement>(null);
  const statusAriaLiveRef = useRef<HTMLDivElement>(null);

  // Active component root signal and gesture cleanup references
  const activeRootSignalRef = useRef<AbortSignal | null>(null);
  const gestureCleanupRef = useRef<(() => void) | null>(null);

  // Pointer tracking
  const activePointersRef = useRef<Map<number, Point2D>>(new Map());
  const lastPanPointRef = useRef<Point2D | null>(null);
  const prevPinchDistanceRef = useRef<number>(0);
  const prevPinchCenterRef = useRef<Point2D | null>(null);

  // Viewport & Content dimensions
  const containerDimsRef = useRef<Dimensions2D & { left?: number; top?: number }>({ width: 0, height: 0, left: 0, top: 0 });
  const contentDimsRef = useRef<Dimensions2D>({ width: 0, height: 0 });

  // Callback ref synchronized outside render phase (React Compiler safe)
  const onTransformChangeRef = useRef(onTransformChange);
  useEffect(() => {
    onTransformChangeRef.current = onTransformChange;
  }, [onTransformChange]);

  /**
   * Updates target matrix with optional container clamping and schedules rAF flush.
   */
  const updateMatrix = useCallback(
    (newMatrix: AffineMatrix, clamp = true, allowElastic = false) => {
      let m = newMatrix;
      if (
        clamp &&
        containerDimsRef.current.width > 0 &&
        contentDimsRef.current.width > 0
      ) {
        m = clampMatrixTranslation(
          newMatrix,
          containerDimsRef.current,
          contentDimsRef.current,
          {
            padding,
            centerWhenSmaller: true,
            maxHypotenuseOverscroll: allowElastic ? 35 : 0,
          },
        );
      }
      const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
      store.scheduleMatrix(m, dpr);
    },
    [padding, store],
  );

  /**
   * Finalizes clamp to ensure boundaries strictly snap to safe bounding box.
   */
  const finalizeClamp = useCallback(() => {
    const curTarget = store.getSnapshot().targetMatrix;
    if (
      containerDimsRef.current.width > 0 &&
      contentDimsRef.current.width > 0
    ) {
      const strictlyClamped = clampMatrixTranslation(
        curTarget,
        containerDimsRef.current,
        contentDimsRef.current,
        {
          padding,
          centerWhenSmaller: true,
          maxHypotenuseOverscroll: 0,
        },
      );
      const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
      store.scheduleMatrix(strictlyClamped, dpr);
    }
  }, [padding, store]);

  /**
   * Centers the content inside the container at a specified scale factor.
   */
  const centerContent = useCallback(
    (scale = initialZoom) => {
      const containerW = containerDimsRef.current.width;
      const containerH = containerDimsRef.current.height;
      const contentW = contentDimsRef.current.width;
      const contentH = contentDimsRef.current.height;

      const clampedScale = Math.min(Math.max(scale, minZoom), maxZoom);
      const scaledW = contentW * clampedScale;
      const scaledH = contentH * clampedScale;

      const tx = containerW > 0 ? (containerW - scaledW) / 2 : 0;
      const ty = containerH > 0 ? (containerH - scaledH) / 2 : 0;

      const resetMatrix: AffineMatrix = [clampedScale, 0, 0, clampedScale, tx, ty];
      const strictlyClamped =
        containerW > 0 && contentW > 0
          ? clampMatrixTranslation(
              resetMatrix,
              containerDimsRef.current,
              contentDimsRef.current,
              { padding, centerWhenSmaller: true, maxHypotenuseOverscroll: 0 },
            )
          : resetMatrix;

      const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
      store.commitMatrix(strictlyClamped, dpr);
    },
    [initialZoom, minZoom, maxZoom, padding, store],
  );

  /**
   * Zooms around a specific anchor point (cursor or center) by a relative multiplier.
   */
  const zoomAtPoint = useCallback(
    (anchorX: number, anchorY: number, factor: number) => {
      const currentTarget = store.getSnapshot().targetMatrix;
      const currentScale = getMatrixScale(currentTarget);
      const newScale = Math.min(Math.max(currentScale * factor, minZoom), maxZoom);
      if (newScale === currentScale) return;

      const effectiveFactor = newScale / currentScale;
      const newMatrix = zoomAroundAnchor(
        currentTarget,
        anchorX,
        anchorY,
        effectiveFactor,
      );
      updateMatrix(newMatrix, true, false);
    },
    [minZoom, maxZoom, store, updateMatrix],
  );

  /**
   * Synchronize Real DOM updates and external callbacks via store subscription
   */
  useEffect(() => {
    return store.subscribe(() => {
      const s = store.getSnapshot();
      if (contentWrapperRef.current) {
        contentWrapperRef.current.style.transform = toCSSMatrix(s.matrix);
      }
      if (onTransformChangeRef.current) {
        const [a, b, c, d, tx, ty] = s.matrix;
        onTransformChangeRef.current([a, b, c, d, tx, ty], {
          zoom: getMatrixScale(s.matrix),
          x: tx,
          y: ty,
        });
      }
    });
  }, [store]);

  /**
   * Pointer Move — Dragging and pinch zoom synchronized with rAF
   */
  const handlePointerMove = useCallback(
    (e: PointerEvent) => {
      if (!activePointersRef.current.has(e.pointerId)) return;

      activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const currentTarget = store.getSnapshot().targetMatrix;

      // Multi-touch Pinch to Zoom
      if (activePointersRef.current.size >= 2) {
        const pts = Array.from(activePointersRef.current.values());
        const p1 = pts[0];
        const p2 = pts[1];
        if (!p1 || !p2 || !containerRef.current) return;

        const currentDist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        const currentCenter = {
          x: (p1.x + p2.x) / 2,
          y: (p1.y + p2.y) / 2,
        };

        if (prevPinchDistanceRef.current > 0) {
          const factor = currentDist / prevPinchDistanceRef.current;
          const currentScale = getMatrixScale(currentTarget);
          const newScale = Math.min(Math.max(currentScale * factor, minZoom), maxZoom);
          const effectiveFactor = newScale / currentScale;

          const anchorX = currentCenter.x - (containerDimsRef.current.left ?? 0);
          const anchorY = currentCenter.y - (containerDimsRef.current.top ?? 0);

          let next = zoomAroundAnchor(currentTarget, anchorX, anchorY, effectiveFactor);

          if (prevPinchCenterRef.current) {
            const centerDx = currentCenter.x - prevPinchCenterRef.current.x;
            const centerDy = currentCenter.y - prevPinchCenterRef.current.y;
            next = [next[0], next[1], next[2], next[3], next[4] + centerDx, next[5] + centerDy];
          }

          updateMatrix(next, true, true);
        }

        prevPinchDistanceRef.current = currentDist;
        prevPinchCenterRef.current = currentCenter;
        return;
      }

      // Single Pointer Pan
      if (lastPanPointRef.current) {
        const currentPoint = { x: e.clientX, y: e.clientY };
        const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
        const stabilized = stabilizeSubpixelDisplacement(
          currentPoint,
          lastPanPointRef.current,
          0.05,
          dpr,
        );

        const dx = stabilized.x - lastPanPointRef.current.x;
        const dy = stabilized.y - lastPanPointRef.current.y;

        if (dx !== 0 || dy !== 0) {
          const cur = currentTarget;
          const nextMatrix: AffineMatrix = [
            cur[0],
            cur[1],
            cur[2],
            cur[3],
            cur[4] + dx,
            cur[5] + dy,
          ];
          updateMatrix(nextMatrix, true, true);
          lastPanPointRef.current = currentPoint;
        }
      }
    },
    [minZoom, maxZoom, store, updateMatrix],
  );

  /**
   * Pointer Up / Cancel — Release pointer capture, clean gesture stream, and snap safely
   */
  const handlePointerUp = useCallback(
    (e: PointerEvent) => {
      activePointersRef.current.delete(e.pointerId);
      try {
        if (containerRef.current?.hasPointerCapture(e.pointerId)) {
          containerRef.current.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore
      }

      if (activePointersRef.current.size === 0) {
        store.setDragging(false);
        lastPanPointRef.current = null;
        prevPinchDistanceRef.current = 0;
        prevPinchCenterRef.current = null;

        // Clean up gesture stream
        gestureCleanupRef.current?.();
        gestureCleanupRef.current = null;

        finalizeClamp();
      } else if (activePointersRef.current.size === 1) {
        const remaining = Array.from(activePointersRef.current.values())[0];
        if (remaining) {
          lastPanPointRef.current = remaining;
        }
        prevPinchDistanceRef.current = 0;
        prevPinchCenterRef.current = null;
      }
    },
    [finalizeClamp, store],
  );

  /**
   * Pointer Down — Captures pointer and starts gesture stream
   */
  const handlePointerDown = useCallback(
    (e: PointerEvent) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      const container = containerRef.current;
      if (!container) return;

      try {
        container.setPointerCapture(e.pointerId);
        const rect = container.getBoundingClientRect();
        containerDimsRef.current = {
          width: containerDimsRef.current.width || rect.width,
          height: containerDimsRef.current.height || rect.height,
          left: rect.left,
          top: rect.top,
        };
      } catch {
        // Ignore unsupported capture in headless/test environments
      }

      activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      store.setDragging(true);

      if (activePointersRef.current.size === 1) {
        lastPanPointRef.current = { x: e.clientX, y: e.clientY };

        // Compose gesture controller stream from component root signal
        gestureCleanupRef.current?.();
        const { signal: gestureSignal, cleanup: gestureCleanup } =
          createCompositeSignal(activeRootSignalRef.current);
        gestureCleanupRef.current = gestureCleanup;

        if (typeof window !== 'undefined') {
          window.addEventListener('pointermove', handlePointerMove, {
            signal: gestureSignal,
          });
          window.addEventListener('pointerup', handlePointerUp, {
            signal: gestureSignal,
          });
          window.addEventListener('pointercancel', handlePointerUp, {
            signal: gestureSignal,
          });
        }
      } else if (activePointersRef.current.size === 2) {
        const pts = Array.from(activePointersRef.current.values());
        const p1 = pts[0];
        const p2 = pts[1];
        if (p1 && p2) {
          prevPinchDistanceRef.current = Math.hypot(p2.x - p1.x, p2.y - p1.y);
          prevPinchCenterRef.current = {
            x: (p1.x + p2.x) / 2,
            y: (p1.y + p2.y) / 2,
          };
        }
        lastPanPointRef.current = null;
      }
    },
    [handlePointerMove, handlePointerUp, store],
  );

  /**
   * Keyboard Navigation
   */
  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      const isCtrl = e.ctrlKey || e.metaKey;

      if (isCtrl) {
        if (e.key === '+' || e.key === '=' || e.code === 'NumpadAdd') {
          e.preventDefault();
          const cx = containerDimsRef.current.width / 2;
          const cy = containerDimsRef.current.height / 2;
          zoomAtPoint(cx, cy, zoomStep);
          return;
        }

        if (e.key === '-' || e.key === '_' || e.code === 'NumpadSubtract') {
          e.preventDefault();
          const cx = containerDimsRef.current.width / 2;
          const cy = containerDimsRef.current.height / 2;
          zoomAtPoint(cx, cy, 1 / zoomStep);
          return;
        }

        if (e.key === '0' || e.code === 'Numpad0') {
          e.preventDefault();
          centerContent(initialZoom);
          return;
        }
      }

      // Accessible arrow key panning
      const step = e.shiftKey ? 60 : 25;
      let dx = 0;
      let dy = 0;
      if (e.key === 'ArrowUp') dy = step;
      else if (e.key === 'ArrowDown') dy = -step;
      else if (e.key === 'ArrowLeft') dx = step;
      else if (e.key === 'ArrowRight') dx = -step;

      if (dx !== 0 || dy !== 0) {
        e.preventDefault();
        const cur = store.getSnapshot().targetMatrix;
        const nextMatrix: AffineMatrix = [
          cur[0],
          cur[1],
          cur[2],
          cur[3],
          cur[4] + dx,
          cur[5] + dy,
        ];
        updateMatrix(nextMatrix, true, false);
      }
    },
    [zoomStep, zoomAtPoint, centerContent, initialZoom, store, updateMatrix],
  );

  /**
   * Double Click — Reset coordinates to centered initial state
   */
  const handleDoubleClick = useCallback(
    (e: MouseEvent) => {
      e.preventDefault();
      centerContent(initialZoom);
    },
    [centerContent, initialZoom],
  );

  /**
   * Dedicated Store Lifecycle Effect — Isolates internal store destruction strictly to unmount
   * or externalStore swaps, preventing mid-session store destruction on prop updates (StrictMode safe).
   */
  useEffect(() => {
    return () => {
      if (!externalStore) {
        store.destroy();
      }
    };
  }, [externalStore, store]);

  /**
   * Manage all event streams through AbortSignal composition via createCompositeSignal
   */
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    container.tabIndex = 0;

    const { signal, cleanup } = createCompositeSignal();
    activeRootSignalRef.current = signal;

    // Stream 1: ResizeObserver
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver((entries) => {
        if (signal.aborted) return;
        for (const entry of entries) {
          const { width, height } = entry.contentRect;
          let left = containerDimsRef.current.left ?? 0;
          let top = containerDimsRef.current.top ?? 0;
          try {
            const rect = container.getBoundingClientRect();
            left = rect.left;
            top = rect.top;
          } catch {
            // Ignore in headless
          }
          containerDimsRef.current = { width, height, left, top };
          if (contentDimsRef.current.width > 0) {
            finalizeClamp();
          }
        }
      });
      ro.observe(container);
      signal.addEventListener('abort', () => ro.disconnect(), { once: true });
    }

    // Stream 2: Wheel (non-passive to prevent native page zoom when zooming)
    const handleWheel = (e: WheelEvent) => {
      if (signal.aborted) return;
      const shouldZoom = e.ctrlKey || e.metaKey || enableWheelZoomWithoutCtrl;
      if (!shouldZoom) return;

      e.preventDefault();

      const anchorX = e.clientX - (containerDimsRef.current.left ?? 0);
      const anchorY = e.clientY - (containerDimsRef.current.top ?? 0);

      const zoomDelta = -e.deltaY * 0.003;
      const factor = Math.exp(zoomDelta);

      zoomAtPoint(anchorX, anchorY, factor);
    };
    container.addEventListener('wheel', handleWheel, { signal, passive: false });

    // Stream 3: Keyboard navigation
    container.addEventListener('keydown', handleKeyDown, { signal });

    // Stream 4: Double Click reset
    container.addEventListener('dblclick', handleDoubleClick, { signal });

    // Stream 5: Pointer Events (PointerDown initiates gesture stream; Move/Up/Cancel attached to window)
    container.addEventListener('pointerdown', handlePointerDown, { signal });

    return () => {
      activeRootSignalRef.current = null;
      gestureCleanupRef.current?.();
      gestureCleanupRef.current = null;
      cleanup();
    };
  }, [
    enableWheelZoomWithoutCtrl,
    finalizeClamp,
    handleDoubleClick,
    handleKeyDown,
    handlePointerDown,
    zoomAtPoint,
  ]);

  /**
   * Image Load Handler — Extracts natural dimensions and centers asset
   */
  const handleImageLoad = (e: SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget;
    contentDimsRef.current = {
      width: img.naturalWidth || img.clientWidth || 800,
      height: img.naturalHeight || img.clientHeight || 600,
    };

    if (containerRef.current) {
      try {
        const rect = containerRef.current.getBoundingClientRect();
        containerDimsRef.current = { width: rect.width, height: rect.height, left: rect.left, top: rect.top };
      } catch {
        // Ignore in headless
      }
    }

    centerContent(initialZoom);
    setFailedSrc((prev) => (prev === src ? null : prev));
    store.setLoaded(true);
  };

  /**
   * Synchronize cached images that completed loading before hydration attached onLoad
   */
  useEffect(() => {
    const img = imageRef.current;
    if (img && img.complete && img.naturalWidth > 0 && !store.getSnapshot().isLoaded) {
      contentDimsRef.current = {
        width: img.naturalWidth || img.clientWidth || 800,
        height: img.naturalHeight || img.clientHeight || 600,
      };
      centerContent(initialZoom);
      store.setLoaded(true);
    }
  }, [src, retryCount, centerContent, initialZoom, store]);

  const handleImageError = () => {
    setFailedSrc(src);
    store.setLoaded(false);
  };

  const liveAnnouncementText = `Viewer updated: zoom ${state.zoomPercent} percent, position X ${state.coords.x}, Y ${state.coords.y}`;

  return (
    <section
      ref={containerRef}
      aria-label={alt ? `Interactive gallery: ${alt}` : 'Interactive vector image viewer'}
      className={`relative overflow-hidden outline-none select-none touch-none bg-[var(--bg-card,#141924)] border border-[var(--border-subtle,rgba(255,255,255,0.08))] rounded-xl ${
        state.isDragging ? 'cursor-grabbing' : 'cursor-grab active:cursor-grabbing'
      } focus-visible:ring-2 focus-visible:ring-[var(--accent-cyan,#38bdf8)] ${className}`}
      style={{
        touchAction: 'none',
        ...style,
      }}
    >
      {/* Transform Target Wrapper (Zero React Fiber re-renders during interactions) */}
      <div
        ref={contentWrapperRef}
        className="absolute top-0 left-0 origin-top-left will-change-transform pointer-events-none"
        style={{
          transformOrigin: '0 0',
          transform: toCSSMatrix(state.matrix),
        }}
      >
        <img
          key={`${src}-${retryCount}`}
          ref={imageRef}
          src={resolvedSrc}
          alt={alt}
          draggable={false}
          onLoad={handleImageLoad}
          onError={handleImageError}
          className={`max-w-none block transition-opacity duration-300 ${
            state.isLoaded ? 'opacity-100' : 'opacity-0'
          }`}
        />
      </div>

      {/* Fallback Viewport Error Boundary Overlay */}
      {hasError && (
        <div
          role="alert"
          aria-live="assertive"
          className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 bg-slate-950/85 backdrop-blur-md z-20 text-center select-none"
        >
          <div className="mono text-xs text-accent-danger font-bold tracking-wider">
            ⚠ VECTOR ASSET DEFECT
          </div>
          <p className="mono text-text-secondary text-xs m-0 max-w-xs">
            Failed to load vector resource. Ensure network connectivity or refresh cache.
          </p>
          <button
            type="button"
            onClick={() => {
              setFailedSrc(null);
              setRetryState((prev) => ({
                src,
                count: prev.src === src ? prev.count + 1 : 1,
              }));
            }}
            className="mono px-4 py-2 rounded bg-bg-card border border-accent-cyan text-accent-cyan text-xs font-bold cursor-pointer hover:bg-accent-cyan/10 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-cyan"
          >
            RETRY STREAM ↺
          </button>
        </div>
      )}

      {/* Screen Reader Live Status Region (silenced during active 60Hz drag) */}
      <div
        ref={statusAriaLiveRef}
        aria-live={state.isDragging ? 'off' : 'polite'}
        className="sr-only"
      >
        {liveAnnouncementText}
      </div>

      {/* Interactive Status Overlay & Quick Controls */}
      {showStatusOverlay && (
        <aside
          aria-label="Viewer controls"
          className="absolute bottom-3 right-3 z-10 flex items-center gap-2 px-3 py-1.5 rounded-full bg-[var(--bg-glass,rgba(10,13,20,0.85))] backdrop-blur-md border border-[var(--border-subtle,rgba(255,255,255,0.12))] shadow-xl text-xs font-mono select-none"
          onPointerDown={(e) => e.stopPropagation()}
        >
          {/* Zoom Percentage */}
          <span
            ref={zoomLabelRef}
            className="font-bold text-[var(--accent-cyan,#38bdf8)] min-w-[42px] text-center"
          >
            {state.zoomPercent}%
          </span>

          <span className="text-[var(--text-dim,#475569)]">|</span>

          {/* Coordinates X/Y */}
          <span
            ref={coordsLabelRef}
            className="text-[var(--text-secondary,#94a3b8)] min-w-[110px]"
          >
            X: {state.coords.x}px  Y: {state.coords.y}px
          </span>

          <span className="text-[var(--text-dim,#475569)]">|</span>

          {/* Control Buttons */}
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="Zoom out (Ctrl + Minus)"
              title="Zoom out (Ctrl + -)"
              className="w-6 h-6 flex items-center justify-center rounded-md bg-white/5 hover:bg-white/10 active:bg-white/20 text-white transition-colors cursor-pointer"
              onClick={() => {
                const cx = containerDimsRef.current.width / 2;
                const cy = containerDimsRef.current.height / 2;
                zoomAtPoint(cx, cy, 1 / zoomStep);
              }}
            >
              −
            </button>
            <button
              type="button"
              aria-label="Zoom in (Ctrl + Plus)"
              title="Zoom in (Ctrl + +)"
              className="w-6 h-6 flex items-center justify-center rounded-md bg-white/5 hover:bg-white/10 active:bg-white/20 text-white transition-colors cursor-pointer"
              onClick={() => {
                const cx = containerDimsRef.current.width / 2;
                const cy = containerDimsRef.current.height / 2;
                zoomAtPoint(cx, cy, zoomStep);
              }}
            >
              +
            </button>
            <button
              type="button"
              aria-label="Reset zoom and coordinates (Ctrl + 0 or Double Click)"
              title="Reset view (Ctrl + 0)"
              className="px-1.5 h-6 flex items-center justify-center rounded-md bg-white/5 hover:bg-white/10 active:bg-white/20 text-white/80 hover:text-white transition-colors cursor-pointer text-[10px]"
              onClick={() => centerContent(initialZoom)}
            >
              1:1
            </button>
          </div>
        </aside>
      )}

      {/* Custom Children / Slot */}
      {children}
    </section>
  );
}
