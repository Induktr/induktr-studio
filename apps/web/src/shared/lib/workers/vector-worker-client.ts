/**
 * ============================================================================
 * Induktr Studio v2.0 — Vector Worker TypeSafe RPC Client & Fallback Engine
 * Zero-Latency Off-thread Math with Seamless Main-thread Fallback
 * ============================================================================
 */

import { createCompositeSignal } from '../async/composite-signal';
import {
  zoomAroundAnchor,
  clampMatrixTranslation,
  stabilizeMatrix,
  stabilizeSubpixelDisplacement,
  getMatrixScale,
  isAffineMatrixEqual,
  pythagoreanHypotenuse,
} from '../math/affine-matrix';
import type {
  AffineMatrix,
  Dimensions2D,
  Point2D,
  ClampingOptions,
} from '../math/affine-matrix';

export const WORKER_ACTIONS = {
  CALCULATE_ZOOM: 'CALCULATE_ZOOM',
  CALCULATE_PAN: 'CALCULATE_PAN',
  CLAMP_COORDINATES: 'CLAMP_COORDINATES',
  SYNC_STATE: 'SYNC_STATE',
} as const;

export type WorkerAction = (typeof WORKER_ACTIONS)[keyof typeof WORKER_ACTIONS];

export interface CalculateZoomPayload {
  readonly matrix: AffineMatrix;
  readonly anchorX: number;
  readonly anchorY: number;
  readonly scaleFactor: number;
  readonly clamp?: boolean;
  readonly container?: Dimensions2D;
  readonly content?: Dimensions2D;
  readonly clampingOptions?: ClampingOptions;
  readonly dpr?: number;
}

export interface CalculateZoomResult {
  readonly matrix: AffineMatrix;
  readonly scale: number;
  readonly zoomPercent: number;
  readonly coords: Point2D;
}

export interface CalculatePanPayload {
  readonly matrix: AffineMatrix;
  readonly currentPoint: Point2D;
  readonly lastPanPoint: Point2D;
  readonly jitterThreshold?: number;
  readonly dpr?: number;
  readonly clamp?: boolean;
  readonly container?: Dimensions2D;
  readonly content?: Dimensions2D;
  readonly clampingOptions?: ClampingOptions;
}

export interface CalculatePanResult {
  readonly matrix: AffineMatrix;
  readonly delta: Point2D;
  readonly coords: Point2D;
  readonly distance: number;
  readonly hasMoved: boolean;
}

export interface ClampCoordinatesPayload {
  readonly matrix: AffineMatrix;
  readonly container: Dimensions2D;
  readonly content: Dimensions2D;
  readonly options?: ClampingOptions;
  readonly dpr?: number;
}

export interface ClampCoordinatesResult {
  readonly matrix: AffineMatrix;
  readonly coords: Point2D;
  readonly isClamped: boolean;
}

export interface SyncStatePayload {
  readonly matrix: AffineMatrix;
  readonly targetMatrix?: AffineMatrix;
  readonly dpr?: number;
}

export interface SyncStateResult {
  readonly matrix: AffineMatrix;
  readonly targetMatrix: AffineMatrix;
  readonly zoomPercent: number;
  readonly coords: Point2D;
  readonly scale: number;
}

export interface ActionPayloadMap {
  [WORKER_ACTIONS.CALCULATE_ZOOM]: CalculateZoomPayload;
  [WORKER_ACTIONS.CALCULATE_PAN]: CalculatePanPayload;
  [WORKER_ACTIONS.CLAMP_COORDINATES]: ClampCoordinatesPayload;
  [WORKER_ACTIONS.SYNC_STATE]: SyncStatePayload;
}

export interface ActionResultMap {
  [WORKER_ACTIONS.CALCULATE_ZOOM]: CalculateZoomResult;
  [WORKER_ACTIONS.CALCULATE_PAN]: CalculatePanResult;
  [WORKER_ACTIONS.CLAMP_COORDINATES]: ClampCoordinatesResult;
  [WORKER_ACTIONS.SYNC_STATE]: SyncStateResult;
}

export interface WorkerRequestEnvelope<A extends WorkerAction = WorkerAction> {
  readonly requestId: string;
  readonly action: A;
  readonly payload: ActionPayloadMap[A];
}

