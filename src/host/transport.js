// DSH authenticates the dedicated RPC channel and supplies the caller's live
// Peer. Desktop and web logins each own a Peer distinct from browserPeer.
export function createRpcHandler(backend) {
  // Some desktop transports cancel the caller's promise before the host
  // receives the abort. Only this peer's transient ART previews are stoppable.
  const previews = new WeakMap();
  return async (endpoint, payload, signal, peer) => {
    if (peer?.principal?.kind !== 'owner' || peer.signal?.aborted !== false) {
      return { ok: false, error: { code: 'FORBIDDEN', message: 'An active DSH owner session is required.', details: {} } };
    }
    if (endpoint !== 'photograph.dispatch') {
      return { ok: false, error: { code: 'UNKNOWN_ENDPOINT', message: 'Unknown Photograph endpoint.', details: {} } };
    }
    let active = signal ? AbortSignal.any([peer.signal, signal]) : peer.signal;
    const id = payload?.previewId;
    let controller;
    try {
      active.throwIfAborted();
      if (payload?.method === 'cancelEditPreview') {
        const job = previews.get(peer)?.get(id);
        if (job && job.scanId === payload.scanId && job.assetId === payload.assetId) job.controller.abort();
        return { ok: true, value: {} };
      }
      if (payload?.method === 'photoEditImage' && !payload.exportCopy && !payload.cameraReference &&
          (payload.engine === 'art' || payload.engine === 'art-camera') &&
          typeof id === 'string' && id.length > 0 && id.length <= 96) {
        const jobs = previews.get(peer) ?? new Map();
        if (jobs.has(id)) return { ok: false, error: { code: 'DUPLICATE_PREVIEW', message: 'Duplicate preview request.' } };
        controller = new AbortController();
        jobs.set(id, { scanId: payload.scanId, assetId: payload.assetId, controller });
        previews.set(peer, jobs);
        active = AbortSignal.any([active, controller.signal]);
      }
      return { ok: true, value: await backend.dispatch(payload, { caller: 'user', signal: active }) };
    } catch (error) {
      const code = error.name === 'AbortError' ? 'CANCELLED' : error.code || 'PHOTO_ERROR';
      return { ok: false, error: { code, message: error.message || 'Photo operation failed.', details: {} } };
    } finally {
      if (controller) previews.get(peer)?.delete(id);
    }
  };
}
