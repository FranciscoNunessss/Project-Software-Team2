import * as vscode from 'vscode'
import { ApiError, Backend } from './backend'
import type { Analysis, Coach, CoachMode, LlmOption, LlmOptions, OutcomeReason, OutcomeValue } from './api'
import { canAssess, SERVER_TIMEOUT_MS,
  analysisPlan,
  checkLmStudioModels,
  connectionLabel,
  describeFailure,
  destination,
  fileName,
  improvedText,
  isLocalProvider,
  isSecretFile,
  lmStudioModelsUrl,
  secretsIn,
  servedBy,
  taskFrom,
  type Connection,
  otherAssessors,
  otherModels,
  planWith } from './core'
import { assessedBy, renderAnalysis, summaryLine, textSummary, qualityView, type Disputes } from './format'
import { hintsOn, missingParts } from './hints'
import { PROVIDERS } from './models'
import { describeProject, detectProject } from './projectcontext'
import { readProjectFiles } from './projectfiles'

export const DIFF_SCHEME = 'adaptai-coach'
export const ANALYSIS_SCHEME = 'adaptai-analysis'
const MAX_FILE_BYTES = 200_000
// A local reasoning model can need minutes for a structured answer; the backend stops at its own limit
// (ADAPTAI_TIMEOUT_SECONDS, 120 s by default), so this one is a little longer and only catches a hung connection.
const ANALYSIS_TIMEOUT_MS = 150_000
const SYNTHETIC = 'Explain what an API is in one sentence. This is a synthetic connectivity test.'

export type Target = { uri: vscode.Uri; range: vscode.Range; original: string }

/** What the user asked to analyse, kept so a failed attempt can be repeated exactly. */
type Request = {
  raw: string
  source: 'selection' | 'file' | 'clipboard' | 'text'
  name?: string
  target?: Target
  /** The file was analysed because nothing was selected. */
  noSelection?: boolean
  /** The Prompt Coach will be asked about the same text afterwards. */
  thenCoach?: boolean
  /** The result is shown by the AdaptAI page, so no document is opened. */
  quiet?: boolean
  /** The session the analysis was asked in, with the analysis before it, so Retry stays there, also when it is none (FIX-01). */
  session?: { sessionId?: string; previousId?: string }
}

/** One analysis and what was done with it. */
export type Result = {
  task: string
  analysis: Analysis
  via?: LlmOption
  target?: Target
  truncated: boolean
  at: string
  source: string
  coachAvailable: boolean
  /** The answers to the disputes of this analysis (PRG-05). */
  disputes?: Disputes
  /** The project line that went with the analysis (PRJ-02), or an empty text. */
  project?: string
  /** This analysis was made earlier for the same text and is used again, so the Coach request is the only one sent now (IMP-02). */
  reused?: boolean
  /** Where the text came from the last time it was analysed or used again: the Coach question names it, and a whole file always asks (RES-03). */
  sent?: { source: Request['source']; name?: string }
  coach?: Coach
  coachMode?: CoachMode
  improved?: string
  /** What the Coach request was made under: the sign-in, the backend and the deletions of the whole history before it. */
  under?: { target: string; erasures: number }
  error?: string
  /** The last Coach request was cancelled by you, so its error is not a failure (FIX-02). */
  cancelled?: boolean
  /** The backend does not store this analysis any more, so the Coach does not use it again (FIX-15). */
  gone?: boolean
}

export function explain(error: unknown, provider?: string): string {
  if (error instanceof ApiError) return provider && error.status !== 0 ? describeFailure(error.status, error.detail, provider) : error.friendly
  if (error instanceof Error && error.name === 'AbortError') return 'Cancelled.'
  if (error instanceof Error && error.name === 'TimeoutError') return 'The request timed out. The AdaptAI server may be waking up (it sleeps when idle) or the model may be busy; retry in a moment.'
  return `Could not reach the backend: ${error instanceof Error ? error.message : String(error)}`
}

const isCancel = (message: string): boolean => message === 'Cancelled.'

/**
 * Analyse from the editor. Gets the text, asks consent, calls the API and shows the result as a Markdown
 * document next to the editor, with the actions of the app (Prompt Coach, task solved, copy). The model
 * that analyses is the project's assessor (ADR-014 A11); the model you pick is for the chat.
 */
export class Analyser implements vscode.TextDocumentContentProvider, vscode.CodeLensProvider {
  private readonly virtual = new Map<string, string>()
  readonly results = new Map<string, Result>()
  private counter = 0
  private readonly refreshed = new vscode.EventEmitter<void>()
  readonly onDidAnalyse = this.refreshed.event
  private readonly lensChanged = new vscode.EventEmitter<void>()
  readonly onDidChangeCodeLenses = this.lensChanged.event
  readonly virtualRefresh = new vscode.EventEmitter<vscode.Uri>()
  readonly onDidChange = this.virtualRefresh.event
  private lastRequest: Request | undefined
  readonly connections = new Map<string, Connection>()
  /** How long a model request may take before it is stopped. */
  timeoutMs = ANALYSIS_TIMEOUT_MS
  /** A past session the next analysis continues (the app's "Continue in Assistant"): same session, compared with the last analysis. */
  continueFrom: { sessionId: string; previousId: string; title: string } | undefined
  /** Why the last analysis failed, for the page's analysis panel (the reason of the failure, never an answer). */
  lastError: string | undefined

  /** The sessions deleted from this window, and how often the whole history was: no Coach proposal on them is used (FIX-09). */
  private readonly deletedSessions = new Set<string>()
  private erasures = 0

  constructor(private readonly backend: Backend) {}

  // ---- virtual documents -------------------------------------------------------------------