export interface WorkerSuccessResponse<A extends WorkerAction = WorkerAction> {
  readonly requestId: string;
  readonly success: true;
  readonly result: ActionResultMap[A];
  readonly error?: never;
}

export interface WorkerErrorResponse {
  readonly requestId: string;
  readonly success: false;
  readonly error: string;
  readonly result?: never;
}

export type WorkerResponseEnvelope<A extends WorkerAction = WorkerAction> =
  | WorkerSuccessResponse<A>
  | WorkerErrorResponse;

export interface VectorWorkerClientOptions {
  /** If true, forces synchronous execution on the main thread */
  readonly forceFallback?: boolean;
  /** Explicit custom Worker instance (for testing or dependency injection) */
  readonly customWorker?: Worker | null;
}

export interface WorkerRpcOptions {
  /** Optional AbortSignal for aborting the calculation */
  readonly signal?: AbortSignal | null;
  /** Optional timeout in milliseconds */
  readonly timeoutMs?: number;
}

// ---------------------------------------------------------------------------
// Synchronous Fallback Math Implementations
// ---------------------------------------------------------------------------

export function executeZoomFallback(payload: CalculateZoomPayload): CalculateZoomResult {
  const {
    matrix,
    anchorX,
    anchorY,
    scaleFactor,
    clamp = false,
    container,
    content,
    clampingOptions,
    dpr,
  } = payload;

  let nextMatrix = zoomAroundAnchor(matrix, anchorX, anchorY, scaleFactor);

  if (clamp && container && content && container.width > 0 && content.width > 0) {
    nextMatrix = clampMatrixTranslation(nextMatrix, container, content, clampingOptions);
  }

  if (typeof dpr === 'number' && dpr > 0) {
    nextMatrix = stabilizeMatrix(nextMatrix, dpr);
  }

  const scale = getMatrixScale(nextMatrix);
  const zoomPercent = Math.round(scale * 100);
  const coords: Point2D = {
    x: Math.round(nextMatrix[4]),
    y: Math.round(nextMatrix[5]),
  };

  return {
    matrix: nextMatrix,
    scale,
    zoomPercent,
    coords,
  };
}

export function executePanFallback(payload: CalculatePanPayload): CalculatePanResult {
  const {
    matrix,
    currentPoint,
    lastPanPoint,
    jitterThreshold = 0.05,
    dpr = 1,
    clamp = false,
    container,
    content,
    clampingOptions,
  } = payload;

  const stabilized = stabilizeSubpixelDisplacement(
    currentPoint,
    lastPanPoint,
    jitterThreshold,
    dpr,
  );

  const dx = stabilized.x - lastPanPoint.x;
  const dy = stabilized.y - lastPanPoint.y;
  const distance = pythagoreanHypotenuse(dx, dy);
  const hasMoved = dx !== 0 || dy !== 0;

  let nextMatrix: AffineMatrix = [
    matrix[0],
    matrix[1],
    matrix[2],
    matrix[3],
    matrix[4] + dx,
    matrix[5] + dy,
  ];

  if (clamp && container && content && container.width > 0 && content.width > 0) {
    nextMatrix = clampMatrixTranslation(nextMatrix, container, content, clampingOptions);
  }

  return {
    matrix: nextMatrix,
    delta: { x: dx, y: dy },
    coords: {
      x: Math.round(nextMatrix[4]),
      y: Math.round(nextMatrix[5]),
    },
    distance,
    hasMoved,
  };
}

export function executeClampFallback(payload: ClampCoordinatesPayload): ClampCoordinatesResult {
  const { matrix, container, content, options, dpr } = payload;

  let clampedMatrix = clampMatrixTranslation(matrix, container, content, options);

  if (typeof dpr === 'number' && dpr > 0) {
    clampedMatrix = stabilizeMatrix(clampedMatrix, dpr);
  }

  const isClamped = !isAffineMatrixEqual(matrix, clampedMatrix);

  return {
    matrix: clampedMatrix,
    coords: {
      x: Math.round(clampedMatrix[4]),
      y: Math.round(clampedMatrix[5]),
    },
    isClamped,
  };
}

export function executeSyncStateFallback(payload: SyncStatePayload): SyncStateResult {
  const { matrix, targetMatrix, dpr = 1 } = payload;
  const stabilized = stabilizeMatrix(matrix, dpr);
  const target = targetMatrix ?? matrix;
  const scale = getMatrixScale(stabilized);
  const zoomPercent = Math.round(scale * 100);
  const coords: Point2D = {
    x: Math.round(stabilized[4]),
    y: Math.round(stabilized[5]),
  };

  return {
    matrix: stabilized,
    targetMatrix: target,
    zoomPercent,
    coords,
    scale,
  };
}

