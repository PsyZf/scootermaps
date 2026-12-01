import type { HudBounds } from './types';

export interface HudPosition {
  x: number;
  y: number;
}

export interface HudSafeRect {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/**
 * Computes the inclusive [minX..maxX, minY..maxY] rectangle within which the HUD card's
 * top-left corner remains strictly inside safe viewport bounds.
 */
export function getHudSafeRect(bounds: HudBounds): HudSafeRect {
  const edgePadding = Number.isFinite(bounds.edgePadding)
    ? Math.max(0, bounds.edgePadding)
    : 0;
  const topInset = Number.isFinite(bounds.topInset)
    ? Math.max(0, bounds.topInset)
    : 0;
  const bottomInset = Number.isFinite(bounds.bottomInset)
    ? Math.max(0, bounds.bottomInset)
    : 0;
  const containerWidth = Number.isFinite(bounds.containerWidth)
    ? Math.max(0, bounds.containerWidth)
    : 0;
  const containerHeight = Number.isFinite(bounds.containerHeight)
    ? Math.max(0, bounds.containerHeight)
    : 0;
  const cardWidth = Number.isFinite(bounds.cardWidth)
    ? Math.max(0, bounds.cardWidth)
    : 0;
  const cardHeight = Number.isFinite(bounds.cardHeight)
    ? Math.max(0, bounds.cardHeight)
    : 0;

  const minX = edgePadding;
  const maxX = Math.max(minX, containerWidth - cardWidth - edgePadding);
  const minY = topInset + edgePadding;
  const maxY = Math.max(
    minY,
    containerHeight - cardHeight - bottomInset - edgePadding
  );

  return { minX, maxX, minY, maxY };
}

/**
 * Clamps a HUD card's top-left (x, y) position strictly inside safe viewport bounds.
 */
export function clampHudPosition(
  x: number,
  y: number,
  bounds: HudBounds
): HudPosition {
  const { minX, maxX, minY, maxY } = getHudSafeRect(bounds);
  const safeX = Number.isFinite(x) ? x : minX;
  const safeY = Number.isFinite(y) ? y : minY;

  return {
    x: Math.min(maxX, Math.max(minX, safeX)),
    y: Math.min(maxY, Math.max(minY, safeY)),
  };
}

/**
 * Snaps a HUD card position to the nearest safe viewport corner (TL, TR, BL, BR).
 */
export function snapHudToNearestCorner(
  x: number,
  y: number,
  bounds: HudBounds
): HudPosition {
  const { minX, maxX, minY, maxY } = getHudSafeRect(bounds);
  const clamped = clampHudPosition(x, y, bounds);

  const midX = (minX + maxX) / 2;
  const midY = (minY + maxY) / 2;

  return {
    x: clamped.x <= midX ? minX : maxX,
    y: clamped.y <= midY ? minY : maxY,
  };
}

/**
 * Returns the default HUD resting corner (bottom-right safe corner).
 */
export function getDefaultHudPosition(bounds: HudBounds): HudPosition {
  const { maxX, maxY } = getHudSafeRect(bounds);
  return { x: maxX, y: maxY };
}
