import { describe, expect, it, vi } from 'vitest';
import {
  VectorWorkerClient,
  createVectorWorkerClient,
  getVectorWorkerClient,
  terminateVectorWorkerClient,
  calculateZoomWithWorker,
  calculatePanWithWorker,
  clampCoordinatesWithWorker,
  syncStateWithWorker,
  executeZoomFallback,
  executePanFallback,
  executeClampFallback,
  executeSyncStateFallback,
  WORKER_ACTIONS,
  type WorkerRequestEnvelope,
  type WorkerResponseEnvelope,
} from './index';
import {
  processCalculateZoom,
  processCalculatePan,
  processClampCoordinates,
  processSyncState,
  handleWorkerMessage,
} from './vector-math.worker';
import { createVectorGalleryStore } from '../../ui/vector-gallery/vector-gallery-store';
import type { AffineMatrix, Dimensions2D } from '../math/affine-matrix';

interface MockWorkerBridge {
  postMessage: ReturnType<typeof vi.fn>;
  terminate: ReturnType<typeof vi.fn>;
  onmessage: ((event: MessageEvent<WorkerResponseEnvelope>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
}

describe('Vector Math Web Worker & TypeSafe RPC Client Engine', () => {
  const identityMatrix: AffineMatrix = [1, 0, 0, 1, 0, 0];
  const containerDims: Dimensions2D = { width: 800, height: 600 };
  const contentDims: Dimensions2D = { width: 1000, height: 800 };

  // ==========================================================================
  // 1. Synchronous Fallback Execution (Vitest / SSR / Legacy)
  // ==========================================================================
  describe('Synchronous Fallback Execution', () => {
    it('executes calculateZoom seamlessly on the main thread', async () => {
      const client = new VectorWorkerClient({ forceFallback: true });

      const result = await client.calculateZoom({
        matrix: identityMatrix,
        anchorX: 400,
        anchorY: 300,
        scaleFactor: 2.0,
      });

      expect(result.scale).toBeCloseTo(2.0, 4);
      expect(result.zoomPercent).toBe(200);
      expect(result.matrix[0]).toBeCloseTo(2.0, 4);
      expect(result.matrix[3]).toBeCloseTo(2.0, 4);
      // Anchor zoom invariant: (1 - 2) * 400 = -400, (1 - 2) * 300 = -300
      expect(result.matrix[4]).toBeCloseTo(-400, 1);
      expect(result.matrix[5]).toBeCloseTo(-300, 1);
      expect(result.coords).toEqual({ x: -400, y: -300 });
    });

    it('executes calculateZoom with container clamping and DPR stabilization', async () => {
      const client = new VectorWorkerClient({ forceFallback: true });

      const result = await client.calculateZoom({
        matrix: identityMatrix,
        anchorX: 100,
        anchorY: 100,
        scaleFactor: 1.5,
        clamp: true,
        container: containerDims,
        content: contentDims,
        dpr: 2,
      });

      expect(result.scale).toBeCloseTo(1.5, 4);
      expect(result.matrix[0]).toBeCloseTo(1.5, 4);
      expect(Number.isFinite(result.matrix[4])).toBe(true);
      expect(Number.isFinite(result.matrix[5])).toBe(true);
    });

    it('executes calculatePan with deadband jitter rejection and subpixel stabilization', async () => {
      const client = new VectorWorkerClient({ forceFallback: true });

      // Jitter below threshold (distance ~ 0.028 < 0.05) -> No pan movement
      const jitterResult = await client.calculatePan({
        matrix: identityMatrix,
        currentPoint: { x: 100.02, y: 100.02 },
        lastPanPoint: { x: 100.0, y: 100.0 },
        jitterThreshold: 0.05,
        dpr: 1,
      });

      expect(jitterResult.hasMoved).toBe(false);
      expect(jitterResult.delta).toEqual({ x: 0, y: 0 });
      expect(jitterResult.distance).toBe(0);
      expect(jitterResult.matrix).toEqual(identityMatrix);

      // Movement exceeding threshold -> Pan translation updated
      const moveResult = await client.calculatePan({
        matrix: identityMatrix,
        currentPoint: { x: 145.0, y: 160.0 },
        lastPanPoint: { x: 100.0, y: 100.0 },
        jitterThreshold: 0.05,
        dpr: 1,
      });

      expect(moveResult.hasMoved).toBe(true);
      expect(moveResult.delta.x).toBe(45);
      expect(moveResult.delta.y).toBe(60);
      expect(moveResult.distance).toBe(75); // Pythagorean 3-4-5 triangle: hypot(45, 60) = 75
      expect(moveResult.matrix[4]).toBe(45);
      expect(moveResult.matrix[5]).toBe(60);
    });

    it('executes clampCoordinates against catheti and hypotenuse bounds', async () => {
      const client = new VectorWorkerClient({ forceFallback: true });

      // Out of bounds: translation [500, 500] for content larger than container
      const unconstrainedMatrix: AffineMatrix = [1.0, 0, 0, 1.0, 500, 500];

      const clampResult = await client.clampCoordinates({
        matrix: unconstrainedMatrix,
        container: containerDims,
        content: contentDims,
        options: { padding: 0, maxHypotenuseOverscroll: 0 },
        dpr: 1,
      });

      expect(clampResult.isClamped).toBe(true);
      expect(clampResult.matrix[4]).toBeLessThanOrEqual(0);
      expect(clampResult.matrix[5]).toBeLessThanOrEqual(0);

      // In bounds: clamped translation should report isClamped: false
      const inBoundsMatrix: AffineMatrix = [
        1.0,
        0,
        0,
        1.0,
        clampResult.matrix[4],
        clampResult.matrix[5],
      ];
      const secondClamp = await client.clampCoordinates({
        matrix: inBoundsMatrix,
        container: containerDims,
        content: contentDims,
        options: { padding: 0, maxHypotenuseOverscroll: 0 },
        dpr: 1,
      });

      expect(secondClamp.isClamped).toBe(false);
    });

    it('executes syncState generating full tear-free state snapshot', async () => {
      const client = new VectorWorkerClient({ forceFallback: true });
      const currentMatrix: AffineMatrix = [1.25, 0, 0, 1.25, 34.6, 78.4];
      const targetMatrix: AffineMatrix = [1.5, 0, 0, 1.5, 50, 100];

      const snapshot = await client.syncState({
        matrix: currentMatrix,
        targetMatrix,
        dpr: 1,
      });

      expect(snapshot.scale).toBeCloseTo(1.25, 2);
      expect(snapshot.zoomPercent).toBe(125);
      expect(snapshot.coords.x).toBe(35);
      expect(snapshot.coords.y).toBe(78);
      expect(snapshot.targetMatrix).toEqual(targetMatrix);
    });
  });

  // ==========================================================================
  // 2. AbortSignal & Composite Signal Cancellation
  // ==========================================================================
  describe('AbortSignal & In-Flight Cancellation', () => {
    it('rejects immediately when passed an already-aborted signal', async () => {
      const client = new VectorWorkerClient({ forceFallback: true });
      const controller = new AbortController();
      controller.abort(new DOMException('Custom abort reason', 'AbortError'));

      await expect(
        client.calculateZoom(
          {
            matrix: identityMatrix,
            anchorX: 0,
            anchorY: 0,
            scaleFactor: 2.0,
          },
          { signal: controller.signal },
        ),
      ).rejects.toThrow('Custom abort reason');
    });

    it('rejects with timeout when timeoutMs expires', async () => {
      // Create a mock worker that never responds to simulate slow calculation
      const hangingWorker: MockWorkerBridge = {
        postMessage: vi.fn(),
        terminate: vi.fn(),
        onmessage: null,
        onerror: null,
      };

      const client = new VectorWorkerClient({
        customWorker: hangingWorker as unknown as Worker,
      });

      await expect(
        client.calculateZoom(
          {
            matrix: identityMatrix,
            anchorX: 0,
            anchorY: 0,
            scaleFactor: 1.5,
          },
          { timeoutMs: 15 },
        ),
      ).rejects.toThrow(/timed out|timeout/i);

      expect(client.getPendingCount()).toBe(0);
    });

    it('aborts an in-flight request when signal fires during worker processing', async () => {
      const hangingWorker: MockWorkerBridge = {
        postMessage: vi.fn(),
        terminate: vi.fn(),
        onmessage: null,
        onerror: null,
      };

      const client = new VectorWorkerClient({
        customWorker: hangingWorker as unknown as Worker,
      });
      const controller = new AbortController();

      const promise = client.calculatePan(
        {
          matrix: identityMatrix,
          currentPoint: { x: 50, y: 50 },
          lastPanPoint: { x: 0, y: 0 },
        },
        { signal: controller.signal },
      );

      expect(client.getPendingCount()).toBe(1);

      // Trigger abort while request is pending
      controller.abort(new DOMException('User cancelled calculation', 'AbortError'));

      await expect(promise).rejects.toThrow('User cancelled calculation');
      expect(client.getPendingCount()).toBe(0);
    });
  });

  // ==========================================================================
  // 3. Mock Worker & TypeSafe RPC Message Protocol
  // ==========================================================================
  describe('Mock Worker & RPC Message Envelope', () => {
    it('dispatches typed request envelope and resolves on success response', async () => {
      let lastPostedMessage: WorkerRequestEnvelope<typeof WORKER_ACTIONS.CALCULATE_ZOOM> | null =
        null;

      const mockWorker: MockWorkerBridge = {
        postMessage: vi.fn(
          (msg: WorkerRequestEnvelope<typeof WORKER_ACTIONS.CALCULATE_ZOOM>) => {
            lastPostedMessage = msg;
            // Simulate async worker response
            setTimeout(() => {
              if (mockWorker.onmessage && lastPostedMessage) {
                const response: WorkerResponseEnvelope = {
                  requestId: lastPostedMessage.requestId,
                  success: true,
                  result: {
                    matrix: [2, 0, 0, 2, 100, 100],
                    scale: 2,
                    zoomPercent: 200,
                    coords: { x: 100, y: 100 },
                  },
                };
                mockWorker.onmessage({ data: response } as MessageEvent);
              }
            }, 10);
          },
        ),
        terminate: vi.fn(),
        onmessage: null,
        onerror: null,
      };

      const client = new VectorWorkerClient({
        customWorker: mockWorker as unknown as Worker,
      });

      const result = await client.calculateZoom({
        matrix: identityMatrix,
        anchorX: 100,
        anchorY: 100,
        scaleFactor: 2.0,
      });

      expect(mockWorker.postMessage).toHaveBeenCalledTimes(1);
      expect(lastPostedMessage).toBeDefined();
      const message = lastPostedMessage as WorkerRequestEnvelope | null;
      expect(message?.action).toBe(WORKER_ACTIONS.CALCULATE_ZOOM);
      expect(result.zoomPercent).toBe(200);
      expect(result.coords).toEqual({ x: 100, y: 100 });
      expect(client.getPendingCount()).toBe(0);
    });

    it('rejects with error when worker returns failure envelope', async () => {
      const mockWorker: MockWorkerBridge = {
        postMessage: vi.fn((msg: WorkerRequestEnvelope) => {
          setTimeout(() => {
            if (mockWorker.onmessage) {
              const response: WorkerResponseEnvelope = {
                requestId: msg.requestId,
                success: false,
                error: 'Affine matrix determinant is singular',
              };
              mockWorker.onmessage({ data: response } as MessageEvent);
            }
          }, 10);
        }),
        terminate: vi.fn(),
        onmessage: null,
        onerror: null,
      };

      const client = new VectorWorkerClient({
        customWorker: mockWorker as unknown as Worker,
      });

      await expect(
        client.calculateZoom({
          matrix: identityMatrix,
          anchorX: 0,
          anchorY: 0,
          scaleFactor: 1.0,
        }),
      ).rejects.toThrow('Affine matrix determinant is singular');
    });

    it('rejects all pending requests when worker encounters unhandled error event', async () => {
      const mockWorker: MockWorkerBridge = {
        postMessage: vi.fn(),
        terminate: vi.fn(),
        onmessage: null,
        onerror: null,
      };

      const client = new VectorWorkerClient({
        customWorker: mockWorker as unknown as Worker,
      });

      const p1 = client.calculateZoom({
        matrix: identityMatrix,
        anchorX: 0,
        anchorY: 0,
        scaleFactor: 1.2,
      });
      const p2 = client.calculatePan({
        matrix: identityMatrix,
        currentPoint: { x: 10, y: 10 },
        lastPanPoint: { x: 0, y: 0 },
      });

      expect(client.getPendingCount()).toBe(2);

      // Trigger worker-level onerror
      mockWorker.onerror?.({ message: 'Script evaluation error inside worker' } as ErrorEvent);

      await expect(p1).rejects.toThrow(/Script evaluation error inside worker/);
      await expect(p2).rejects.toThrow(/Script evaluation error inside worker/);
      expect(client.getPendingCount()).toBe(0);
    });
  });

  // ==========================================================================
  // 4. Lifecycle & Terminate
  // ==========================================================================
  describe('Lifecycle & Resource Disposal', () => {
    it('terminates worker and cancels pending requests with AbortError', async () => {
      const mockWorker: MockWorkerBridge = {
        postMessage: vi.fn(),
        terminate: vi.fn(),
        onmessage: null,
        onerror: null,
      };

      const client = new VectorWorkerClient({
        customWorker: mockWorker as unknown as Worker,
      });

      const pendingPromise = client.calculateZoom({
        matrix: identityMatrix,
        anchorX: 0,
        anchorY: 0,
        scaleFactor: 1.5,
      });

      expect(client.isWorkerAvailable()).toBe(true);
      expect(client.getPendingCount()).toBe(1);

      client.terminate();

      expect(mockWorker.terminate).toHaveBeenCalled();
      expect(client.isWorkerAvailable()).toBe(false);
      expect(client.getPendingCount()).toBe(0);

      await expect(pendingPromise).rejects.toThrow(/Worker terminated/);

      // Post-termination requests gracefully use synchronous fallback without failing
      const postTermResult = await client.calculateZoom({
        matrix: identityMatrix,
        anchorX: 10,
        anchorY: 10,
        scaleFactor: 2.0,
      });
      expect(postTermResult.zoomPercent).toBe(200);
    });

    it('manages singleton client instance cleanly', () => {
      const c1 = getVectorWorkerClient();
      const c2 = getVectorWorkerClient();
      expect(c1).toBe(c2);

      terminateVectorWorkerClient();
      const c3 = getVectorWorkerClient();
      expect(c3).not.toBe(c1);

      terminateVectorWorkerClient();
    });

    it('creates dedicated instances via createVectorWorkerClient', () => {
      const custom = createVectorWorkerClient({ forceFallback: true });
      expect(custom.isWorkerAvailable()).toBe(false);
      custom.terminate();
    });
  });

  // ==========================================================================
  // 5. Standalone RPC Helpers
  // ==========================================================================
  describe('Standalone RPC Helpers', () => {
    it('calculateZoomWithWorker delegates to active client', async () => {
      const result = await calculateZoomWithWorker({
        matrix: identityMatrix,
        anchorX: 200,
        anchorY: 200,
        scaleFactor: 1.5,
      });
      expect(result.scale).toBeCloseTo(1.5, 4);
    });

    it('calculatePanWithWorker delegates to active client', async () => {
      const result = await calculatePanWithWorker({
        matrix: identityMatrix,
        currentPoint: { x: 30, y: 40 },
        lastPanPoint: { x: 0, y: 0 },
      });
      expect(result.distance).toBe(50);
    });

    it('clampCoordinatesWithWorker delegates to active client', async () => {
      const result = await clampCoordinatesWithWorker({
        matrix: identityMatrix,
        container: containerDims,
        content: contentDims,
      });
      expect(result.coords).toBeDefined();
    });

    it('syncStateWithWorker delegates to active client', async () => {
      const result = await syncStateWithWorker({
        matrix: identityMatrix,
        dpr: 1,
      });
      expect(result.zoomPercent).toBe(100);
    });
  });

  // ==========================================================================
  // 6. Direct Fallback Math Parity & Pure Functions
  // ==========================================================================
  describe('Pure Fallback Functions Parity', () => {
    it('executeZoomFallback matches expected affine transformation', () => {
      const result = executeZoomFallback({
        matrix: identityMatrix,
        anchorX: 50,
        anchorY: 50,
        scaleFactor: 3.0,
        clamp: false,
      });
      expect(result.scale).toBe(3.0);
      expect(result.matrix[4]).toBe(-100);
      expect(result.matrix[5]).toBe(-100);
    });

    it('executePanFallback handles clamp and container bounds', () => {
      const result = executePanFallback({
        matrix: identityMatrix,
        currentPoint: { x: 10, y: 10 },
        lastPanPoint: { x: 0, y: 0 },
        clamp: true,
        container: containerDims,
        content: contentDims,
      });
      expect(result.hasMoved).toBe(true);
      expect(result.matrix[4]).toBeLessThanOrEqual(0);
    });

    it('executeClampFallback computes clamped flag accurately', () => {
      const clamped = executeClampFallback({
        matrix: [1, 0, 0, 1, 9999, 9999],
        container: containerDims,
        content: contentDims,
      });
      expect(clamped.isClamped).toBe(true);
    });

    it('executeSyncStateFallback handles default targetMatrix', () => {
      const state = executeSyncStateFallback({
        matrix: identityMatrix,
      });
      expect(state.targetMatrix).toEqual(identityMatrix);
      expect(state.coords).toEqual({ x: 0, y: 0 });
    });
  });

  // ==========================================================================
  // 7. Worker Script Direct Execution (vector-math.worker.ts)
  // ==========================================================================
  describe('Worker Script Internal Processors', () => {
    it('processCalculateZoom computes valid zoom result', () => {
      const res = processCalculateZoom({
        matrix: identityMatrix,
        anchorX: 10,
        anchorY: 10,
        scaleFactor: 2.0,
      });
      expect(res.zoomPercent).toBe(200);
    });

    it('processCalculatePan computes valid pan result', () => {
      const res = processCalculatePan({
        matrix: identityMatrix,
        currentPoint: { x: 20, y: 20 },
        lastPanPoint: { x: 10, y: 10 },
      });
      expect(res.hasMoved).toBe(true);
      expect(res.delta).toEqual({ x: 10, y: 10 });
    });

    it('processClampCoordinates clamps translation correctly', () => {
      const res = processClampCoordinates({
        matrix: [1, 0, 0, 1, 500, 500],
        container: containerDims,
        content: contentDims,
      });
      expect(res.isClamped).toBe(true);
    });

    it('processSyncState produces synchronized snapshot', () => {
      const res = processSyncState({
        matrix: identityMatrix,
        dpr: 2,
      });
      expect(res.zoomPercent).toBe(100);
      expect(res.scale).toBe(1.0);
    });

    it('handleWorkerMessage ignores malformed messages and processes valid actions', () => {
      // Should not throw on malformed data
      expect(() => {
        handleWorkerMessage({ data: null } as MessageEvent);
        handleWorkerMessage({ data: {} } as MessageEvent);
        handleWorkerMessage({ data: { requestId: 'req_1' } } as MessageEvent);
      }).not.toThrow();

      // Valid action
      expect(() => {
        handleWorkerMessage({
          data: {
            requestId: 'test_req',
            action: WORKER_ACTIONS.CALCULATE_ZOOM,
            payload: {
              matrix: identityMatrix,
              anchorX: 0,
              anchorY: 0,
              scaleFactor: 1.0,
            },
          },
        } as MessageEvent);
      }).not.toThrow();
    });
  });

  // ==========================================================================
  // 8. VectorGalleryStore Integration
  // ==========================================================================
  describe('VectorGalleryStore Integration with Worker Client', () => {
    it('syncStateWithWorker updates store state and notifies listeners', async () => {
      const client = new VectorWorkerClient({ forceFallback: true });
      const store = createVectorGalleryStore({ workerClient: client });
      const listener = vi.fn();
      store.subscribe(listener);

      store.setTargetMatrix([2.0, 0, 0, 2.0, 100, 150]);

      const state = await store.syncStateWithWorker(1);

      expect(state.matrix[0]).toBe(1.0);
      expect(state.targetMatrix[0]).toBe(2.0);
      expect(listener).toHaveBeenCalled();
      expect(store.getWorkerClient()).toBe(client);
    });

    it('clampAndCommitWithWorker clamps target matrix and commits to store', async () => {
      const client = new VectorWorkerClient({ forceFallback: true });
      const store = createVectorGalleryStore({ workerClient: client });
      const listener = vi.fn();
      store.subscribe(listener);

      // Target out of container
      store.setTargetMatrix([1.0, 0, 0, 1.0, 500, 500]);

      const updatedState = await store.clampAndCommitWithWorker(
        containerDims,
        contentDims,
        { padding: 0 },
        1,
      );

      expect(updatedState.matrix[4]).toBeLessThanOrEqual(0);
      expect(updatedState.matrix[5]).toBeLessThanOrEqual(0);
      expect(listener).toHaveBeenCalled();
    });

    it('works seamlessly without worker client configured', async () => {
      const store = createVectorGalleryStore();
      const listener = vi.fn();
      store.subscribe(listener);

      store.setTargetMatrix([1.5, 0, 0, 1.5, 50, 50]);
      const state = await store.syncStateWithWorker(1);

      expect(state.matrix[0]).toBe(1.5);
      expect(state.coords).toEqual({ x: 50, y: 50 });
      expect(store.getWorkerClient()).toBeNull();
    });
  });
});
