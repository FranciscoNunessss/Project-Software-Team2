/** The Coach hint in the editor (HNT-01 to HNT-03): fixed local rules, so nothing leaves the machine. */
import * as vscode from 'vscode'
import { fileName, isSecretFile } from './core'

const PARTS: [string, RegExp][] = [
  // What the answer should be.
  ['expected result', /\b(returns?|outputs?|results?|produces?|so that|i (want|need|expect)|expected|should (be|show|give|list|print)|format|as a (list|table)|devolv\w+|resultado\w*|sa[íi]da|quero|para que|esperad\w+|formato|deve (ser|mostrar|ficar|dar|listar))(?![\p{L}\p{N}_])/iu],
  // What limits the answer.
  ['constraints', /(?<![\p{L}\p{N}_])(must|do not|don't|never|without|only|at most|no more than|at least|limit\w*|using|keep|avoid|cannot|can't|constraints?|version|sem|não|apenas|somente|só|no máximo|no mínimo|limite\w*|usando|mant[eé]m\w*|manter|evita\w*|restri[çc]\w+|vers[ãa]o|obrigat[óo]ri\w+)(?![\p{L}\p{N}_])/iu],
  // How the user will know it is right.
  ['how to check it', /(?<![\p{L}\p{N}_])(tests?|tested|testing|verify|verified|check (it|that|with|against)|acceptance|examples?|e\.g\.|for instance|samples?|criteri\w+|assert\w*|teste\w*|testar|verific\w+|valid(ar|a|ado)|exemplos?|crit[ée]rios?|confirm\w+|comprov\w+)(?![\p{L}\p{N}_])/iu],
]

/** Which parts a request seems to leave out. A few words are not a request, so they get no hint. */
export function missingParts(text: string): string[] {
  if (text.trim().split(/\s+/).length < 3) return []
  return PARTS.filter(([, sign]) => !sign.test(text)).map(([name]) => name)
}

export const hintsOn = () => vscode.workspace.getConfiguration('adaptai').get<boolean>('editorHints', true)

/** A prompt is written in a plain text, Markdown or untitled document; files that hold secrets are left alone. */
function promptSelection(editor: vscode.TextEditor | undefined): string {
  if (!editor || editor.selection.isEmpty) return ''
  const { uri, languageId } = editor.document
  const prompt = uri.scheme === 'untitled' || (uri.scheme === 'file' && (languageId === 'plaintext' || languageId === 'markdown'))
  if (!prompt || isSecretFile(fileName(uri.path))) return ''
  return editor.document.getText(editor.selection)
}

/** A status bar item beside the editor: it names the missing parts of the selected prompt; a click asks the Prompt Coach. */
export class EditorHint implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem('adaptai.hint', vscode.StatusBarAlignment.Right, 101)
  private timer: NodeJS.Timeout | undefined
  private readonly subscriptions: vscode.Disposable[]

  constructor() {
    this.item.name = 'AdaptAI prompt hint'
    this.item.command = 'adaptai.improvePrompt'
    // A selection changes with every key press: the rules run once it settles.
    const soon = () => {
      clearTimeout(this.timer)
      this.timer = setTimeout(() => this.update(vscode.window.activeTextEditor), 250)
    }
    this.subscriptions = [vscode.window.onDidChangeTextEditorSelection(soon), vscode.window.onDidChangeActiveTextEditor(soon), vscode.workspace.onDidChangeConfiguration(soon)]
  }

  update(editor: vscode.TextEditor | undefined): void {
    const missing = hintsOn() ? missingParts(promptSelection(editor)) : []
    if (!missing.length) return this.item.hide()
    this.item.text = `$(lightbulb) Prompt: missing ${missing.join(', ')}`
    this.item.tooltip = 'AdaptAI: these parts seem to be missing from the selected text, from fixed rules on this computer. Nothing was sent. Click to ask the Prompt Coach.'
    this.item.show()
  }

  dispose(): void {
    clearTimeout(this.timer)
    for (const subscription of this.subscriptions) subscription.dispose()
    this.item.dispose()
  }
}