  provideTextDocumentContent(uri: vscode.Uri): string {
    if (uri.scheme === ANALYSIS_SCHEME) {
      const result = this.results.get(uri.path.replace(/^\//, '').replace(/\.md$/, ''))
      return result ? this.render(result) : '# This analysis is no longer in memory\n\nAnalyse again, or open it from the history.'
    }
    return this.virtual.get(uri.path) ?? ''
  }

  private render(result: Result): string {
    const base = renderAnalysis(result.analysis, { source: result.source, truncated: result.truncated, at: result.at })
    if (!result.coach && !result.error) return base
    const lines = [base, '## Prompt Coach', '']
    if (result.error) lines.push(`**The Prompt Coach failed:** ${result.error}`, '')
    if (result.coach) {
      if (result.coach.status === 'nothing_to_improve') lines.push('Nothing to improve: every dimension of this analysis is already clear.', '')
      for (const item of result.coach.suggestions) {
        lines.push(`- **${item.title}** (${item.dimension}, ${item.kind}): ${item.rationale}`)
        if (item.kind === 'edit' && item.quote) lines.push(`  - replace “${item.quote}” with “${item.replacement ?? ''}”`)
      }
      for (const question of result.coach.open_questions) lines.push(`- Question: ${question}`)
      if (result.coach.fallback) lines.push('', '_Fallback: the model was unavailable or its output was unusable, so these are standard questions from the rubric._')
      if (result.improved) lines.push('', `Improved text (${result.coachMode}):`, '', '```text', result.improved, '```')
    }
    return lines.join('\n') + '\n'
  }

  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    if (document.uri.scheme !== ANALYSIS_SCHEME) return []
    const id = document.uri.path.replace(/^\//, '').replace(/\.md$/, '')
    const result = this.results.get(id)
    if (!result) return []
    const top = new vscode.Range(0, 0, 0, 0)
    const lens = (title: string, command: string) => new vscode.CodeLens(top, { title, command, arguments: [id] })
    const lenses = [lens('$(copy) Copy summary', 'adaptai.copySummary'), lens('$(check) Did this solve your task?', 'adaptai.taskOutcome'), lens('$(pass) Use this model in the chat', 'adaptai.useModel')]
    if (result.coachAvailable) lenses.unshift(lens('$(lightbulb) Prompt Coach: improve', 'adaptai.coachResult'))
    return lenses
  }

  // ---- entry points ------------------------------------------------------------------------

  /** The selection; with nothing selected, the whole file (the confirmation says so). */
  async fromEditor(opts: { wholeFile?: boolean; thenCoach?: boolean; quiet?: boolean } = {}): Promise<Result | undefined> {
    const editor = vscode.window.activeTextEditor
    if (!editor) return void vscode.window.showInformationMessage('AdaptAI: open a file and select the prompt you want to analyse.')
    const name = fileName(editor.document.uri.path)
    if (isSecretFile(name)) return void vscode.window.showWarningMessage(`AdaptAI: ${name} holds secrets by convention and is never sent.`)
    const selected = opts.wholeFile ? '' : editor.document.getText(editor.selection)
    if (selected.trim()) {
      return this.run({ raw: selected, source: 'selection', name, quiet: opts.quiet, thenCoach: opts.thenCoach, target: { uri: editor.document.uri, range: editor.selection, original: selected } })
    }
    const range = editor.document.validateRange(new vscode.Range(0, 0, editor.document.lineCount, 0))
    const whole = editor.document.getText(range)
    if (!whole.trim()) return void vscode.window.showInformationMessage(`AdaptAI: ${name} is empty, so there is nothing to analyse.`)
    return this.run({ raw: whole, source: 'file', name, quiet: opts.quiet, noSelection: !opts.wholeFile, thenCoach: opts.thenCoach, target: { uri: editor.document.uri, range, original: whole } })
  }

  async fromUri(uri: vscode.Uri | undefined): Promise<Result | undefined> {
    if (!uri) return this.fromEditor({ wholeFile: true })
    const name = fileName(uri.path)
    if (isSecretFile(name)) return void vscode.window.showWarningMessage(`AdaptAI: ${name} holds secrets by convention and is never sent.`)
    const bytes = await vscode.workspace.fs.readFile(uri)
    if (bytes.byteLength > MAX_FILE_BYTES || bytes.includes(0)) {
      return void vscode.window.showWarningMessage(`AdaptAI: ${name} is larger than ${MAX_FILE_BYTES / 1000} KB or is not text, so it is not analysed.`)
    }
    return this.run({ raw: Buffer.from(bytes).toString('utf8'), source: 'file', name })
  }

  async fromClipboard(thenCoach = false, quiet = false): Promise<Result | undefined> {
    const text = await vscode.env.clipboard.readText()
    if (!text.trim()) return void vscode.window.showInformationMessage('AdaptAI: the clipboard is empty. Copy the prompt first (Ctrl+A, Ctrl+C in its box), then run this again.')
    return this.run({ raw: text, source: 'clipboard', thenCoach, quiet })
  }

  /** Text typed in the AdaptAI panel: the same consent, secret check and request as a typed task. */
  async fromText(text: string, quiet = false, thenCoach = false): Promise<Result | undefined> {
    if (!text.trim()) return undefined
    return this.run({ raw: text, source: 'text', quiet, thenCoach })
  }

  /** The Prompt Coach on text written in the page: analyses it, asks the Coach in the given mode, shows nothing itself. */
  async coachText(text: string, mode: CoachMode): Promise<Result | undefined> {
    if (!text.trim()) return undefined
    const result = await this.run({ raw: text, source: 'text', thenCoach: true, quiet: true })
    if (!result) return undefined
    if (!result.coachAvailable) {
      void vscode.window.showWarningMessage('AdaptAI: Prompt Coach is not installed on this backend.')
      return result
    }
    await this.coach(result, mode, !result.reused)
    return result
  }

  async fromInput(): Promise<Result | undefined> {
    const text = await vscode.window.showInputBox({ title: 'AdaptAI: describe the task', prompt: 'The task you would give to an AI model', ignoreFocusOut: true })
    if (!text?.trim()) return undefined
    return this.run({ raw: text, source: 'text' })
  }

  /**
   * For prompts written in another tool (the Claude Code box, a browser chat): copy the prompt, run this,
   * and paste back the improved text. Analyses, asks the Prompt Coach with the mode from the settings,
   * and puts the improved text on the clipboard. The confirmation names both requests.
   */
  async coachClipboard(): Promise<Result | undefined> {
    const result = await this.fromClipboard(true)
    if (!result) return undefined
    const configured = vscode.workspace.getConfiguration('adaptai').get<string>('coachMode', 'rewrite')
    const mode: CoachMode = configured === 'tips' || configured === 'edits' ? configured : 'rewrite'
    if (!result.coachAvailable) return void vscode.window.showWarningMessage('AdaptAI: Prompt Coach is not installed on this backend.')
    // A reused analysis did not go through the confirmation of this request, so the Coach asks for its own.
    if (!(await this.coach(result, mode, !result.reused))) this.sayCoachFailed(result)
    if (result.improved) {
      await vscode.env.clipboard.writeText(result.improved)
      void vscode.window.showInformationMessage('AdaptAI: the improved prompt is on your clipboard. Paste it (Ctrl+V) where you wrote the original.')
    } else if (result.coach && !result.error) {
      void vscode.window.showInformationMessage(mode === 'tips' ? 'AdaptAI: the Coach gave tips only; there is no new text to paste.' : 'AdaptAI: nothing to improve, or this mode produced no change. Your clipboard is unchanged.')
    }
    return result
  }

  /**
   * "Autocorrect the prompt": analyses the selection (or the file), asks the Coach for a rewrite, and either
   * shows the diff and asks to apply it (default) or applies it at once (`adaptai.improveApply`).
   * Only on this command, never while typing; Undo restores the original.
   */
  async improveInEditor(chosen?: unknown): Promise<Result | undefined> {
    // A key binding or a script may name the mode (`"args": "rewrite"`); then nothing is asked.
    const mode = chosen === 'rewrite' || chosen === 'edits' || chosen === 'tips' ? chosen : await this.pickCoachMode()
    if (!mode) return undefined
    const result = await this.fromEditor({ thenCoach: true })
    if (!result) return undefined
    if (!result.coachAvailable) return void vscode.window.showWarningMessage('AdaptAI: Prompt Coach is not installed on this backend.')
    // A reused analysis did not go through the confirmation of this request, so the Coach asks for its own.
    if (!(await this.coach(result, mode, !result.reused))) this.sayCoachFailed(result)
    if (mode === 'tips') {
      // Tips never change the text: they are shown with the analysis.
      if (result.coach && !result.error) await this.show(result, false)
      return result
    }
    if (!result.improved) {
      if (result.coach && !result.error) void vscode.window.showInformationMessage('AdaptAI: nothing to improve in this prompt.')
      return result
    }
    const how = vscode.workspace.getConfiguration('adaptai').get<string>('improveApply', 'diff')
    if (how === 'replace') {
      await this.apply(result)
      return result
    }
    const waiting = await this.waitFor(result)
    // The notice can be missed or hidden; the diff's title bar carries the same two buttons.
    const choice = await vscode.window.showInformationMessage('AdaptAI: apply the improved prompt?', 'Apply', 'Not now')
    if (choice === 'Apply') await this.applyImprovement(waiting)
    return result
  }

  private lastCoachMode: CoachMode | undefined

  /** The question at the top: how the Prompt Coach should help. The last mode used, or else the setting, comes first. */
  private async pickCoachMode(): Promise<CoachMode | undefined> {
    const configured = vscode.workspace.getConfiguration('adaptai').get<string>('coachMode', 'rewrite')
    const first: CoachMode = this.lastCoachMode ?? (configured === 'edits' || configured === 'tips' ? configured : 'rewrite')
    const all: { label: string; description: string; mode: CoachMode }[] = [
      { label: 'Rewrite', description: 'A new version of the prompt, shown as a diff', mode: 'rewrite' },
      { label: 'Edits', description: 'Small changes to your own words, shown as a diff', mode: 'edits' },
      { label: 'Tips', description: 'Advice only; your text is not changed', mode: 'tips' },
    ]
    const items = [...all.filter(item => item.mode === first), ...all.filter(item => item.mode !== first)]
    const hint = this.coachHint()
    const chosen = await vscode.window.showQuickPick(items, { title: 'AdaptAI: Prompt Coach', placeHolder: hint ? `${hint}. How should the Prompt Coach help?` : 'How should the Prompt Coach help with the selected text?' })
    if (chosen) this.lastCoachMode = chosen.mode
    return chosen?.mode
  }

  /** HNT-02: what the text the Coach is about to get seems to leave open. The backend's scores of the same text come before the local rules. */
  private coachHint(): string {
    const editor = vscode.window.activeTextEditor
    if (!editor || !hintsOn()) return ''
    const text = (editor.document.getText(editor.selection).trim() || editor.document.getText().trim())
    if (!text || isSecretFile(fileName(editor.document.uri.path))) return ''
    const scored = [...this.results.values()].reverse().find(result => result.task.trim() === text && result.analysis.profile.request_quality)
    if (scored) {
      const rows = qualityView(scored.analysis)?.rows ?? []
      const parts = ['Missing', 'Partial'].map(word => {
        const names = rows.filter(row => row.word === word).map(row => row.name)
        return names.length ? `${word.toLowerCase()} ${names.join(', ')}` : ''
      }).filter(Boolean)
      return parts.length ? `Analysis: ${parts.join('; ')}` : ''
    }
    const missing = missingParts(text)
    return missing.length ? `Missing: ${missing.join(', ')}` : ''
  }

  /** The improvement whose diff is open and waiting for Apply or Dismiss. */
  private improving: Result | undefined

  /**
   * Shows a proposal in its diff and makes it the one Apply writes. It is a snapshot, so later requests on the
   * analysis do not change it, and the earlier Coach diffs close: Apply is never on a text it would not write (FIX-03).
   */
  private async waitFor(result: Result): Promise<Result> {
    const waiting: Result = { ...result }
    this.improving = waiting
    const shown = await this.diff(waiting)
    const earlier = vscode.window.tabGroups.all
      .flatMap(group => group.tabs)
      .filter(tab => {
        const modified = (tab.input as { modified?: vscode.Uri } | undefined)?.modified
        return modified?.scheme === DIFF_SCHEME && modified.path !== shown?.path
      })
    if (earlier.length) await vscode.window.tabGroups.close(earlier)
    await vscode.commands.executeCommand('setContext', 'adaptai.improving', true)
    return waiting
  }

  /** Apply from the diff's title bar (or the notice). Nothing happens if there is no improvement waiting. */
  async applyImprovement(only?: Result): Promise<void> {
    const result = this.improving
    if (!result || (only && only !== result)) {
      void vscode.window.showInformationMessage(only ? 'AdaptAI: that proposal was replaced or already answered, so nothing was applied.' : 'AdaptAI: there is nothing to apply. Run "Improve the prompt" first.')
      return
    }
    await this.settleImprovement()
    if (this.unusable(result)) return
    if (await this.apply(result)) void this.reportCoach(result, true)
  }

  /** Dismiss from the diff's title bar: the text stays as it is and the buttons go away. */
  async dismissImprovement(): Promise<void> {
    const result = this.improving
    await this.settleImprovement()
    if (result && !this.outdated(result)) void this.reportCoach(result, false)
  }

  /** Tells the Learning views whether the Coach's proposal was used (ACC-01 to ACC-03). No text; never blocks Apply or Dismiss. */
  private async reportCoach(result: Result, accepted: boolean): Promise<void> {
    try {
      await this.backend.api(`/api/prompt-coach/${encodeURIComponent(result.analysis.id)}/accepted`, 'PUT', { accepted }, AbortSignal.timeout(SERVER_TIMEOUT_MS))
    } catch (error) {
      // 404 and 405: a backend from before this endpoint (E0b).
      if (error instanceof ApiError && (error.status === 404 || error.status === 405)) return
      void vscode.window.showWarningMessage(`AdaptAI: your answer to the Coach could not be recorded. ${explain(error)}`)
    }
  }

  private async settleImprovement(): Promise<void> {
    this.improving = undefined
    await vscode.commands.executeCommand('setContext', 'adaptai.improving', false)
  }

  /** Repeats the latest request exactly (same text), after a failure or to refresh a result. */
  async retry(): Promise<Result | undefined> {
    if (!this.lastRequest) return void vscode.window.showInformationMessage('AdaptAI: there is nothing to retry yet.')
    // Retry only analyses, so it must not announce the Coach request of the attempt that failed (FIX-01).
    return this.run({ ...this.lastRequest, thenCoach: false, quiet: false })
  }

  /** Language, framework and test runner of the project as one short line, or an empty text when the setting is off or nothing is detected. */
  private async projectLine(): Promise<string> {
    if (!vscode.workspace.getConfiguration('adaptai').get<boolean>('projectContext', true)) return ''
    try {
      return describeProject(detectProject(await readProjectFiles()))
    } catch {
      return ''
    }
  }

  // ---- model choice and confirmation -----------------------------------------------------------

  private async signedIn(): Promise<boolean> {
    const problem = this.backend.urlProblem
    if (problem) {
      void this.notify('error', `AdaptAI: ${problem}`, { settings: true })
      return false
    }
    if (this.backend.auth !== 'none') return true
    const foreign = this.backend.foreignOrigin
    const choice = await vscode.window.showInformationMessage(
      foreign ? `AdaptAI: your saved sign-in belongs to ${foreign}, not to ${this.backend.url}, so it was not used. Sign in again for this backend.` : 'AdaptAI: sign in first.',
      'Sign in',
    )
    if (choice) await vscode.commands.executeCommand('adaptai.signIn')
    return this.backend.auth !== 'none'
  }

  async options(): Promise<LlmOptions | undefined> {
    try {
      return await this.backend.api<LlmOptions>('/api/llm-options')
    } catch (error) {
      void this.notify('error', `AdaptAI: ${explain(error)}`, { settings: !(error instanceof ApiError && error.status === 401) })
      return undefined
    }
  }

  /** The model chosen for the chat (`adaptai.chatModel`, an option id), used only when the backend has no assessor. */
  private chatModel(options: LlmOptions): LlmOption | undefined {
    const wanted = vscode.workspace.getConfiguration('adaptai').get<string>('chatModel', '')
    const usable = options.options.filter(item => canAssess(item.provider))
    const exact = usable.find(item => item.id === wanted) ?? usable.find(item => item.id === options.auto_configuration_id)
    if (exact) return exact
    // An OpenRouter or IAedu chat model cannot assess a task (the assessment needs strict JSON output): use a model of
    // yours that can, never the demonstration model by accident.
    if (options.options.some(item => item.id === wanted && !canAssess(item.provider))) return usable.find(item => item.provider !== 'demo' && item.source === 'personal') ?? usable.find(item => item.provider !== 'demo')
    return usable.length === 1 ? usable[0] : undefined
  }

  /**
   * The one confirmation before text leaves the editor. It names what is sent (selection, file, clipboard),
   * how many characters, through which backend, and to which model. A whole file always asks; an external
   * model asks unless the user chose "do not ask again" for selections.
   */
  async confirmSend(what: { source: Request['source']; name?: string; characters: number; noSelection?: boolean; thenCoach?: boolean; toCoach?: boolean }, option: LlmOption | undefined): Promise<boolean> {
    const external = Boolean(option?.external)
    const whole = what.source === 'file'
    const config = vscode.workspace.getConfiguration('adaptai')
    if (!external && !whole) return true
    if (external && !whole && !config.get<boolean>('confirmExternal', true)) return true
    const subject =
      what.source === 'file'
        ? `${what.noSelection ? 'Nothing is selected, so ' : ''}the whole content of ${what.name ?? 'the file'} (${what.characters} characters)`
        : what.source === 'selection'
          ? `the selected text (${what.characters} characters)`
          : what.source === 'clipboard'
            ? `the clipboard text (${what.characters} characters)`
            : `the text you typed (${what.characters} characters)`
    const host = new URL(this.backend.url).host
    const outside = external ? ', outside your machine' : ''
    const where = what.toCoach
      ? `sent to the Prompt Coach through the AdaptAI backend at ${host}, which uses ${destination(option)}${outside}`
      : external ? `sent through the AdaptAI backend at ${host} to ${destination(option)}${outside}` : `analysed through the AdaptAI backend at ${host} with ${destination(option)}`
    const twice = what.thenCoach ? ' The same text is sent twice: to analyse it, then to ask the Prompt Coach for an improved version.' : ''
    const send = external || what.toCoach ? 'Send' : 'Analyse'
    const always = 'Send and do not ask again'
    const buttons = external && !whole ? [send, always] : [send]
    const choice = await vscode.window.showWarningMessage(`AdaptAI will have ${subject} ${where}.${twice} Files that hold secrets are never sent.`, { modal: true }, ...buttons)
    if (choice === always) await config.update('confirmExternal', false, vscode.ConfigurationTarget.Global)
    if (!choice) void vscode.window.showInformationMessage('AdaptAI: cancelled. Nothing was sent.')
    return Boolean(choice)
  }

  /** A progress notification the user can cancel; a timeout ends it too. Errors keep their names (AbortError, TimeoutError). */
  async cancellable<T>(title: string, task: (signal: AbortSignal) => Promise<T>, ms = this.timeoutMs): Promise<T> {
    return await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title, cancellable: true }, (_progress, cancel) => {
      const controller = new AbortController()
      cancel.onCancellationRequested(() => controller.abort())
      return task(AbortSignal.any([controller.signal, AbortSignal.timeout(ms)]))
    })
  }

