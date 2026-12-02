// server.js directly serves the panel, runtime status, integration and engine resources.
export const runtimeRoutes = {
  '/': ['GET'],
  '/index.html': ['GET'],
  '/icon.svg': ['GET'],
  '/healthz': ['GET'],
  '/api/runtime/version': ['GET'],
  '/api/runtime/state': ['GET'],
  '/api/runtime/engine': ['GET'],
  '/api/runtime/events': ['GET'],
  '/api/engine/recall': ['GET'],
  '/api/runtime/queries': ['GET'],
  '/api/settings/worker': ['GET', 'PATCH'],
  '/api/runtime/worker': ['GET'],
  '/api/runtime/quota': ['GET'],
  '/api/engine/compactions': ['POST'],
  '/api/integrations/hindsight/probes': ['POST'],
  '/api/settings/connections': ['GET', 'PATCH'],
  '/api/engine/observations': ['POST'],
  '/api/engine/consolidations': ['POST']
}
