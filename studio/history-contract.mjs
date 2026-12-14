// Single wire contract for named-version operations. The MCP adapter and the
// Studio HTTP server both consume this list so adding a version field cannot
// make one side reject a request the other side advertises.

export const VERSION_ACTION_KEYS = Object.freeze([
  'action', 'name', 'versionId', 'baseRevision', 'previewHash', 'idempotencyKey',
  'projectDir', 'url', 'port', 'simulateCrashStage',
]);

export function pickVersionActionInput(args = {}) {
  const out = {};
  for (const key of VERSION_ACTION_KEYS) {
    if (args[key] !== undefined) out[key] = args[key];
  }
  return out;
}

export function unknownVersionActionKeys(body = {}) {
  const allowed = new Set(VERSION_ACTION_KEYS);
  return Object.keys(body).filter(key => !allowed.has(key));
}