  private async notify(kind: 'error' | 'warning', message: string, actions: { retry?: boolean; settings?: boolean } = {}): Promise<void> {
    const buttons = [actions.retry ? 'Retry' : '', actions.settings ? 'Open settings' : ''].filter(Boolean)
    const show = kind === 'error' ? vscode.window.showErrorMessage : vscode.window.showWarningMessage
    const choice = await show(message, ...buttons)
    if (choice === 'Retry') void this.retry()
    else if (choice === 'Open settings') void vscode.commands.executeCommand('adaptai.openSettings')
  }

  // ---- analysis ----------------------------------------------------------------------------

  private async run(request: Request): Promise<Result | undefined> {
    this.lastError = undefined
    if (!(await this.signedIn())) return undefined
    const target = this.backend.target
    // The session is settled before anything is awaited, and Retry keeps it (FIX-01).
    const session = request.session ?? { sessionId: this.continueFrom?.sessionId, previousId: this.continueFrom?.previousId }
    this.lastRequest = { ...request, session }
    const task = taskFrom(request.source === 'file' ? '' : request.raw, request.raw)
    if (!task.text) return void vscode.window.showInformationMessage('AdaptAI: there is no text to analyse.')
    // The Coach works on an analysis. If this very text was analysed earlier, that analysis is used again: one request less (IMP-02).
    if (request.thenCoach) {
      const prior = [...this.results.values()].reverse().find(item => item.task === task.text && !item.truncated && !item.gone)
      if (prior) {
        prior.target = request.target && !task.truncated ? request.target : undefined
        prior.improved = undefined
        prior.coach = undefined
        prior.error = undefined
        prior.reused = true
        prior.sent = { source: request.source, name: request.name }
        return prior
      }
    }
    const secrets = secretsIn(task.text)
    if (secrets.length) {
      const go = await vscode.window.showWarningMessage(
        `The text looks like it contains ${secrets.join(', ')}. Nothing has been sent yet. If you continue, it goes to the model that analyses it. Send anyway?`,
        { modal: true },
        'Send anyway',
      )
      if (!go) return void vscode.window.showInformationMessage('AdaptAI: cancelled. Nothing was sent.')
    }
    const options = await this.options()
    if (!options) return undefined
    const project = await this.projectLine()
    let plan = analysisPlan(task.text, options, { chat: this.chatModel(options), sessionId: session.sessionId, previousId: session.previousId, context: project })
    if ('error' in plan) return void vscode.window.showWarningMessage(`AdaptAI: ${plan.error}`)
    if (!(await this.confirmSend({ source: request.source, name: request.name, characters: task.text.length, noSelection: request.noSelection, thenCoach: request.thenCoach }, plan.via))) return undefined
    if (this.dropped(target)) return undefined
    const started = Date.now()
    try {
      const send = (to: { body: Record<string, unknown>; via: LlmOption | undefined }) => this.cancellable(`AdaptAI: analysing with ${destination(to.via)}`, signal => this.backend.api<Analysis>('/api/analyze', 'POST', to.body, signal, to.via?.provider))
      let analysis: Analysis | undefined
      try {
        analysis = await send(plan)
      } catch (error) {
        const other = await this.anotherModel(error, plan, options)
        if (!other) throw error
        if (this.dropped(target)) return undefined
        plan = other
        analysis = await send(plan)
      }
      // Only a model chosen by hand must be the one that answered; the assessor may hand over (the result says so).
      const mismatch = plan.manual ? servedBy(analysis, plan.via) : undefined
      if (mismatch) throw new ApiError(0, `${mismatch} The result was discarded.`)
      const features = await this.backend.api<{ prompt_coach?: boolean }>('/api/features').catch(() => ({ prompt_coach: false }))
      if (this.dropped(target)) return undefined
      if (plan.via) this.connections.set(plan.via.id, { state: 'tested', at: Date.now(), ms: Date.now() - started })
      const result: Result = {
        task: task.text,
        analysis,
        via: plan.via,
        target: request.target && !task.truncated ? request.target : undefined,
        truncated: task.truncated,
        at: new Date().toLocaleTimeString(),
        source: request.source === 'file' ? `file ${request.name ?? ''}`.trim() : request.source === 'selection' ? 'selection' : request.source === 'clipboard' ? 'clipboard' : 'typed text',
        coachAvailable: Boolean(features.prompt_coach),
        project,
        sent: { source: request.source, name: request.name },
      }
      if (this.continueFrom && session.sessionId === this.continueFrom.sessionId) this.continueFrom = { ...this.continueFrom, previousId: analysis.id }
      if (request.quiet) {
        this.results.set(analysis.id, result)
        this.lensChanged.fire()
      } else await this.show(result, !request.thenCoach)
      this.refreshed.fire()
      return result
    } catch (error) {
      return this.dropped(target) ? undefined : this.failed(task.text, error, plan.via, request.quiet)
    }
  }

