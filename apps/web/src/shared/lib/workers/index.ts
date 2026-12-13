/**
 * ============================================================================
 * Induktr Studio v2.0 — Web Workers Module
 * ============================================================================
 */

export {
  VectorWorkerClient,
  WORKER_ACTIONS,
  getVectorWorkerClient,
  createVectorWorkerClient,
  terminateVectorWorkerClient,
  calculateZoomWithWorker,
  calculatePanWithWorker,
  clampCoordinatesWithWorker,
  syncStateWithWorker,
  executeZoomFallback,
  executePanFallback,
  executeClampFallback,
  executeSyncStateFallback,
  type WorkerAction,
  type CalculateZoomPayload,
  type CalculateZoomResult,
  type CalculatePanPayload,
  type CalculatePanResult,
  type ClampCoordinatesPayload,
  type ClampCoordinatesResult,
  type SyncStatePayload,
  type SyncStateResult,
  type ActionPayloadMap,
  type ActionResultMap,
  type WorkerRequestEnvelope,
  type WorkerSuccessResponse,
  type WorkerErrorResponse,
  type WorkerResponseEnvelope,
  type VectorWorkerClientOptions,
  type WorkerRpcOptions,
} from './vector-worker-client';
