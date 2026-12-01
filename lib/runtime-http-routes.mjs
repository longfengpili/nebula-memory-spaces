// server.js handles these paths directly, including the personal-profile POST handoff.
export const runtimeRoutes = {
  '/': ['GET'],
  '/index.html': ['GET'],
  '/icon.svg': ['GET'],
  '/healthz': ['GET'],
  '/version': ['GET'],
  '/state': ['GET'],
  '/engine-status': ['GET'],
  '/events': ['GET'],
  '/api/engine/recall': ['GET'],
  '/queries': ['GET'],
  '/worker-settings': ['GET', 'POST'],
  '/worker-status': ['GET'],
  '/quota-status': ['GET'],
  '/api/personal/profile': ['POST'],
  '/compact': ['POST'],
  '/hindsight-probe': ['GET', 'POST'],
  '/connection-settings': ['GET', 'POST'],
  '/observe': ['POST'],
  '/consolidate': ['POST']
}
