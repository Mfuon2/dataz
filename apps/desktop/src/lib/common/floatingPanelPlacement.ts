export interface FloatingPanelPlacementOptions {
  /** Top of the trigger element (same coordinate system as the boundary) */
  triggerTop: number;
  /** Bottom of the trigger element (same coordinate system as the boundary) */
  triggerBottom: number;
  /** Total height of the floating panel */
  panelHeight: number;
  /** Top bound of the available area (e.g. top of the clipping container or the viewport) */
  boundaryTop: number;
  /** Bottom bound of the available area (e.g. bottom of the clipping container or the viewport) */
  boundaryBottom: number;
  /** Gap between the trigger element and the panel */
  gap?: number;
}

/**
 * Decide which way the floating panel opens based on the space around the trigger.
 * Prefer opening downward; open upward when it doesn't fit below but fits above;
 * when neither side fits, pick the larger side to minimise clipping.
 */
export function floatingPanelPlacement(options: FloatingPanelPlacementOptions): "top" | "bottom" {
  const gap = options.gap ?? 4;
  const spaceBelow = options.boundaryBottom - options.triggerBottom;
  const spaceAbove = options.triggerTop - options.boundaryTop;
  // Keep the default downward placement when the panel fits below
  if (spaceBelow >= gap + options.panelHeight) return "bottom";
  // Flip upward when there isn't enough room below but enough above
  if (spaceAbove >= gap + options.panelHeight) return "top";
  // When neither side fits fully, pick the side with more room
  return spaceBelow >= spaceAbove ? "bottom" : "top";
}
