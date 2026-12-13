export {
  VectorGallery,
} from './vector-gallery';
export {
  createVectorGalleryStore,
  type VectorGalleryStore,
  type VectorGalleryState,
  type VectorGalleryCoords,
  type VectorGalleryStoreOptions,
} from './vector-gallery-store';
export {
  type AffineMatrix,
  type Point2D,
  type Dimensions2D,
  type Bounds2D,
  type ClampingOptions,
  IDENTITY_AFFINE_MATRIX,
  createIdentityMatrix,
  createTranslationMatrix,
  createScaleMatrix,
  createAffineMatrix,
  multiplyAffineMatrices,
  multiplyMany,
  transformPoint,
  invertAffineMatrix,
  createAnchorZoomMatrix,
  zoomAroundAnchor,
  getMatrixScale,
  getMatrixScaleY,
  calculatePythagoreanDistance,
  pythagoreanHypotenuse,
  clampVectorHypotenuse,
  calculateSafeBounds,
  clampCoordinatesAgainstCathetiAndHypotenuse,
  clampMatrixTranslation,
  stabilizeFloat,
  stabilizeSubpixelDisplacement,
  stabilizeMatrix,
  toCSSMatrix,
  isAffineMatrixEqual,
} from '../../lib/math/affine-matrix';

export * from "@induktr/contracts";