// ---------------------------------------------------------------------------
// Worker Instantiation Factory
// ---------------------------------------------------------------------------

function instantiateWorker(): Worker | null {
  if (typeof Worker === 'undefined') {
    return null;
  }
  try {
    return new Worker(new URL('./vector-math.worker.ts', import.meta.url), {
      type: 'module',
    });
  } catch {
    return null;
  }
}

interface PendingRequestEntry<R> {
  resolve: (value: R) => void;
  reject: (reason: unknown) => void;
  cleanup: () => void;
}

// ---------------------------------------------------------------------------
// VectorWorkerClient Class
// ---------------------------------------------------------------------------

export class VectorWorkerClient {
  private worker: Worker | null = null;
  private readonly forceFallback: boolean;
  private isTerminated = false;
  private requestCounter = 0;
  private readonly pendingRequests = new Map<string, PendingRequestEntry<unknown>>();

  constructor(options: VectorWorkerClientOptions = {}) {
    this.forceFallback = options.forceFallback ?? false;

    if (this.forceFallback) {
      this.worker = null;
    } else if (options.customWorker !== undefined) {
      this.worker = options.customWorker;
      this.initListeners();
    } else {
      this.worker = instantiateWorker();
      this.initListeners();
    }
  }

  private initListeners(): void {
    if (!this.worker) return;

    this.worker.onmessage = (event: MessageEvent<WorkerResponseEnvelope>) => {
      this.handleMessage(event.data);
    };

    this.worker.onerror = (event: ErrorEvent) => {
      this.handleError(event);
    };
  }

  private handleMessage(data: WorkerResponseEnvelope): void {
    if (!data || !data.requestId) return;
    const pending = this.pendingRequests.get(data.requestId);
    if (!pending) return;

    this.pendingRequests.delete(data.requestId);
    pending.cleanup();

    if (data.success) {
      pending.resolve(data.result);
    } else {
      pending.reject(new Error(data.error || 'Worker execution failed'));
    }
  }

  private handleError(event: ErrorEvent): void {
    const errorMsg = event.message || 'Worker thread encountered an unhandled error';
    const error = new Error(`Web Worker error: ${errorMsg}`);
    for (const pending of this.pendingRequests.values()) {
      pending.cleanup();
      pending.reject(error);
    }
    this.pendingRequests.clear();
  }

  private nextRequestId(): string {
    this.requestCounter = (this.requestCounter + 1) % Number.MAX_SAFE_INTEGER;
    return `req_${Date.now()}_${this.requestCounter}`;
  }

  private dispatch<A extends WorkerAction>(
    action: A,
    payload: ActionPayloadMap[A],
    fallbackFn: (p: ActionPayloadMap[A]) => ActionResultMap[A],
    options?: WorkerRpcOptions,
  ): Promise<ActionResultMap[A]> {
    // 1. Establish composite signal (combines external signal and optional timeout)
    const { signal: effectiveSignal, cleanup: cleanupComposite } = createCompositeSignal(
      options?.signal,
      options?.timeoutMs,
    );

    if (effectiveSignal.aborted) {
      cleanupComposite();
      const reason = effectiveSignal.reason ?? new DOMException('Operation aborted', 'AbortError');
      return Promise.reject(reason instanceof Error ? reason : new Error(String(reason)));
    }

    // 2. Synchronous fallback execution when worker is absent, terminated, or forced
    if (this.forceFallback || !this.worker || this.isTerminated) {
      cleanupComposite();
      try {
        const result = fallbackFn(payload);
        return Promise.resolve(result);
      } catch (err) {
        return Promise.reject(err);
      }
    }

    // 3. Worker RPC Dispatch
    const requestId = this.nextRequestId();

    return new Promise<ActionResultMap[A]>((resolve, reject) => {
      const onAbort = () => {
        this.pendingRequests.delete(requestId);
        cleanupComposite();
        const reason = effectiveSignal.reason ?? new DOMException('Operation aborted', 'AbortError');
        reject(reason instanceof Error ? reason : new Error(String(reason)));
      };

      effectiveSignal.addEventListener('abort', onAbort, { once: true });

      const cleanup = () => {
        effectiveSignal.removeEventListener('abort', onAbort);
        cleanupComposite();
      };

      this.pendingRequests.set(requestId, {
        resolve: resolve as (value: unknown) => void,
        reject,
        cleanup,
      });

      const request: WorkerRequestEnvelope<A> = {
        requestId,
        action,
        payload,
      };

      try {
        this.worker!.postMessage(request);
      } catch (postError) {
        this.pendingRequests.delete(requestId);
        cleanup();
        // Fallback to synchronous calculation if postMessage fails
        try {
          const fallbackResult = fallbackFn(payload);
          resolve(fallbackResult);
        } catch {
          reject(postError);
        }
      }
    });
  }