  /**
   * The analysis of a text typed in the chat (`/analyse`): the same call and confirmation, inside the chat's
   * own session, and nothing is opened: the chat shows the result. Returns undefined when cancelled or failed.
   */
  async analyseText(text: string, extra: { sessionId?: string; previousId?: string; signal?: AbortSignal; quiet?: boolean; thenCoach?: boolean } = {}): Promise<Result | undefined> {
    this.lastError = undefined
    if (!(await this.signedIn())) return undefined
    const target = this.backend.target
    this.lastRequest = { raw: text, source: 'text', session: { sessionId: extra.sessionId, previousId: extra.previousId } }
    const task = taskFrom(text, text)
    const secrets = secretsIn(task.text)
    if (secrets.length) {
      const go = await vscode.window.showWarningMessage(`The text looks like it contains ${secrets.join(', ')}. Nothing has been sent yet. If you continue, it goes to the model that analyses it. Send anyway?`, { modal: true }, 'Send anyway')
      if (!go) return void vscode.window.showInformationMessage('AdaptAI: cancelled. Nothing was sent.')
    }
    const options = await this.options()
    if (!options) return undefined
    const project = await this.projectLine()
    let plan = analysisPlan(task.text, options, { chat: this.chatModel(options), sessionId: extra.sessionId, previousId: extra.previousId, context: project })
    if ('error' in plan) return void vscode.window.showWarningMessage(`AdaptAI: ${plan.error}`)
    if (!(await this.confirmSend({ source: 'text', characters: task.text.length, thenCoach: extra.thenCoach }, plan.via))) return undefined
    if (this.dropped(target)) return undefined
    try {
      const signal = extra.signal ? AbortSignal.any([extra.signal, AbortSignal.timeout(this.timeoutMs)]) : AbortSignal.timeout(this.timeoutMs)
      let analysis: Analysis
      try {
        analysis = await this.backend.api<Analysis>('/api/analyze', 'POST', plan.body, signal, plan.via?.provider)
      } catch (error) {
        const other = await this.anotherModel(error, plan, options)
        if (!other) throw error
        if (this.dropped(target)) return undefined
        plan = other
        // A new time limit: the first one kept running while the user chose.
        const again = AbortSignal.timeout(this.timeoutMs)
        analysis = await this.backend.api<Analysis>('/api/analyze', 'POST', plan.body, extra.signal ? AbortSignal.any([extra.signal, again]) : again, plan.via?.provider)
      }
      const mismatch = plan.manual ? servedBy(analysis, plan.via) : undefined
      if (mismatch) throw new ApiError(0, `${mismatch} The result was discarded.`)
      const features = await this.backend.api<{ prompt_coach?: boolean }>('/api/features').catch(() => ({ prompt_coach: false }))
      if (this.dropped(target)) return undefined
      const result: Result = { task: task.text, analysis, via: plan.via, truncated: task.truncated, at: new Date().toLocaleTimeString(), source: 'the chat', coachAvailable: Boolean(features.prompt_coach), project, sent: { source: 'text' } }
      this.results.set(analysis.id, result)
      this.refreshed.fire()
      return result
    } catch (error) {
      return this.dropped(target) ? undefined : this.failed(task.text, error, plan.via, extra.quiet)
    }
  }

