import type { AffineMatrix } from './index';
import {
  getMatrixScale,
  stabilizeMatrix,
  isAffineMatrixEqual,
} from './index';
import type { VectorWorkerClient } from '../../lib/workers/index';
import type { Dimensions2D, ClampingOptions } from '../../lib/math/affine-matrix';
import { clampMatrixTranslation } from '../../lib/math/affine-matrix';

export interface VectorGalleryCoords {
  readonly x: number;
  readonly y: number;
}

export interface VectorGalleryState {
  readonly isLoaded: boolean;
  readonly matrix: AffineMatrix;
  readonly targetMatrix: AffineMatrix;
  readonly zoomPercent: number;
  readonly coords: VectorGalleryCoords;
  readonly isDragging: boolean;
}

export interface VectorGalleryStoreOptions {
  readonly initialZoom?: number;
  readonly initialMatrix?: AffineMatrix;
  readonly workerClient?: VectorWorkerClient | null;
  readonly enableWorker?: boolean;
}

export interface VectorGalleryStore {
  getState(): VectorGalleryState;
  getSnapshot(): VectorGalleryState;
  getServerSnapshot(): VectorGalleryState;
  subscribe(listener: () => void): () => void;
  setLoaded(isLoaded: boolean): void;
  setDragging(isDragging: boolean): void;
  setTargetMatrix(targetMatrix: AffineMatrix): void;
  commitMatrix(matrix: AffineMatrix, dpr?: number): void;
  scheduleMatrix(targetMatrix: AffineMatrix, dpr?: number): void;
  cancelScheduledMatrix(): void;
  reset(initialZoom?: number): void;
  destroy(): void;
  syncStateWithWorker(dpr?: number, client?: VectorWorkerClient): Promise<VectorGalleryState>;
  clampAndCommitWithWorker(
    container: Dimensions2D,
    content: Dimensions2D,
    options?: ClampingOptions,
    dpr?: number,
    client?: VectorWorkerClient,
  ): Promise<VectorGalleryState>;
  getWorkerClient(): VectorWorkerClient | null;
}

