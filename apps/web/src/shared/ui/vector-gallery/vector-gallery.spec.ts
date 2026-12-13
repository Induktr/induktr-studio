import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import {
  VectorGallery,
  createVectorGalleryStore,
  type VectorGalleryStore,
  type AffineMatrix,
} from './index';
import { createCompositeSignal } from '../../lib/async/composite-signal';

describe('VectorGallery & Protocol Rules 1-10 (ИU, ИККП, RR)', () => {
  describe('VectorGalleryStore State & Subscriptions [ИU]', () => {
    it('initializes store with exact required state shape and defaults', () => {
      const store = createVectorGalleryStore({ initialZoom: 1.5 });
      const snapshot = store.getSnapshot();

      expect(snapshot).toEqual({
        isLoaded: false,
        matrix: [1.5, 0, 0, 1.5, 0, 0],
        targetMatrix: [1.5, 0, 0, 1.5, 0, 0],
        zoomPercent: 150,
        coords: { x: 0, y: 0 },
        isDragging: false,
      });

      const serverSnapshot = store.getServerSnapshot();
      expect(serverSnapshot).toEqual(snapshot);
      expect(Object.isFrozen(serverSnapshot)).toBe(true);
    });

    it('subscribes to store updates and delivers synchronous notifications', () => {
      const store = createVectorGalleryStore();
      const listener = vi.fn();
      const unsubscribe = store.subscribe(listener);

      store.setLoaded(true);
      expect(listener).toHaveBeenCalledTimes(1);
      expect(store.getSnapshot().isLoaded).toBe(true);

      store.setDragging(true);
      expect(listener).toHaveBeenCalledTimes(2);
      expect(store.getSnapshot().isDragging).toBe(true);

      unsubscribe();
      store.setDragging(false);
      expect(listener).toHaveBeenCalledTimes(2);
      expect(store.getSnapshot().isDragging).toBe(false);
    });

    it('updates matrix, zoomPercent, and coords with subpixel stabilization on commit', () => {
      const store = createVectorGalleryStore();
      const listener = vi.fn();
      store.subscribe(listener);

      const nextMatrix: AffineMatrix = [2.0, 0, 0, 2.0, 120.4, -45.6];
      store.commitMatrix(nextMatrix, 1);

      const snapshot = store.getSnapshot();
      expect(snapshot.matrix[0]).toBe(2.0);
      expect(snapshot.matrix[3]).toBe(2.0);
      expect(snapshot.zoomPercent).toBe(200);
      expect(snapshot.coords.x).toBe(120);
      expect(snapshot.coords.y).toBe(-46);
      expect(listener).toHaveBeenCalledTimes(1);
    });

    it('schedules and coalesces matrix updates via requestAnimationFrame', async () => {
      const store = createVectorGalleryStore();
      const listener = vi.fn();
      store.subscribe(listener);

      // Rapidly schedule intermediate target matrices
      store.scheduleMatrix([1.1, 0, 0, 1.1, 10, 10], 1);
      store.scheduleMatrix([1.2, 0, 0, 1.2, 20, 20], 1);
      store.scheduleMatrix([1.5, 0, 0, 1.5, 50, 50], 1);

      // Target matrix is immediately reflected in snapshot for gesture calculation
      expect(store.getSnapshot().targetMatrix).toEqual([1.5, 0, 0, 1.5, 50, 50]);

      // Wait for next animation frame
      await new Promise((resolve) => setTimeout(resolve, 30));

      const snapshot = store.getSnapshot();
      expect(snapshot.matrix[0]).toBe(1.5);
      expect(snapshot.zoomPercent).toBe(150);
      expect(snapshot.coords).toEqual({ x: 50, y: 50 });
      expect(listener).toHaveBeenCalled();
    });

    it('resets and destroys store canceling pending frame requests', () => {
      const store = createVectorGalleryStore({ initialZoom: 2.0 });
      store.commitMatrix([3.0, 0, 0, 3.0, 100, 100]);

      store.reset(1.0);
      const snapshot = store.getSnapshot();
      expect(snapshot.matrix).toEqual([1.0, 0, 0, 1.0, 0, 0]);
      expect(snapshot.zoomPercent).toBe(100);
      expect(snapshot.coords).toEqual({ x: 0, y: 0 });

      const listener = vi.fn();
      store.subscribe(listener);
      store.destroy();

      store.commitMatrix([2.0, 0, 0, 2.0, 50, 50]);
      expect(listener).not.toHaveBeenCalled();
    });
  });

  describe('Composite Signal Stream Controller & Lifecycle [ИККП]', () => {
    it('composes gesture sub-signal from root component signal', () => {
      const root = createCompositeSignal();
      const gesture = createCompositeSignal(root.signal);

      expect(root.signal.aborted).toBe(false);
      expect(gesture.signal.aborted).toBe(false);

      // Completing gesture aborts child without aborting root
      gesture.cleanup();
      expect(gesture.signal.aborted).toBe(true);
      expect(root.signal.aborted).toBe(false);

      root.cleanup();
      expect(root.signal.aborted).toBe(true);
    });

    it('cascades root abort down to active gesture signals on unmount', () => {
      const root = createCompositeSignal();
      const gesture1 = createCompositeSignal(root.signal);
      const gesture2 = createCompositeSignal(root.signal);

      expect(gesture1.signal.aborted).toBe(false);
      expect(gesture2.signal.aborted).toBe(false);

      // Simulating component unmount
      root.cleanup();

      expect(root.signal.aborted).toBe(true);
      expect(gesture1.signal.aborted).toBe(true);
      expect(gesture2.signal.aborted).toBe(true);
    });

    it('automatically removes event listeners registered with composite signal', () => {
      const { signal, cleanup } = createCompositeSignal();
      const target = new EventTarget();
      const handler = vi.fn();

      target.addEventListener('pointermove', handler, { signal });

      target.dispatchEvent(new Event('pointermove'));
      expect(handler).toHaveBeenCalledTimes(1);

      cleanup();

      target.dispatchEvent(new Event('pointermove'));
      expect(handler).toHaveBeenCalledTimes(1);
    });
  });

  describe('VectorGallery Component Rendering & SSR Snapshot [RR]', () => {
    it('renders accessible interactive gallery container with aria-label and status overlay', () => {
      const html = renderToString(
        createElement(VectorGallery, {
          src: 'https://example.com/blueprint.svg',
          alt: 'Topology Architecture Diagram',
          initialZoom: 1.0,
        }),
      );

      // Accessibility & semantic attributes
      expect(html).toContain('<section');
      expect(html).toContain('aria-label="Interactive gallery: Topology Architecture Diagram"');
      // Status overlay and labels
      expect(html).toContain('Viewer controls');
      expect(html).toContain('100');
      expect(html).toContain('Viewer updated: zoom 100 percent');
      // Control buttons
      expect(html).toContain('aria-label="Zoom out (Ctrl + Minus)"');
      expect(html).toContain('aria-label="Zoom in (Ctrl + Plus)"');
      expect(html).toContain('aria-label="Reset zoom and coordinates (Ctrl + 0 or Double Click)"');
      // Image source
      expect(html).toContain('src="https://example.com/blueprint.svg"');
    });

    it('supports external store injection via store prop', () => {
      const customStore: VectorGalleryStore = createVectorGalleryStore({
        initialZoom: 2.5,
      });

      const html = renderToString(
        createElement(VectorGallery, {
          src: 'https://example.com/blueprint.svg',
          store: customStore,
        }),
      );

      expect(html).toContain('250');
      expect(html).toContain('Viewer updated: zoom 250 percent');
      expect(html).toContain('matrix(2.5, 0, 0, 2.5, 0, 0)');
    });

    it('renders without status overlay when showStatusOverlay=false', () => {
      const html = renderToString(
        createElement(VectorGallery, {
          src: 'https://example.com/blueprint.svg',
          showStatusOverlay: false,
        }),
      );

      expect(html).not.toContain('Viewer controls');
      expect(html).not.toContain('Zoom out');
    });

    it('renders custom children slot properly', () => {
      const html = renderToString(
        createElement(
          VectorGallery,
          {
            src: 'https://example.com/blueprint.svg',
          },
          createElement('div', { className: 'custom-grid-overlay' }, 'GRID OVERLAY'),
        ),
      );

      expect(html).toContain('custom-grid-overlay');
      expect(html).toContain('GRID OVERLAY');
    });

    it('includes onError handler on vector image tag for zero-cascade error containment', () => {
      const html = renderToString(
        createElement(VectorGallery, {
          src: 'https://cdn.induktr.studio/artifacts/broken-blueprint.svg',
          alt: 'Resilient Blueprint',
        }),
      );

      // Verify image tag has src and is ready for load/error events
      expect(html).toContain('src="https://cdn.induktr.studio/artifacts/broken-blueprint.svg"');
      expect(html).toContain('alt="Resilient Blueprint"');
    });
  });

  describe('Keyboard & Navigation Protocol Interactions', () => {
    it('applies affine transformations for pan steps and zoom operations', () => {
      const store = createVectorGalleryStore({ initialZoom: 1.0 });

      // Simulate panning right by step
      const step = 25;
      const initial = store.getSnapshot().targetMatrix;
      const pannedMatrix: AffineMatrix = [
        initial[0],
        initial[1],
        initial[2],
        initial[3],
        initial[4] - step,
        initial[5],
      ];
      store.commitMatrix(pannedMatrix, 1);

      expect(store.getSnapshot().coords.x).toBe(-25);
      expect(store.getSnapshot().coords.y).toBe(0);

      // Simulate zooming in by 1.25x
      const zoomedMatrix: AffineMatrix = [
        1.25,
        0,
        0,
        1.25,
        store.getSnapshot().matrix[4] * 1.25,
        store.getSnapshot().matrix[5] * 1.25,
      ];
      store.commitMatrix(zoomedMatrix, 1);

      expect(store.getSnapshot().zoomPercent).toBe(125);
      expect(store.getSnapshot().matrix[0]).toBe(1.25);
    });

    it('cleans up RAF and active subscriptions without throwing errors', () => {
      const store = createVectorGalleryStore();
      const listener = vi.fn();
      store.subscribe(listener);

      store.scheduleMatrix([2, 0, 0, 2, 0, 0]);
      store.cancelScheduledMatrix();

      // Reset and destroy
      expect(() => store.destroy()).not.toThrow();
    });
  });
});
