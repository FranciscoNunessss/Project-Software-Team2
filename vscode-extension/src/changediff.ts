import * as vscode from 'vscode'
import type { ReviewHost } from './codeassist'
import { fileName } from './core'

/** The right side of the diff: the file with the proposal in place of the selected lines. */
export const CHANGE_SCHEME = 'adaptai-change'

type Pending = { key: string; uri: vscode.Uri; first: number; last: number; original: string; proposed: string; right: vscode.Uri; above: string[]; copies: number; span: Span; touched: boolean }

/** Where the selected lines are as the file is edited; undefined once an edit across them leaves no way to tell. */
type Span = { first: number; last: number } | undefined

/** The first line of every place where exactly these lines are. */
function placesOf(lines: string[], wanted: string[]): number[] {
  return lines.flatMap((_, start) => (start + wanted.length <= lines.length && wanted.every((text, i) => lines[start + i] === text) ? [start] : []))
}

/**
 * Shows a proposed change in the VS Code diff and applies it in one edit when accepted
 * (docs/vscode-extension.md, APP-01 to APP-04 and APP-07). Nothing is written to the file before Accept, so
 * the file is never saved with two versions and one Ctrl+Z after Accept puts it back as it was.
 */
export class ChangeDiff implements ReviewHost, vscode.TextDocumentContentProvider {
  private readonly pending = new Map<string, Pending>()
  private readonly content = new Map<string, string>()
  private counter = 0

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.content.get(uri.path) ?? ''
  }

  private warn(text: string): void {
    void vscode.window.showWarningMessage(`AdaptAI: ${text}`)
  }

  /** A warning that nothing was changed because the code changed, with a button that opens the question again. */
  private warnStale(text: string): void {
    void Promise.resolve(vscode.window.showWarningMessage(`AdaptAI: ${text}`, 'Ask again')).then(choice => {
      if (choice === 'Ask again') void vscode.commands.executeCommand('adaptai.suggestChange')
    })
  }

  private textOf(document: vscode.TextDocument, first: number, last: number): string {
    return Array.from({ length: last - first + 1 }, (_, i) => (first + i < document.lineCount ? document.lineAt(first + i).text : '')).join('\n')
  }

  private linesOf(document: vscode.TextDocument): string[] {
    return Array.from({ length: document.lineCount }, (_, i) => document.lineAt(i).text)
  }

  private eol(document: vscode.TextDocument): string {
    return document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n'
  }

  private context(): void {
    void vscode.commands.executeCommand('setContext', 'adaptai.reviewing', this.pending.size > 0)
  }

  /**
   * The proposal the user means (FIX-13): the one of the button pressed, else of the diff in front, whichever
   * side has the cursor, else the latest one still waiting. A diff whose proposal is over stands for no other one.
   */
  private current(from?: vscode.Uri): Pending | undefined {
    const tab = vscode.window.tabGroups.activeTabGroup?.activeTab?.input as { modified?: vscode.Uri } | undefined
    const front = [from, tab?.modified, vscode.window.activeTextEditor?.document.uri].find(uri => uri?.scheme === CHANGE_SCHEME)
    if (front) return [...this.pending.values()].find(item => item.right.path === front.path)
    return [...this.pending.values()].at(-1)
  }

  /** The proposal is over (accepted, rejected, replaced or its diff closed): forget it, hide the buttons, close its diff. */
  private async settle(item: Pending, closeDiff: boolean): Promise<void> {
    this.pending.delete(item.key)
    this.content.delete(item.right.path)
    this.context()
    if (closeDiff) await this.closeTab(item)
  }

  /** Closes the tab that shows the proposal, whether or not it is the editor in front. */
  private async closeTab(item: Pending): Promise<void> {
    for (const group of vscode.window.tabGroups.all) {
      for (const tab of group.tabs) {
        const modified = (tab.input as { modified?: vscode.Uri } | undefined)?.modified
        if (modified?.scheme === CHANGE_SCHEME && modified.path === item.right.path) await vscode.window.tabGroups.close(tab)
      }
    }
  }

  /** Opens the diff of the proposal. `where` names the file and the text the lines had when the question was asked. */
  async show(first: number, last: number, proposed: string, where?: { uri?: vscode.Uri; original: string }): Promise<void> {
    const document = where?.uri ? vscode.workspace.textDocuments.find(item => item.uri.toString() === where.uri?.toString()) : vscode.window.activeTextEditor?.document
    if (!document) return this.warn('the file is not open any more, so nothing was changed.')
    const original = where ? where.original.replace(/\r\n/g, '\n') : this.textOf(document, first, last)
    if (this.textOf(document, first, last) !== original) return this.warnStale('the selected code changed while the model was answering, so nothing was changed.')
    const key = document.uri.toString()
    const previous = this.pending.get(key)
    if (previous) await this.settle(previous, true)
    const lines = this.linesOf(document)
    const proposedLines = proposed.replace(/\r\n/g, '\n').split('\n')
    const name = fileName(document.uri.path)
    const right = vscode.Uri.from({ scheme: CHANGE_SCHEME, path: `/${++this.counter}/${name}` })
    this.content.set(right.path, [...lines.slice(0, first), ...proposedLines, ...lines.slice(last + 1)].join(this.eol(document)))
    this.pending.set(key, { key, uri: document.uri, first, last, original, proposed, right, above: lines.slice(0, first), copies: placesOf(lines, original.split('\n')).length, span: { first, last }, touched: false })
    this.context()
    const where2 = first === last ? `line ${first + 1}` : `lines ${first + 1}-${last + 1}`
    await vscode.commands.executeCommand('vscode.diff', document.uri, right, `AdaptAI: suggested change to ${name} (${where2})`, { preview: false })
  }

  /** Follows the selected lines through the edits of their file, and notes an edit of the lines themselves (FIX-12). */
  private follow(event: vscode.TextDocumentChangeEvent): void {
    const item = this.pending.get(event.document.uri.toString())
    if (!item?.span) return
    const { first, last } = item.span
    let above = 0
    let within = 0
    let lost = false
    // Every change of one event is told in the lines the file had before it.
    for (const { range: { start, end }, text } of event.contentChanges) {
      const added = text.split('\n').length - 1 - (end.line - start.line)
      // Wholly above: it ends before the first line, or at its very start and leaves that line whole.
      if (end.line < first || (end.line === first && end.character === 0 && (text.endsWith('\n') || (text === '' && start.character === 0)))) above += added
      else if (start.line <= last) {
        item.touched = true
        if (start.line < first || end.line > last) lost = true
        else within += added
      }
    }
    item.span = lost ? undefined : { first: first + above, last: last + above + within }
  }

  /**
   * Where the selected code is now (APP-03, FIX-12): where it was, when nothing above it changed and no copy of it
   * is gone; else the one place with exactly that text, only if there was one then too. Never another copy.
   */
  private locate(document: vscode.TextDocument, item: Pending): number | undefined {
    const lines = this.linesOf(document)
    const found = placesOf(lines, item.original.split('\n'))
    // Lines that were edited are only themselves: the same text anywhere else is another copy.
    if (item.touched) return item.span && found.includes(item.span.first) ? item.span.first : undefined
    if (found.includes(item.first) && found.length >= item.copies && item.above.every((text, i) => lines[i] === text)) return item.first
    return item.copies === 1 && found.length === 1 ? found[0] : undefined
  }

  /** The command behind Accept: replaces the selected lines in one edit, unless they changed since the proposal. */
  async accept(from?: vscode.Uri): Promise<void> {
    const item = this.current(from)
    if (!item) return void vscode.window.showInformationMessage('AdaptAI: there is no proposed change waiting.')
    const document = vscode.workspace.textDocuments.find(candidate => candidate.uri.toString() === item.uri.toString()) ?? (await vscode.workspace.openTextDocument(item.uri))
    const first = this.locate(document, item)
    if (first === undefined) {
      await this.settle(item, true)
      return this.warnStale('the code changed since the proposal, so nothing was done.')
    }
    const last = first + (item.last - item.first)
    const edit = new vscode.WorkspaceEdit()
    edit.replace(item.uri, new vscode.Range(first, 0, last, document.lineAt(last).text.length), item.proposed.replace(/\r\n/g, '\n').split('\n').join(this.eol(document)))
    if (!(await vscode.workspace.applyEdit(edit))) return this.warn('the change could not be written to the file. The proposal is still open, so you can try Accept again.')
    await this.settle(item, true)
    await vscode.window.showTextDocument(document, { preview: false })
  }

  /** The command behind Reject: closes the diff and changes nothing. */
  async reject(from?: vscode.Uri): Promise<void> {
    const item = this.current(from)
    if (!item) return void vscode.window.showInformationMessage('AdaptAI: there is no proposed change waiting.')
    await this.settle(item, true)
  }

  register(): vscode.Disposable[] {
    return [
      vscode.workspace.onDidChangeTextDocument(event => this.follow(event)),
      // Closing the diff by hand is the same as Reject.
      vscode.workspace.onDidCloseTextDocument(document => {
        if (document.uri.scheme !== CHANGE_SCHEME) return
        for (const item of this.pending.values()) if (item.right.path === document.uri.path) void this.settle(item, false)
      }),
    ]
  }
}
