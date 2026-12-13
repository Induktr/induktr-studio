/**
 * ============================================================================
 * Induktr Studio v2.0 — Vector Math Web Worker
 * Off-thread Affine Matrix Math, Clamping, Subpixel Stabilization & State Sync
 * ============================================================================
 */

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

export interface WorkerRequest<A extends WorkerAction = WorkerAction, P = unknown> {
  readonly requestId: string;
  readonly action: A;
  readonly payload: P;
}

export interface WorkerSuccessResponse<R = unknown> {
  readonly requestId: string;
  readonly success: true;
  readonly result: R;
  readonly error?: never;
}

export interface WorkerErrorResponse {
  readonly requestId: string;
  readonly success: false;
  readonly error: string;
  readonly result?: never;
}

export type WorkerResponse<R = unknown> = WorkerSuccessResponse<R> | WorkerErrorResponse;

export function processCalculateZoom(payload: CalculateZoomPayload): CalculateZoomResult {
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

export function processCalculatePan(payload: CalculatePanPayload): CalculatePanResult {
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

export function processClampCoordinates(payload: ClampCoordinatesPayload): ClampCoordinatesResult {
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

export function processSyncState(payload: SyncStatePayload): SyncStateResult {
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

export function handleWorkerMessage(event: MessageEvent<WorkerRequest>): void {
  const data = event.data;
  if (!data || typeof data !== 'object' || !data.requestId || !data.action) {
    return;
  }
  const { requestId, action, payload } = data;

  try {
    let result: unknown;
    switch (action) {
      case WORKER_ACTIONS.CALCULATE_ZOOM:
        result = processCalculateZoom(payload as CalculateZoomPayload);
        break;
      case WORKER_ACTIONS.CALCULATE_PAN:
        result = processCalculatePan(payload as CalculatePanPayload);
        break;
      case WORKER_ACTIONS.CLAMP_COORDINATES:
        result = processClampCoordinates(payload as ClampCoordinatesPayload);
        break;
      case WORKER_ACTIONS.SYNC_STATE:
        result = processSyncState(payload as SyncStatePayload);
        break;
      default:
        throw new Error(`Unsupported worker action: ${String(action)}`);
    }

    const response: WorkerSuccessResponse = {
      requestId,
      success: true,
      result,
    };
    sendWorkerResponse(response);
  } catch (error) {
    const errorResponse: WorkerErrorResponse = {
      requestId,
      success: false,
      error: error instanceof Error ? error.message : String(error),
    };
    sendWorkerResponse(errorResponse);
  }
}

interface WorkerScopeBridge {
  postMessage: (message: unknown) => void;
  addEventListener: (
    type: 'message' | 'error',
    listener: (event: MessageEvent<WorkerRequest>) => void,
  ) => void;
}

const workerScope: WorkerScopeBridge =
  typeof self !== 'undefined'
    ? (self as unknown as WorkerScopeBridge)
    : ({} as WorkerScopeBridge);

function sendWorkerResponse(response: WorkerResponse): void {
  if (typeof workerScope.postMessage === 'function') {
    workerScope.postMessage(response);
  }
}

if (typeof workerScope.addEventListener === 'function') {
  workerScope.addEventListener('message', handleWorkerMessage);
}