  /**
   * Retry must not send what was asked under another account or backend, or in a session that was deleted
   * (FIX-09). With a session, only a request made in it is forgotten.
   */
  forgetRequest(sessionId?: string): void {
    if (!sessionId || this.lastRequest?.session?.sessionId === sessionId) this.lastRequest = undefined
  }

  /**
   * What this window holds of a session deleted on the backend goes with it (FIX-09): Retry, its analyses, their
   * Coach proposals and the continuation. Without a session, every session was deleted.
   */
  forgetSession(sessionId?: string): void {
    if (sessionId) this.deletedSessions.add(sessionId)
    else this.erasures++
    this.forgetRequest(sessionId)
    for (const [id, result] of this.results) if (!sessionId || result.analysis.session_id === sessionId) this.results.delete(id)
    if (!sessionId || this.continueFrom?.sessionId === sessionId) this.continueFrom = undefined
    this.lensChanged.fire()
  }

  /** True when the analysis of a Coach proposal was deleted, or the sign-in or the backend is another (FIX-09, FIX-14). */
  private outdated({ analysis, under }: Result): boolean {
    if (this.deletedSessions.has(analysis.session_id)) return true
    return under !== undefined && (under.target !== this.backend.target || under.erasures !== this.erasures)
  }

  /** `outdated`, and said, for a proposal about to be used. */
  private unusable(result: Result): boolean {
    if (!this.outdated(result)) return false
    void vscode.window.showInformationMessage('AdaptAI: the analysis of that Coach proposal was deleted, or the sign-in or the backend changed, so it was not used.')
    return true
  }