export function createVectorGalleryStore(
  options: VectorGalleryStoreOptions = {},
): VectorGalleryStore {
  const initialZoom = options.initialZoom ?? 1.0;
  const initialMatrix: AffineMatrix = options.initialMatrix ?? [
    initialZoom,
    0,
    0,
    initialZoom,
    0,
    0,
  ];
  const initialScale = getMatrixScale(initialMatrix);
  const initialState: VectorGalleryState = {
    isLoaded: false,
    matrix: initialMatrix,
    targetMatrix: initialMatrix,
    zoomPercent: Math.round(initialScale * 100),
    coords: {
      x: Math.round(initialMatrix[4]),
      y: Math.round(initialMatrix[5]),
    },
    isDragging: false,
  };

  let currentState: VectorGalleryState = initialState;
  const serverSnapshot: VectorGalleryState = Object.freeze({ ...initialState });
  const listeners = new Set<() => void>();
  let rafId: number | null = null;
  let pendingTargetMatrix: AffineMatrix | null = null;
  let pendingDpr = 1;
  const workerClient: VectorWorkerClient | null = options.workerClient ?? null;

  function notify(): void {
    for (const listener of listeners) {
      listener();
    }
  }

  function commitMatrix(nextMatrix: AffineMatrix, dpr = 1): void {
    const stabilized = stabilizeMatrix(nextMatrix, dpr);
    const scale = getMatrixScale(stabilized);
    const zoomPercent = Math.round(scale * 100);
    const coords: VectorGalleryCoords = {
      x: Math.round(stabilized[4]),
      y: Math.round(stabilized[5]),
    };

    if (
      isAffineMatrixEqual(currentState.matrix, stabilized) &&
      isAffineMatrixEqual(currentState.targetMatrix, nextMatrix) &&
      currentState.zoomPercent === zoomPercent &&
      currentState.coords.x === coords.x &&
      currentState.coords.y === coords.y
    ) {
      return;
    }

    currentState = {
      ...currentState,
      matrix: stabilized,
      targetMatrix: nextMatrix,
      zoomPercent,
      coords,
    };
    notify();
  }

  function cancelScheduledMatrix(): void {
    if (rafId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
      }
      rafId = null;
    }
    pendingTargetMatrix = null;
  }

  function scheduleMatrix(nextTargetMatrix: AffineMatrix, dpr = 1): void {
    pendingTargetMatrix = nextTargetMatrix;
    pendingDpr = dpr;

    currentState = {
      ...currentState,
      targetMatrix: nextTargetMatrix,
    };

    if (rafId !== null) return;

    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(() => {
        rafId = null;
        if (pendingTargetMatrix) {
          const target = pendingTargetMatrix;
          pendingTargetMatrix = null;
          commitMatrix(target, pendingDpr);
        }
      });
    } else {
      pendingTargetMatrix = null;
      commitMatrix(nextTargetMatrix, dpr);
    }
  }

  function setLoaded(isLoaded: boolean): void {
    if (currentState.isLoaded === isLoaded) return;
    currentState = { ...currentState, isLoaded };
    notify();
  }

  function setDragging(isDragging: boolean): void {
    if (currentState.isDragging === isDragging) return;
    currentState = { ...currentState, isDragging };
    notify();
  }

  function setTargetMatrix(targetMatrix: AffineMatrix): void {
    if (isAffineMatrixEqual(currentState.targetMatrix, targetMatrix)) return;
    currentState = { ...currentState, targetMatrix };
    notify();
  }

  function reset(newZoom?: number): void {
    cancelScheduledMatrix();
    const zoom = newZoom ?? initialZoom;
    const m: AffineMatrix = [zoom, 0, 0, zoom, 0, 0];
    const scale = getMatrixScale(m);
    currentState = {
      ...currentState,
      matrix: m,
      targetMatrix: m,
      zoomPercent: Math.round(scale * 100),
      coords: {
        x: Math.round(m[4]),
        y: Math.round(m[5]),
      },
      isDragging: false,
    };
    notify();
  }

  function destroy(): void {
    cancelScheduledMatrix();
    listeners.clear();
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  async function syncStateWithWorker(
    dpr = 1,
    client?: VectorWorkerClient,
  ): Promise<VectorGalleryState> {
    const activeClient = client ?? workerClient;
    if (!activeClient) {
      commitMatrix(currentState.targetMatrix, dpr);
      return currentState;
    }
    const result = await activeClient.syncState({
      matrix: currentState.matrix,
      targetMatrix: currentState.targetMatrix,
      dpr,
    });
    if (
      isAffineMatrixEqual(currentState.matrix, result.matrix) &&
      isAffineMatrixEqual(currentState.targetMatrix, result.targetMatrix) &&
      currentState.zoomPercent === result.zoomPercent &&
      currentState.coords.x === result.coords.x &&
      currentState.coords.y === result.coords.y
    ) {
      return currentState;
    }
    currentState = {
      ...currentState,
      matrix: result.matrix,
      targetMatrix: result.targetMatrix,
      zoomPercent: result.zoomPercent,
      coords: result.coords,
    };
    notify();
    return currentState;
  }

  async function clampAndCommitWithWorker(
    container: Dimensions2D,
    content: Dimensions2D,
    clampingOptions?: ClampingOptions,
    dpr = 1,
    client?: VectorWorkerClient,
  ): Promise<VectorGalleryState> {
    const activeClient = client ?? workerClient;
    if (!activeClient) {
      const clamped = clampMatrixTranslation(
        currentState.targetMatrix,
        container,
        content,
        clampingOptions,
      );
      commitMatrix(clamped, dpr);
      return currentState;
    }
    const result = await activeClient.clampCoordinates({
      matrix: currentState.targetMatrix,
      container,
      content,
      options: clampingOptions,
      dpr,
    });
    commitMatrix(result.matrix, dpr);
    return currentState;
  }

  return {
    getState: () => currentState,
    getSnapshot: () => currentState,
    getServerSnapshot: () => serverSnapshot,
    subscribe,
    setLoaded,
    setDragging,
    setTargetMatrix,
    commitMatrix,
    scheduleMatrix,
    cancelScheduledMatrix,
    reset,
    destroy,
    syncStateWithWorker,
    clampAndCommitWithWorker,
    getWorkerClient: () => workerClient,
  };
}
