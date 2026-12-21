/**
 * Centralized requestAnimationFrame Registry (P2-10):
 * - Single gateway for all rAF scheduling/cancellation across greeter modules.
 * - Guarantees `getActiveRafCount()` automatically tracks every active rAF loop.
 */

const activeRafs = new Map();
let nextHandleId = 1;

export function requestRaf(callback) {
  if (typeof callback !== 'function') {
    throw new TypeError('requestRaf requires a callback function');
  }
  const handleId = nextHandleId;
  nextHandleId += 1;

  const nativeId = globalThis.requestAnimationFrame((timestamp) => {
    if (!activeRafs.has(handleId)) return;
    activeRafs.delete(handleId);
    callback(timestamp);
  });

  activeRafs.set(handleId, nativeId);
  return handleId;
}

export function cancelRaf(handleId) {
  if (handleId === null || handleId === undefined) return false;
  const nativeId = activeRafs.get(handleId);
  if (nativeId === undefined) return false;
  activeRafs.delete(handleId);
  globalThis.cancelAnimationFrame(nativeId);
  return true;
}

export function getActiveRafCount() {
  return activeRafs.size;
}