  /** True, and said, when the sign-in or the backend is no longer the one the request was made under (FIX-14). */
  dropped(target: string): boolean {
    if (target === this.backend.target) return false
    void vscode.window.showInformationMessage('AdaptAI: the sign-in or the backend changed, so that request was dropped.')
    return true
  }

  /** When the assessor hits a limit or fails, the user may pick one of their own models for the same request. */
  private async anotherModel(error: unknown, plan: { body: Record<string, unknown>; manual: boolean }, options: LlmOptions) {
    if (plan.manual || !(error instanceof ApiError)) return undefined
    const choices = otherAssessors(options, error.detail)
    if (!choices.length) return undefined
    const picked = await vscode.window.showQuickPick(
      choices.map(option => ({ label: option.model ?? option.provider, description: option.label, detail: `Your key: the text of this request goes to ${option.provider}.`, option })),
      { title: `The project's model could not analyse: ${error.friendly}`, placeHolder: 'Choose one of your models for this analysis, or press Escape to stop', ignoreFocusOut: true },
    )
    return picked ? planWith(plan.body, picked.option) : undefined
  }

  /** A failed attempt is never presented as an answer: it is an error with the reason and a way to retry. */
  private failed(task: string, error: unknown, via: LlmOption | undefined, quiet = false): undefined {
    const message = explain(error, via?.provider)
    if (isCancel(message)) return undefined
    this.lastError = message
    if (quiet) {
      if (via) this.connections.set(via.id, { state: 'failed', at: Date.now(), detail: message })
      return undefined
    }
    if (via) this.connections.set(via.id, { state: 'failed', at: Date.now(), detail: message })
    void this.notify('error', `AdaptAI: the request for “${task.slice(0, 60)}${task.length > 60 ? '…' : ''}” failed. ${message}`, { retry: true, settings: error instanceof ApiError && error.status === 0 })
    return undefined
  }

