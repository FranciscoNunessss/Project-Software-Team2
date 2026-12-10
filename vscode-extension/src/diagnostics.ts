/** Opt-in, local timing only. Never pass request bodies, headers, URLs or errors here. */
export type Timing = { sequence: number; startedMs: number; phase: 'api' | 'stream' | 'firstText' | 'reload'; route: string; method?: string; ms: number; status?: number; outcome: 'ok' | 'error' | 'cancelled' }
const routes = new Set(['/api/health', '/api/features', '/api/providers', '/api/auth/me', '/api/llm-options', '/api/llm-configs', '/api/evaluations', '/api/model-checks', '/api/chats', '/api/analyze', '/api/sessions', '/api/context', '/api/prompt-coach/settings', '/api/chat/settings', '/api/progress', '/api/progress/pending', '/api/progress/activity', '/api/progress/dashboard', '/api/progress/outcomes', '/api/progress/learning', '/api/progress/coaching', '/api/progress/indicators', '/api/progress/savings', '/api/progress/goal', '/api/progress/feedback', '/api/progress/team-goals', '/api/organisations', '/api/teams/overview'])
const tabs = new Set(['analysis', 'analyse', 'progress', 'team', 'profile', 'models', 'shortcuts'])
let session = 0
let enabled = false
let sequence = 0
let captureStarted = 0
let samples: Timing[] = []
let write: ((sample: Timing) => void) | undefined

export function startDiagnostics(sink?: (sample: Timing) => void): void {
  session++
  enabled = true
  sequence = 0
  captureStarted = performance.now()
  samples = []
  write = sink
}

export function stopDiagnostics(): void { enabled = false; write = undefined }
export function diagnosticSamples(): Timing[] { return samples.map(sample => ({ ...sample })) }

function safeRoute(route: string): string {
  const clean = route.split('?')[0]
  if (routes.has(clean) || tabs.has(clean)) return clean
  if (/^\/api\/chats\/[^/]+\/messages(?:\/[^/]+\/retry)?$/.test(clean)) return '/api/chats/:id/messages'
  if (/^\/api\/chats\/[^/]+$/.test(clean)) return '/api/chats/:id'
  if (/^\/api\/sessions\/[^/]+$/.test(clean)) return '/api/sessions/:id'
  const group = /^\/api\/groups\/[^/]+\/(dashboard|learning|goal|consent|consent\/view)$/.exec(clean)
  if (group) return `/api/groups/:id/${group[1]}`
  return 'other'
}

/**
 * I8: the first opening, measured once per activation from the start of activate().
 * Always on because a capture cannot be started before activation; it stays in memory,
 * holds only durations, a tab name and an outcome, and is shown by Show latency report.
 */
export type Startup = {
  activatedMs?: number
  viewResolvedMs?: number
  pageReadyMs?: number
  firstDataMs?: number
  firstDataTab?: string
  firstDataOutcome?: 'ok' | 'signedOut' | 'error'
}
type StartupStep = 'activated' | 'viewResolved' | 'pageReady'
const stepField: Record<StartupStep, keyof Startup> = { activated: 'activatedMs', viewResolved: 'viewResolvedMs', pageReady: 'pageReadyMs' }
let startupOrigin: number | undefined
let startup: Startup = {}

export function beginStartup(now = performance.now()): void {
  startupOrigin = now
  startup = {}
}

function sinceStartup(): number | undefined {
  return startupOrigin === undefined ? undefined : Math.round((performance.now() - startupOrigin) * 10) / 10
}

/** Records a step the first time only; later views or reloads never overwrite it. */
export function markStartup(step: StartupStep): void {
  const field = stepField[step]
  const ms = sinceStartup()
  if (ms === undefined || startup[field] !== undefined) return
  ;(startup as Record<string, unknown>)[field] = ms
}

/** The first time the panel receives content (or a signed-out / failure page) after opening. */
export function markFirstData(tab: string, outcome: NonNullable<Startup['firstDataOutcome']>): void {
  const ms = sinceStartup()
  if (ms === undefined || startup.firstDataMs !== undefined || startup.viewResolvedMs === undefined) return
  startup.firstDataMs = ms
  startup.firstDataTab = tabs.has(tab) ? tab : 'other'
  startup.firstDataOutcome = outcome
}

export function startupTimings(): Startup & { complete: boolean } {
  return { ...startup, complete: startup.firstDataMs !== undefined }
}

/** Allocate a timer at entry, so overlapping requests can be reconstructed by sequence. */
export function beginTiming(phase: Timing['phase'], route: string, method?: string): (outcome?: Timing['outcome'], status?: number) => void {
  if (!enabled) return () => undefined
  const started = performance.now()
  const generation = session
  const id = ++sequence
  const safe = safeRoute(route)
  let ended = false
  return (outcome = 'ok', status) => {
    if (ended || !enabled || session !== generation) return
    ended = true
    const sample: Timing = { sequence: id, startedMs: Math.round((started - captureStarted) * 10) / 10, phase, route: safe, ms: Math.round((performance.now() - started) * 10) / 10, outcome }
    if (method && ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method.toUpperCase())) sample.method = method.toUpperCase()
    if (status !== undefined) sample.status = status
    samples.push(sample)
    if (samples.length > 1000) samples.shift()
    try { write?.({ ...sample }) } catch { /* Diagnostics must never break a request. */ }
  }
}
