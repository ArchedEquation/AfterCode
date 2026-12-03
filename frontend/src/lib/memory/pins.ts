/**
 * Records the viewer has placed by hand. Kept in this browser only (a per-viewer convenience):
 * the layout is deterministic, so a saved position means the same thing on the next visit.
 */
import type { Model } from "@/lib/memory/model";

const VERSION = "v2";
const keyOf = (repoId: string) => `aftercode:memory:${VERSION}:pins:${repoId}`;

export function loadPins(repoId: string, model: Model): number {
  let saved: Record<string, [number, number]> = {};
  try {
    saved = JSON.parse(window.localStorage.getItem(keyOf(repoId)) ?? "{}") ?? {};
  } catch {
    return 0;
  }
  let count = 0;
  for (const [id, position] of Object.entries(saved)) {
    const index = model.byId.get(id);
    if (index === undefined || !Array.isArray(position) || position.length !== 2) continue;
    const [x, y] = position;
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const node = model.nodes[index];
    node.pinned = true;
    node.x = x;
    node.y = y;
    count++;
  }
  return count;
}

export function savePins(repoId: string, model: Model): void {
  const pins: Record<string, [number, number]> = {};
  for (const node of model.nodes) if (node.pinned) pins[node.id] = [Math.round(node.x * 10) / 10, Math.round(node.y * 10) / 10];
  try {
    if (Object.keys(pins).length) window.localStorage.setItem(keyOf(repoId), JSON.stringify(pins));
    else window.localStorage.removeItem(keyOf(repoId));
  } catch {
    /* storage unavailable (private window, blocked site data): pins last for this visit only */
  }
}
