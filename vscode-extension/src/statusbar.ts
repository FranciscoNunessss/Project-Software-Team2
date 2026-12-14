import { SERVER_TIMEOUT_MS } from './core'
import * as vscode from 'vscode'
import { Backend, type Status } from './backend'
import { levelName, type Level } from './learning'

const signedIn = (status: Status) => status.online && status.auth !== 'none' && !status.rejected && !status.foreign

type Figures = { email: string | null; level?: Level; tasks?: number; pending?: number }

/** The AdaptAI item at the bottom of the window: the level and the tasks waiting for feedback; one click opens My progress; its colour shows the backend state. */
export class StatusBar implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem
  private timer: NodeJS.Timeout | undefined
  last: Status | undefined
  private revision = 0
  /** The last figures read, and the account they belong to. */
  private figures: Figures | undefined
  /** Settles when the figures of the last refresh have been read. */
  learned: Promise<void> = Promise.resolve()

  constructor(private readonly backend: Backend, private readonly onStatus: (status: Status) => void) {
    this.item = vscode.window.createStatusBarItem('adaptai.status', vscode.StatusBarAlignment.Right, 100)
    this.item.name = 'AdaptAI'
    this.item.command = 'adaptai.openProgress'
    this.render(undefined)
    this.item.show()
    this.timer = setInterval(() => void this.refresh(), 60_000)
  }

  async refresh(): Promise<Status> {
    const revision = ++this.revision
    const status = await this.backend.status()
    if (revision === this.revision) {
      this.render(status)
      this.onStatus(status)
      // Not awaited: whoever asks for the connection state does not wait for the figures.
      this.learned = this.readFigures(status, revision)
    }
    return status
  }

  get text(): string {
    return this.item.text
  }

  /** SBR-01 and SBR-03: asked only when signed in; a request that fails (an older backend answers 404) shows nothing. */
  private async readFigures(status: Status, revision: number): Promise<void> {
    if (!signedIn(status)) {
      this.figures = undefined
      return
    }
    const get = async <T>(path: string): Promise<T | undefined> => {
      try {
        return await this.backend.api<T>(path, 'GET', undefined, AbortSignal.timeout(SERVER_TIMEOUT_MS))
      } catch {
        return undefined
      }
    }
    const [indicators, feedback] = await Promise.all([get<{ overall_level?: Level; tasks?: number }>('/api/progress/indicators'), get<{ pending_count?: number }>('/api/progress/feedback')])
    if (revision !== this.revision) return
    this.figures = { email: status.email, level: indicators?.overall_level, tasks: indicators?.tasks, pending: feedback?.pending_count }
    this.render(status)
  }

  private render(status: Status | undefined): void {
    this.last = status
    if (!status) {
      this.item.text = '$(sparkle) AdaptAI'
      this.item.backgroundColor = undefined
      this.item.tooltip = 'AdaptAI: open My progress'
      return
    }
    this.item.text = status.online ? '$(sparkle) AdaptAI' : '$(warning) AdaptAI'
    this.item.backgroundColor = status.online ? undefined : new vscode.ThemeColor('statusBarItem.warningBackground')
    const who = status.rejected
      ? 'The stored token was rejected (revoked or expired). Run "AdaptAI: Sign in".'
      : status.foreign
        ? `Your saved sign-in belongs to ${status.foreign}, so it is not used here. Run "AdaptAI: Sign in".`
        : status.email
          ? `Signed in as ${status.email} (${status.auth === 'token' ? 'token' : 'session'})`
          : 'Not signed in'
    const offline = status.problem
      ? `The backend address cannot be used: ${status.problem}\n\nChange \`adaptai.backendUrl\`.`
      : `The backend at ${status.url} is not reachable.\n\nStart it, or change \`adaptai.backendUrl\`. Click to open AdaptAI anyway.`
    if (status.problem) this.item.text = '$(error) AdaptAI'
    const figures = signedIn(status) && this.figures?.email === status.email ? this.figures : undefined
    const level = levelName(figures?.level)
    const pending = figures?.pending ?? 0
    const details: string[] = []
    if (level) {
      this.item.text += ` · ${level}`
      details.push(`Level: ${level}${figures?.tasks ? ` (from ${figures.tasks} tasks)` : ''}`)
    }
    if (pending > 0) {
      this.item.text += ` · $(checklist) ${pending}`
      details.push(`${pending} ${pending === 1 ? 'task' : 'tasks'} without feedback`)
    }
    const online = [`**AdaptAI**`, `Backend connected (${status.url})`, who, ...details, 'Click to open My progress.']
    this.item.tooltip = new vscode.MarkdownString(status.online ? online.join('\n\n') : `**AdaptAI**\n\n${offline}`)
  }

  dispose(): void {
    this.revision++
    if (this.timer) clearInterval(this.timer)
    this.item.dispose()
  }
}
