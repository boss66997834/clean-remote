/** Allow only the browser operations needed for the owner's existing work.
 * Based on the MIT device-gate design by JunieXD and Paraso42. New actions
 * stay closed until reviewed. This is not a multi-user sandbox: a remote
 * prompt or an approval can still run tools with the session's authority.
 */
const ENDPOINTS = new Set([
  '$events', '$events/result', 'remoteAccess/follow',
  'workspace/follow',
  'session/list', 'session/page', 'session/control', 'session/follow', 'session/projections',
  'session/events', 'session/observeEvent', 'session/observeProjections', 'session/observeState', 'session/state',
  'session/search', 'session/wait', 'session/attachment', 'session/prompt', 'session/cancel',
  'session/rename', 'session/updateQueue', 'sessionReferenceResolver/candidates',
  'sessionStatus/follow', 'sessionStatus/mark', 'toolResults/watch',
  'models/catalog', 'session/selectModel',
  'userQuestions/answer', 'userQuestions/attachWait',
  'job/list', 'job/follow', 'goals/get', 'commands/list',
  'fileReferences/list', 'fileUploads/upload', 'workspaceFiles/list', 'workspaceFiles/changes',
  'workspaceFiles/read', 'workspaceFiles/readBytes',
  'workspaceFiles/search', 'workspaceFiles/stat', 'officeKit/generation', 'officeKit/render',
  'settings/describe', 'llm/listProviders', 'llm/listConfigurableProviders', 'web/listProviders',
  'agentPresets/list', 'agentPresets/read', 'agentPresets/composed', 'permissionPresets/catalog',
  'pluginEvents/follow', 'pluginInventory/list', 'pluginRecommendations/describe',
  'account/getState', 'account/watch', 'account/watchExpiry',
  'skills/list', 'messageFeedback/list', 'cotTranslation/limits',
])

const ROUTES = new Map([
  ['/api/file', ['GET', 'HEAD']],
  ['/api/session/uploadFileBinary', ['POST']],
  ['/api/present.host', ['GET']],
  ['/api/changes.summary', ['GET']],
  ['/api/changes.diff', ['GET']],
])

export function allowsEndpoint(endpoint: string): boolean { return ENDPOINTS.has(endpoint) }

export function allowsApiRequest(method: string, pathname: string): boolean {
  const methods = ROUTES.get(pathname)
  if (methods) return methods.includes(method)
  return method === 'POST' && pathname.startsWith('/api/') && allowsEndpoint(pathname.slice(5))
}

/** Sensitive operations are never available as unvalidated endpoints or streams. */
export function allowsApiCall(method: string, pathname: string, args: unknown): boolean {
  if (method !== 'POST' || !args || typeof args !== 'object' || Array.isArray(args)) return false
  if (pathname === '/api/session/create') {
    // SessionController resolves registered IDs. Do not accept an arbitrary
    // local cwd or the implicit process directory from a remote browser.
    const { request } = args as Record<string, unknown>
    return Object.keys(args).length === 1 && !!request && typeof request === 'object'
      && 'workspaceId' in request && typeof request.workspaceId === 'string' && !!request.workspaceId.trim()
      && !('cwd' in request) && Object.keys(request).every(k => ['workspaceId', 'agentPreset', 'sessionId'].includes(k))
  }
  if (pathname !== '/api/settings/mutate') return false
  // Acknowledge the preview notice without accepting any additional settings changes.
  const { ns, ops } = args as Record<string, unknown>
  if (ns !== 'ui-settings-general' || !Array.isArray(ops) || ops.length !== 1) return false
  const change: unknown = ops[0]
  if (!change || typeof change !== 'object') return false
  const { op, path, value, ...extra } = change as Record<string, unknown>
  return op === 'set' && Array.isArray(path) && path.length === 1 && path[0] === 'welcomeNoticeVersion'
    && typeof value === 'string' && value.length <= 128 && Object.keys(extra).length === 0
}

export const allowed = { endpoints: [...ENDPOINTS].sort(), routes: [...ROUTES.keys()].sort(), calls: ['session/create', 'settings/mutate'] }