  public calculateZoom(
    payload: CalculateZoomPayload,
    options?: WorkerRpcOptions,
  ): Promise<CalculateZoomResult> {
    return this.dispatch(
      WORKER_ACTIONS.CALCULATE_ZOOM,
      payload,
      executeZoomFallback,
      options,
    );
  }

  public calculatePan(
    payload: CalculatePanPayload,
    options?: WorkerRpcOptions,
  ): Promise<CalculatePanResult> {
    return this.dispatch(
      WORKER_ACTIONS.CALCULATE_PAN,
      payload,
      executePanFallback,
      options,
    );
  }

  public clampCoordinates(
    payload: ClampCoordinatesPayload,
    options?: WorkerRpcOptions,
  ): Promise<ClampCoordinatesResult> {
    return this.dispatch(
      WORKER_ACTIONS.CLAMP_COORDINATES,
      payload,
      executeClampFallback,
      options,
    );
  }

  public syncState(
    payload: SyncStatePayload,
    options?: WorkerRpcOptions,
  ): Promise<SyncStateResult> {
    return this.dispatch(
      WORKER_ACTIONS.SYNC_STATE,
      payload,
      executeSyncStateFallback,
      options,
    );
  }

  public terminate(): void {
    this.isTerminated = true;
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    const abortReason = new DOMException('Worker terminated', 'AbortError');
    for (const pending of this.pendingRequests.values()) {
      pending.cleanup();
      pending.reject(abortReason);
    }
    this.pendingRequests.clear();
  }

  public isWorkerAvailable(): boolean {
    return this.worker !== null && !this.isTerminated && !this.forceFallback;
  }

  public getPendingCount(): number {
    return this.pendingRequests.size;
  }
}

// ---------------------------------------------------------------------------
// Singleton and Standalone RPC Helpers
// ---------------------------------------------------------------------------

let defaultClient: VectorWorkerClient | null = null;

export function getVectorWorkerClient(): VectorWorkerClient {
  if (!defaultClient) {
    defaultClient = new VectorWorkerClient();
  }
  return defaultClient;
}

export function createVectorWorkerClient(
  options?: VectorWorkerClientOptions,
): VectorWorkerClient {
  return new VectorWorkerClient(options);
}

export function terminateVectorWorkerClient(): void {
  if (defaultClient) {
    defaultClient.terminate();
    defaultClient = null;
  }
}

export function calculateZoomWithWorker(
  payload: CalculateZoomPayload,
  options?: WorkerRpcOptions,
  client?: VectorWorkerClient,
): Promise<CalculateZoomResult> {
  const activeClient = client ?? getVectorWorkerClient();
  return activeClient.calculateZoom(payload, options);
}

export function calculatePanWithWorker(
  payload: CalculatePanPayload,
  options?: WorkerRpcOptions,
  client?: VectorWorkerClient,
): Promise<CalculatePanResult> {
  const activeClient = client ?? getVectorWorkerClient();
  return activeClient.calculatePan(payload, options);
}

export function clampCoordinatesWithWorker(
  payload: ClampCoordinatesPayload,
  options?: WorkerRpcOptions,
  client?: VectorWorkerClient,
): Promise<ClampCoordinatesResult> {
  const activeClient = client ?? getVectorWorkerClient();
  return activeClient.clampCoordinates(payload, options);
}

export function syncStateWithWorker(
  payload: SyncStatePayload,
  options?: WorkerRpcOptions,
  client?: VectorWorkerClient,
): Promise<SyncStateResult> {
  const activeClient = client ?? getVectorWorkerClient();
  return activeClient.syncState(payload, options);
}