  /** Opens the analysis as a Markdown document beside the editor, then offers the actions of the app. */
  async show(result: Result, offer = true): Promise<void> {
    const id = result.analysis.id
    this.results.set(id, result)
    const uri = vscode.Uri.from({ scheme: ANALYSIS_SCHEME, path: `/${id}.md` })
    this.lensChanged.fire()
    const view = vscode.workspace.getConfiguration('adaptai').get<string>('resultView', 'preview')
    if (view === 'preview') await vscode.commands.executeCommand('markdown.showPreviewToSide', uri)
    else {
      const document = await vscode.workspace.openTextDocument(uri)
      await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.Beside, preview: false, preserveFocus: true })
    }
    if (!offer) return
    const buttons = ['Copy summary', 'Did this solve your task?', ...(result.coachAvailable ? ['Improve with the Coach'] : [])]
    const choice = await vscode.window.showInformationMessage(`AdaptAI: ${summaryLine(result.analysis)} · assessed by ${assessedBy(result.analysis)} · through ${new URL(this.backend.url).host}${result.project ? ` · ${result.project}` : ''}`, ...buttons)
    if (choice === 'Copy summary') await vscode.commands.executeCommand('adaptai.copySummary', id)
    else if (choice === 'Did this solve your task?') await vscode.commands.executeCommand('adaptai.taskOutcome', id)
    else if (choice === 'Improve with the Coach') await vscode.commands.executeCommand('adaptai.coachResult', id)
  }

  /** A development self-test: the same API calls as a command, without the pickers and dialogs. */
  async runForTest(text: string): Promise<Result | undefined> {
    const options = await this.backend.api<LlmOptions>('/api/llm-options')
    const plan = analysisPlan(text, options, { chat: this.chatModel(options) })
    if ('error' in plan) throw new Error(plan.error)
    const analysis = await this.backend.api<Analysis>('/api/analyze', 'POST', { ...plan.body, allow_external: false, provider: 'demo' })
    const result: Result = { task: text, analysis, via: plan.via, truncated: false, at: new Date().toLocaleTimeString(), source: 'typed text', coachAvailable: true }
    this.results.set(analysis.id, result)
    return result
  }

  // ---- the actions of the app --------------------------------------------------------------

  private find(id: string | undefined): Result | undefined {
    const result = id ? this.results.get(id) : [...this.results.values()].at(-1)
    if (!result) void vscode.window.showInformationMessage('AdaptAI: there is no analysis to act on yet. Analyse a prompt first.')
    return result
  }

  async copySummary(id?: string): Promise<void> {
    const result = this.find(id)
    if (!result) return
    await vscode.env.clipboard.writeText(textSummary(result.analysis))
    void vscode.window.showInformationMessage('AdaptAI: summary copied.')
  }

  /** "Did this solve your task?" (ADR-014 D9, D10): asked once per task, three answers, a reason only when it was not solved. Since the revision of 24 Nov 2026 the answer can be changed later in My progress on the web. */
  async taskOutcome(id?: string): Promise<void> {
    const result = this.find(id)
    if (!result) return
    const picked = await vscode.window.showQuickPick(
      [
        { label: '$(check) Yes', outcome: 'resolved' as OutcomeValue },
        { label: '$(sync) Yes, after refining', outcome: 'resolved_with_refinement' as OutcomeValue },
        { label: '$(x) No', outcome: 'not_resolved' as OutcomeValue },
        { label: '$(circle-slash) Skip', outcome: 'skipped' as OutcomeValue },
      ],
      { title: 'AdaptAI: did this solve your task?', ignoreFocusOut: true },
    )
    if (!picked) return
    let reason: OutcomeReason | undefined
    if (picked.outcome === 'not_resolved') {
      const why = await vscode.window.showQuickPick(
        [
          { label: 'The model fell short', reason: 'quality' as OutcomeReason },
          { label: 'It ignored my instructions', reason: 'instructions' as OutcomeReason },
          { label: 'I described the task poorly', reason: 'description' as OutcomeReason },
          { label: 'Something else', reason: 'other' as OutcomeReason },
        ],
        { title: 'Why not? (optional: press Escape to skip)', ignoreFocusOut: true },
      )
      reason = why?.reason
    }
    try {
      await this.backend.api(`/api/analyses/${encodeURIComponent(result.analysis.id)}/outcome`, 'PUT', { outcome: picked.outcome, reason })
      void vscode.window.showInformationMessage('AdaptAI: saved. It feeds My progress and the calibration of the catalogue (no text is stored with it).')
    } catch (error) {
      void vscode.window.showErrorMessage(`AdaptAI: ${explain(error)}`)
    }
  }

  /** "Use this model": records the choice for the analysis and makes it the chat model. */
  async useModel(id?: string): Promise<void> {
    const result = this.find(id)
    if (!result) return
    const model = result.analysis.recommendation
    if (!model.configuration_id) return void vscode.window.showWarningMessage('AdaptAI: this analysis was stored before ADR-014, so it names no model you can use.')
    try {
      await this.backend.api('/api/decisions', 'POST', { analysis_id: result.analysis.id, candidate_id: model.id })
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 409)) return void vscode.window.showErrorMessage(`AdaptAI: ${explain(error)}`)
    }
    await vscode.workspace.getConfiguration('adaptai').update('chatModel', model.configuration_id, vscode.ConfigurationTarget.Global)
    void vscode.window.showInformationMessage(`AdaptAI: the chat will use ${model.label ?? model.name}.`)
  }

  // ---- Prompt Coach -------------------------------------------------------------------------

  async coachResult(id?: string): Promise<void> {
    const result = this.find(id)
    if (!result) return
    const picked = await vscode.window.showQuickPick(
      [
        { label: 'Tips', description: 'Where the prompt is unclear, without changing the text', mode: 'tips' as CoachMode },
        { label: 'Edits', description: 'Small corrections quoted from your text', mode: 'edits' as CoachMode },
        { label: 'Rewrite', description: 'A full improved version', mode: 'rewrite' as CoachMode },
      ],
      { title: 'AdaptAI: what should the Prompt Coach give you?', ignoreFocusOut: true },
    )
    if (!picked) return
    if (!(await this.coach(result, picked.mode))) return this.sayCoachFailed(result)
    // The notice acts on the proposal it announces, whatever is asked on this analysis meanwhile (FIX-04).
    const offered: Result = { ...result }
    if (offered.improved) {
      const choice = await vscode.window.showInformationMessage('AdaptAI: improved text ready.', 'Show diff', offered.target ? 'Apply' : 'Open as new file', 'Copy')
      if (!choice || this.unusable(offered)) return
      // While a proposal waits, the diff that opens takes its place; otherwise it is only shown.
      if (choice === 'Show diff') await (this.improving ? this.waitFor(offered) : this.diff(offered))
      else if ((choice === 'Apply' || choice === 'Open as new file') && (await this.apply(offered))) {
        // A diff of this analysis may still be waiting: it is answered now.
        if (this.improving?.analysis.id === offered.analysis.id) await this.settleImprovement()
        void this.reportCoach(offered, true)
      }
      else if (choice === 'Copy') await vscode.env.clipboard.writeText(offered.improved)
    }
  }

  /** A warning for a Coach request of a command that failed: the analysis may not be open to say it (FIX-02). */
  private sayCoachFailed(result: Result): void {
    if (result.error && !result.cancelled) void vscode.window.showWarningMessage(`AdaptAI: the Prompt Coach failed. ${result.error}`)
  }

  /** True when the Coach answered; false when the request failed or was cancelled. */
  async coach(result: Result, mode: CoachMode, consented = false): Promise<boolean> {
    // The analysis asked about becomes the latest one: it is what the panel shows (FIX-10).
    if (this.results.delete(result.analysis.id)) this.results.set(result.analysis.id, result)
    const changed = (answered = false) => {
      this.lensChanged.fire()
      this.refreshed.fire()
      // Refresh an open preview or source view of this analysis.
      this.virtualRefresh.fire(vscode.Uri.from({ scheme: ANALYSIS_SCHEME, path: `/${result.analysis.id}.md` }))
      return answered
    }
    // Only the proposal of this request is offered: one that fails, is cancelled or is dropped leaves none (FIX-04).
    const none = () => {
      result.coach = undefined
      result.coachMode = undefined
      result.improved = undefined
    }
    const target = this.backend.target
    const erasures = this.erasures
    result.cancelled = false
    result.error = undefined
    try {
      const settings = await this.backend.api<{ enabled: boolean }>('/api/prompt-coach/settings')
      if (!settings.enabled) {
        const turnOn = await vscode.window.showInformationMessage('Prompt Coach is off for your account. Turn it on?', { modal: true }, 'Turn on')
        if (!turnOn) return changed()
        if (this.dropped(target)) return none(), changed()
        await this.backend.api('/api/prompt-coach/settings', 'PUT', { enabled: true })
      }
      const { provider } = result.analysis
      const external = !isLocalProvider(provider)
      // The Coach uses the model that made the analysis. The planned one names it only when it is that very model: the assessor may have handed the task over (RES-04).
      const asked = result.via && !servedBy(result.analysis, result.via)
        ? result.via
        : { id: result.analysis.configuration_id ?? '', provider, label: PROVIDERS.find(item => item.provider === provider)?.label ?? provider, model: result.analysis.assessment_model, source: '' }
      const model: LlmOption = { ...asked, external }
      const what = result.sent ?? { source: 'selection' as const }
      if (!consented && !(await this.confirmSend({ ...what, characters: result.task.length, toCoach: true }, model))) return changed()
      if (this.dropped(target)) return none(), changed()
      const body = { analysis_id: result.analysis.id, task: result.task, mode, allow_external: external }
      let coach = await this.cancellable('AdaptAI: asking the Prompt Coach', signal =>
        this.backend.api<Coach>('/api/prompt-coach', 'POST', body, signal, result.analysis.provider),
      )
      if (coach.fallback && coach.fallback_reason) coach = await this.coachElsewhere(coach, body, model, target)
      if (this.dropped(target)) return none(), changed()
      result.under = { target, erasures }
      // Deleted while the Coach was answering: nothing of the answer is kept (FIX-09).
      if (this.unusable(result)) return none(), changed()
      result.coach = coach
      result.coachMode = mode
      result.improved = improvedText(result.task, coach, mode)
    } catch (error) {
      none()
      if (this.dropped(target)) return changed()
      if (error instanceof ApiError && error.detail === 'analysis_not_found') result.gone = true
      const message = explain(error, result.analysis.provider)
      result.cancelled = isCancel(message)
      result.error = result.cancelled ? 'The Prompt Coach request was cancelled.' : message
      return changed()
    }
    return changed(true)
  }

  /**
   * The model of the analysis could not answer the Coach (limit, outage): the user may pick one of
   * their own for this request only. Escape, or a second failure, keeps the general suggestions.
   */
  private async coachElsewhere(general: Coach, body: Record<string, unknown>, failed: LlmOption, target: string): Promise<Coach> {
    const reason = general.fallback_reason ?? ''
    const options = await this.options()
    if (!options || this.dropped(target)) return general
    const choices = otherModels(options, reason, failed)
    if (!choices.length) return general
    const picked = await vscode.window.showQuickPick(
      choices.map(option => ({ label: option.model ?? option.provider, description: option.label, detail: `Your key: the text of this request goes to ${option.provider}.`, option })),
      { title: `The Prompt Coach could not use ${failed.model ?? failed.label}: ${describeFailure(502, reason, failed.provider)}`, placeHolder: 'Choose one of your models, or press Escape to keep the general suggestions', ignoreFocusOut: true },
    )
    if (!picked || this.dropped(target)) return general
    const { option } = picked
    try {
      return await this.cancellable('AdaptAI: asking the Prompt Coach', signal =>
        this.backend.api<Coach>('/api/prompt-coach', 'POST', { ...body, allow_external: option.external, configuration_id: option.id, model: option.provider === 'openrouter' ? option.model : undefined }, signal, option.provider),
      )
    } catch (error) {
      void vscode.window.showWarningMessage(`AdaptAI: ${explain(error, option.provider)}`)
      return general
    }
  }

  /** Opens original and improved side by side, and returns the address of the improved side. */
  async diff(result: Result): Promise<vscode.Uri | undefined> {
    if (!result.improved) return undefined
    const id = ++this.counter
    const name = result.target ? fileName(result.target.uri.path) : 'prompt.txt'
    const left = vscode.Uri.from({ scheme: DIFF_SCHEME, path: `/${id}/original/${name}` })
    const right = vscode.Uri.from({ scheme: DIFF_SCHEME, path: `/${id}/improved/${name}` })
    this.virtual.set(left.path, result.task)
    this.virtual.set(right.path, result.improved)
    await vscode.commands.executeCommand('vscode.diff', left, right, 'AdaptAI: original ↔ improved')
    return right
  }

  /** True when the text was replaced where it was; false when the proposal was not used there. */
  async apply(result: Result): Promise<boolean> {
    if (!result.improved) return false
    const target = result.target
    if (target) {
      const document = await vscode.workspace.openTextDocument(target.uri)
      if (document.getText(target.range) === target.original) {
        const lead = target.original.match(/^\s*/)?.[0] ?? ''
        const trail = target.original.match(/\s*$/)?.[0] ?? ''
        const edit = new vscode.WorkspaceEdit()
        edit.replace(target.uri, target.range, lead + result.improved + trail)
        if (await vscode.workspace.applyEdit(edit)) {
          void vscode.window.showInformationMessage('AdaptAI: the improved text is in the editor. Undo (Ctrl+Z) brings the original back.')
          return true
        }
      } else {
        void vscode.window.showWarningMessage('AdaptAI: the text changed since the analysis, so it was not replaced. Opened as a new file instead.')
      }
    }
    const created = await vscode.workspace.openTextDocument({ content: result.improved, language: 'plaintext' })
    await vscode.window.showTextDocument(created, { viewColumn: vscode.ViewColumn.Beside })
    return false
  }

  // ---- connection test -------------------------------------------------------------------------

  /**
   * "Configured" only means the backend lists the model. This sends a short synthetic sentence through the
   * real path and records whether it worked, and why not if it did not. The analysis is tested with the
   * project's assessor; the chat models with their own test route or a short synthetic analysis.
   */
  async testConnection(): Promise<void> {
    if (!(await this.signedIn())) return
    const options = await this.options()
    if (!options) return
    const usable = options.options.filter(item => canAssess(item.provider) && item.provider !== 'demo')
    if (usable.length === 0) return void vscode.window.showWarningMessage('AdaptAI: this backend lists no Groq, LM Studio or personal model to test.')
    const items = usable.map(item => ({
      label: options.assessment?.id === item.id ? `$(beaker) Assessor · ${item.label}` : item.label,
      description: item.model ?? undefined,
      detail: connectionLabel(this.connections.get(item.id)),
      option: item,
    }))
    const picked = await vscode.window.showQuickPick(items, { title: 'AdaptAI: test the connection of which model?', placeHolder: 'Sends one short synthetic sentence; none of your text', ignoreFocusOut: true })
    if (!picked) return
    const option = picked.option
    const host = new URL(this.backend.url).host
    if (option.external) {
      const ok = await vscode.window.showWarningMessage(`The test sends one synthetic sentence ("${SYNTHETIC.slice(0, 40)}…") through the backend at ${host} to ${destination(option)}, outside your machine. None of your text is sent. Continue?`, { modal: true }, 'Test')
      if (!ok) return
    }
    const started = Date.now()
    try {
      let model = option.model
      if (option.provider === 'lmstudio' && option.source === 'server') await this.checkLmStudio(option)
      if (option.source !== 'server') {
        await this.cancellable(`AdaptAI: testing ${destination(option)}`, signal => this.backend.api('/api/llm-configs/' + encodeURIComponent(option.id) + '/test', 'POST', undefined, signal, option.provider))
      } else {
        const plan = analysisPlan(SYNTHETIC, { ...options, assessment: null }, { chat: option })
        if ('error' in plan) throw new ApiError(0, plan.error)
        const analysis = await this.cancellable(`AdaptAI: testing ${destination(option)}`, signal => this.backend.api<Analysis>('/api/analyze', 'POST', plan.body, signal, option.provider))
        model = analysis.assessment_model
        const mismatch = plan.manual ? servedBy(analysis, option) : undefined
        // The probe is not kept in the user's history.
        if (analysis.session_id) await this.backend.api('/api/sessions/' + encodeURIComponent(analysis.session_id), 'DELETE', undefined, AbortSignal.timeout(SERVER_TIMEOUT_MS)).catch(() => undefined)
        if (mismatch) throw new ApiError(0, mismatch)
      }
      const ms = Date.now() - started
      this.connections.set(option.id, { state: 'tested', at: Date.now(), ms })
      void vscode.window.showInformationMessage(`AdaptAI: connection tested OK with ${destination({ ...option, model })} (${(ms / 1000).toFixed(1)} s). This only proves one short request worked.`)
    } catch (error) {
      const message = explain(error, option.provider)
      if (isCancel(message)) return
      this.connections.set(option.id, { state: 'failed', at: Date.now(), detail: message })
      void vscode.window.showErrorMessage(`AdaptAI: the connection test for ${destination(option)} failed. ${message}`)
    }
  }

  /**
   * LM Studio answers with whichever model is loaded, even when asked for one that is not, so a passing
   * analysis does not prove the configured model is the one answering. This asks LM Studio itself
   * (`adaptai.lmStudioUrl`, which must match the address the backend uses) what it has loaded.
   */
  private async checkLmStudio(option: LlmOption): Promise<void> {
    const setting = vscode.workspace.getConfiguration('adaptai').get<string>('lmStudioUrl', 'http://127.0.0.1:1234')
    const target = lmStudioModelsUrl(setting)
    if (!target.ok) throw new ApiError(0, target.reason)
    let response: Response
    try {
      response = await fetch(target.url, { signal: AbortSignal.timeout(5000), redirect: 'manual' })
    } catch (error) {
      const timedOut = error instanceof Error && error.name === 'TimeoutError'
      throw new ApiError(0, timedOut ? `LM Studio did not answer within 5 s at ${target.base}. It may be busy or loading a model.` : `LM Studio is not reachable at ${target.base} (nothing is listening there). Start its local server (Developer tab), or set adaptai.lmStudioUrl to the address it uses.`)
    }
    if (!response.ok) throw new ApiError(0, `${target.base} answered HTTP ${response.status} to the model list. Is this the LM Studio server address (adaptai.lmStudioUrl)?`)
    let body: unknown
    try {
      body = await response.json()
    } catch {
      throw new ApiError(0, `${target.base} answered, but not with JSON. Is this the LM Studio server address (adaptai.lmStudioUrl)?`)
    }
    const checked = checkLmStudioModels(body, option.model, target.base)
    if (!checked.ok) throw new ApiError(0, checked.reason)
  }
}
