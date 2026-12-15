import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { usePageActive } from './PagePanel'
import {
  api, createChat, errorMessage, SESSION_EXPIRED, getChat, getChatSettings, notifyProgressChange, streamChat, candidateLabel, putOutcome, ApiError,
  type Analysis, type ChatMessage, type HistoryItem, type LLMOption, type LLMOptions, type OutcomeReason, type TaskOutcome,
} from './api'
import { AnalysisDrawer, type UseRecommended } from './AnalysisDrawer'
import { ChatMarkdown } from './ChatMarkdown'
import { ModelPicker, IAEDU_CHAT_NOTICE } from './ModelPicker'
import { OpenRouterModelPicker } from './OpenRouterModelPicker'
import { statusKey, statusOf, type ModelStatus } from './modelStatus'
import { PromptCoachBubble } from './PromptCoachBubble'
import { OutcomeCard, SolvedButton } from './TaskOutcome'
import { Button } from './ui'
import './Composer.css'
import './ChatScreen.css'

// Optional chat (ADR-011). Shown only when /api/features reports "chat".
const MAX_CHARS = 8000

// Failures that another model would not have: a limit or the credit of this model (A11).
const LIMIT_ERRORS = new Set(['provider_rate_limit', 'provider_insufficient_credits', 'provider_model_unavailable', 'provider_timeout', 'empty_answer'])

function Bubble({ message, last, busy, onRetry, onShowAnalysis, fallback }: { message: ChatMessage; last: boolean; busy: boolean; onRetry: () => void; onShowAnalysis: (id: string) => void; fallback?: { label: string; onUse: () => void } }) {
  const mine = message.role === 'user'
  const pending = !mine && busy && last
  return (
    <div className={`chat-message ${mine ? 'mine' : 'theirs'}`} data-chat-message={message.role} data-status={message.status}>
      <div className="chat-bubble">
        {message.content
          ? (mine ? <p>{message.content}</p> : <ChatMarkdown text={message.content} />)
          : pending ? <p className="chat-typing" aria-label="Writing">…</p> : null}
      </div>
      {!mine && !pending && message.status !== 'complete' && (
        <div className="chat-note" role="status">
          <span>{message.status === 'stopped' ? 'Stopped.' : chatErrorText(message)}</span>
          {last && <button type="button" className="chat-link" onClick={onRetry} disabled={busy}>Retry</button>}
          {last && fallback && message.status === 'failed' && LIMIT_ERRORS.has(message.error ?? '') && (
            <button type="button" className="chat-link" onClick={fallback.onUse} disabled={busy} data-send-with-assessor="">Send with {fallback.label}</button>
          )}
        </div>
      )}
      {!mine && message.model && message.status === 'complete' && <span className="chat-meta">{message.model}</span>}
      {mine && message.analysis_id && (
        <button type="button" className="chat-analysis-chip" onClick={() => onShowAnalysis(message.analysis_id as string)} data-analysis-chip="">
          Analysis {message.completeness ?? '–'}/100
        </button>
      )}
    </div>
  )
}

// The chat list itself lives in the sidebar (App); this screen reports back what changes.
export function ChatScreen({ onConfigureModels, initialChatId, onNotAChat, title, error: listError, onChatCreated, onChatsChanged, onBusyChange, carriedTask, onTaskState }: {
  onConfigureModels: () => void
  initialChatId?: string
  onNotAChat?: () => void
  title?: string
  error?: string
  onChatCreated: (id: string | null) => void
  onChatsChanged: () => void
  onBusyChange: (locked: boolean) => void
  // Feedback per task (ADR-014) across chats: switching chat remounts this screen, so App
  // keeps the task to ask about and hands it to the next chat.
  carriedTask?: OpenTask | null
  onTaskState: (state: TaskState) => void
}) {
  const [chatId, setChatId] = useState<string | null>(null)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  // C52: a message typed when the session expired comes back after signing in again.
  const [draft, setDraft] = useState(() => {
    try { const kept = window.sessionStorage.getItem(UNSENT_KEY) ?? ''; window.sessionStorage.removeItem(UNSENT_KEY); return kept } catch { return '' }
  })
  const draftNow = useRef(draft)
  draftNow.current = draft
  useEffect(() => {
    const expired = () => { try { if (draftNow.current.trim()) window.sessionStorage.setItem(UNSENT_KEY, draftNow.current) } catch { /* Storage may be disabled. */ } }
    window.addEventListener(SESSION_EXPIRED, expired)
    return () => window.removeEventListener(SESSION_EXPIRED, expired)
  }, [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [options, setOptions] = useState<LLMOption[]>([])
  const [autoId, setAutoId] = useState<string | null>(null)
  // ADR-014 A11: Analyse always uses the project's assessor; the picker is the chat model.
  const [assessor, setAssessor] = useState<LLMOption | null>(null)
  const [model, setModel] = useState('auto')
  const [modelsLoading, setModelsLoading] = useState(true)
  const active = useRef<AbortController | null>(null)
  const end = useRef<HTMLDivElement>(null)
  // Analysis panel: the shown analysis, and the one made from the current draft.
  const [shown, setShown] = useState<Analysis | null>(null)
  const [shownFromHistory, setShownFromHistory] = useState(false)
  const [drawer, setDrawer] = useState(false)
  const [analysing, setAnalysing] = useState(false)
  const [draftAnalysis, setDraftAnalysis] = useState<{ analysis: Analysis; text: string } | null>(null)
  // Live analyses of this visit, kept whole (history drops tips and evidence).
  const cache = useRef(new Map<string, Analysis>())
  // Feedback per task (ADR-014): Retry clicks per task, and the task to ask about when the
  // next one starts.
  const retries = useRef(new Map<string, number>())
  const [pending, setPending] = useState<OpenTask | null>(carriedTask ?? null)
  const [savingOutcome, setSavingOutcome] = useState(false)
  const [outcomeNote, setOutcomeNote] = useState('')
  const current = openTask(messages)
  // Report the open task (if it has an answer) and the unanswered question, for App to carry.
  const answered = current?.answers.filter(item => item.status === 'complete').length ?? 0
  useEffect(() => {
    onTaskState({ open: current && answered > 0 ? current : null, pending })
  }, [current?.analysisId, answered, pending]) // eslint-disable-line react-hooks/exhaustive-deps
  // Ask about the open task once, when the user moves on to another one.
  const askAboutOpenTask = () => {
    if (current && current.answers.some(item => item.status === 'complete')) setPending(current)
  }
  const answerOutcome = async (task: OpenTask, outcome: TaskOutcome, reason?: OutcomeReason | null) => {
    setSavingOutcome(true); setError('')
    const answered = task.answers.filter(item => item.status === 'complete' && item.model)
    const last = answered[answered.length - 1]
    try {
      await putOutcome(task.analysisId, {
        outcome, reason: reason ?? null, provider: last?.provider ?? null, model: last?.model ?? null,
        turns: task.answers.filter(item => item.status === 'complete').length,
        switched_model: new Set(answered.map(item => `${item.provider}/${item.model}`)).size > 1,
        stops: task.answers.filter(item => item.status === 'stopped').length,
        retries: retries.current.get(task.analysisId) ?? 0,
      })
    } catch {
      setError('Could not save your feedback.'); setSavingOutcome(false); return
    }
    setMessages(items => items.map(item => item.analysis_id === task.analysisId && item.role === 'user' ? { ...item, outcome } : item))
    setPending(item => item?.analysisId === task.analysisId ? null : item)
    setSavingOutcome(false); notifyProgressChange()
    // C04: say that the answer was kept and where it can be changed.
    setOutcomeNote(`Saved: ${OUTCOME_LABELS[outcome]}. You can change it in My progress.`)
  }

  const refreshList = onChatsChanged

  useEffect(() => {
    const controller = new AbortController()
    api<LLMOptions>('llm-options', undefined, controller.signal).then(result => {
      setOptions(result.options); setAutoId(result.auto_configuration_id); setAssessor(result.assessment ?? null)
    }).catch(() => { if (!controller.signal.aborted) setError('Could not load models. Check LLM config or refresh.') })
      .finally(() => { if (!controller.signal.aborted) setModelsLoading(false) })
    return () => { controller.abort(); active.current?.abort() }
  }, [])

  const activePage = usePageActive()
  const historyDirty = useRef(false)
  useEffect(() => {
    const markChanged = () => { if (!activePage) historyDirty.current = true }
    window.addEventListener('adaptai-progress-updated', markChanged)
    return () => window.removeEventListener('adaptai-progress-updated', markChanged)
  }, [activePage])
  useEffect(() => {
    if (!activePage || !historyDirty.current) return
    historyDirty.current = false
    const controller = new AbortController()
    onChatsChanged()
    if (chatId) void getChat(chatId, controller.signal).then(chat => setMessages(chat.messages))
      .catch(failure => {
        if (controller.signal.aborted) return
        if (failure instanceof ApiError && failure.status === 404) {
          createdChat.current = null // The deleted chat must not receive the next message.
          setChatId(null); onChatCreated(null); setMessages([]); setShown(null); setDraftAnalysis(null); setDrawer(false)
        } else setError('Could not refresh your chat.')
      })
    return () => controller.abort()
  }, [activePage])
  useEffect(() => {
    const controller = new AbortController()
    const refreshModels = () => {
      void api<LLMOptions>('llm-options', undefined, controller.signal).then(result => {
        setOptions(result.options); setAutoId(result.auto_configuration_id); setAssessor(result.assessment ?? null)
        setModel(current => current === 'auto' || result.options.some(item => item.id === current) ? current : 'auto')
      }).catch(() => { if (!controller.signal.aborted) setError('Could not refresh model settings.') })
    }
    window.addEventListener('adaptai-models-updated', refreshModels)
    return () => { controller.abort(); window.removeEventListener('adaptai-models-updated', refreshModels) }
  }, [])
  useEffect(() => { if (activePage) end.current?.scrollIntoView({ block: 'end' }) }, [messages])
  useEffect(() => {
    if (!initialChatId || initialChatId === chatId) return
    getChat(initialChatId).then(chat => { setChatId(chat.id); setMessages(chat.messages) })
      .catch(failure => { if (failure instanceof ApiError && failure.status === 404) onNotAChat?.() })
  }, [initialChatId]) // eslint-disable-line react-hooks/exhaustive-deps

  const selected = options.find(item => item.id === (model === 'auto' ? autoId : model))
  // OpenRouter only: the exact catalogue id the user picked; null keeps the configured model.
  const [routerModel, setRouterModel] = useState<string | null>(null)
  // ADR-014 A12: the evaluation state of the user's models, shown in the chat model picker.
  const [statuses, setStatuses] = useState<Record<string, ModelStatus>>({})
  const loadStatuses = () => {
    void api<{ models: Parameters<typeof statusOf>[0][] }>('evaluations')
      .then(data => setStatuses(Object.fromEntries(data.models.map(item => [statusKey(item!.provider, item!.model), statusOf(item)]))))
      .catch(() => undefined)
  }
  useEffect(() => {
    loadStatuses()
    window.addEventListener('adaptai-models-updated', loadStatuses)
    return () => window.removeEventListener('adaptai-models-updated', loadStatuses)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  // "Use recommended" (ADR-014): following the recommendation is an explicit, visible choice.
  const recommendedFor = (analysis: Analysis | null | undefined, which: 'recommendation' | 'suggestion' = 'recommendation'): UseRecommended | undefined => {
    if (!analysis || !draftAnalysis || draftAnalysis.analysis.id !== analysis.id) return undefined
    const best = which === 'suggestion' ? analysis.suggestion : analysis.recommendation
    if (!best) return undefined
    if (best.illustrative) return { state: 'illustrative' }
    const target = best.configuration_id
    const config = options.find(item => item.id === target)
    if (!target || !config) return { state: 'unavailable' }
    // A model picked from OpenRouter's catalogue: select the configuration and that model.
    const pick = config.provider === 'openrouter' && best.model && best.model !== config.model ? best.model : null
    const current = config.provider === 'openrouter' ? (routerModel ?? config.model) : null
    if (target === selected?.id && (!pick || current === pick)) return { state: 'selected' }
    return { state: 'available', onUse: () => { setModel(target === autoId ? 'auto' : target); setRouterModel(pick) } }
  }
  const useRecommended = recommendedFor(draftAnalysis?.analysis)
  const usesRouter = selected?.provider === 'openrouter'
  const routerValue = routerModel ?? selected?.model ?? ''
  const target = { provider: 'auto' as const, configuration_id: model === 'auto' ? undefined : model, model: usesRouter ? routerValue : undefined, allow_external: selected?.external === true }

  // Send can analyse first (FR-16) and then needs the chat that analysis just created, before
  // the state update is visible to it.
  const createdChat = useRef<string | null>(null)
  // C52: two quick clicks (Send twice, or Analyse then Send) share one creation, so they
  // never make two chats.
  const creating = useRef<Promise<string> | null>(null)
  const ensureChat = async () => {
    if (chatId) return chatId
    if (createdChat.current) return createdChat.current
    creating.current ??= createChat().then(created => {
      createdChat.current = created.id
      setChatId(created.id); onChatCreated(created.id)
      return created.id
    }).finally(() => { creating.current = null })
    return creating.current
  }

  const [analysisError, setAnalysisError] = useState('')
  // "Always analyse before sending" (ADR-011 D4, FR-16): the user's switch in Profile.
  const [autoAnalyse, setAutoAnalyse] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    getChatSettings(controller.signal).then(settings => setAutoAnalyse(settings.auto_analyse)).catch(() => undefined)
    const changed = (event: Event) => setAutoAnalyse((event as CustomEvent<{ auto_analyse: boolean }>).detail.auto_analyse)
    window.addEventListener('adaptai-chat-settings-updated', changed)
    return () => { controller.abort(); window.removeEventListener('adaptai-chat-settings-updated', changed) }
  }, [])
  const analyse = () => { void runAnalysis(true) }
  // Returns the analysis, or null when it failed or could not start. Analyse opens the panel;
  // Send with "Always analyse" does not, the message's chip opens it afterwards.
  const runAnalysis = async (openPanel: boolean): Promise<Analysis | null> => {
    const content = draft.trim()
    if (!content || busy || analysing || !selected) return null
    // A new analysis starts a new task: the open one, if answered, gets its question now.
    if (!draftAnalysis) askAboutOpenTask()
    setAnalysing(true); if (openPanel) setDrawer(true); setError(''); setAnalysisError('')
    try {
      // A chat started by Analyse keeps the default title: the server names it after the first
      // message on Send, so a draft that is only analysed is never stored as a title (8.1).
      const id = await ensureChat()
      // The project's assessor analyses every task, whatever model answers in the chat; only
      // without one (no project model configured) does the chat model analyse.
      const how = assessor
        ? { provider: 'auto', allow_external: assessor.external }
        : {
            provider: 'auto', configuration_id: target.configuration_id,
            expected_configuration_id: selected.id, expected_provider: selected.provider, expected_model: (usesRouter ? routerValue : selected.model) ?? undefined, model: target.model,
            allow_external: target.allow_external,
          }
      const result = await api<Analysis>('analyze', {
        task: draft, ...how,
        session_id: id, previous_analysis_id: draftAnalysis?.analysis.id,
        required_capabilities: ['text'],
      })
      cache.current.set(result.id, result)
      setDraftAnalysis({ analysis: result, text: draft }); setShown(result); setShownFromHistory(false)
      notifyProgressChange(); refreshList()
      return result
    } catch (failure) {
      const message = failure instanceof ApiError ? failure.message : 'The analysis failed. Please retry.'
      setError(message); setAnalysisError(message)
      return null
    } finally { setAnalysing(false) }
  }

  const showAnalysis = async (analysisId: string) => {
    setDrawer(true)
    const cached = cache.current.get(analysisId)
    if (cached) { setShown(cached); setShownFromHistory(false); return }
    try {
      const session = await api<{ analyses: HistoryItem[] }>(`sessions/${chatId}`)
      const item = session.analyses.find(entry => entry.result.id === analysisId)
      if (item) { setShown(item.conversation?.response ?? item.result); setShownFromHistory(!item.conversation) }
    } catch { setError('Could not open this analysis.') }
  }

  // C49, C50: after a failed or stopped answer, show what the server stored (with its real
  // ids, so Retry works). When the question itself never reached the server, it goes back
  // into the message box, so nothing the user typed is lost.
  const recover = async (id: string, content: string | undefined, reason: string | null) => {
    let stored: ChatMessage[]
    try { stored = (await getChat(id)).messages } catch {
      setMessages(items => items.filter(item => !item.id.startsWith('draft-')))
      if (content !== undefined) setDraft(current => (current.trim() ? current : content))
      setError(content !== undefined
        ? 'AdaptAI is not responding. Your message is back in the message box: try again in a moment.'
        : 'AdaptAI is not responding. Try again in a moment.')
      return
    }
    setMessages(stored)
    const lastQuestion = [...stored].reverse().find(item => item.role === 'user')
    if (content !== undefined && lastQuestion?.content !== content) {
      setDraft(current => (current.trim() ? current : content))
      setError('Your message was not sent. It is back in the message box: press Send to try again.')
      return
    }
    if (reason) setError(reason)
  }

  // Shared by Send and Retry: streams the answer into the last bubble. `content` is the text
  // of a new question (Send), so it can be given back if the server never stored it.
  const run = async (id: string, path: string, body: unknown, optimistic: ChatMessage[], content?: string) => {
    const controller = new AbortController()
    active.current = controller
    setBusy(true); setError('')
    setMessages(optimistic)
    try {
      const turn = await streamChat(path, body, {
        onMessage: (message, answerId) => setMessages(current => {
          // On Retry the question already exists: replace it instead of adding it twice.
          const kept = current.filter(item => item.id !== 'draft-question' && item.id !== 'draft-answer' && item.id !== answerId && item.id !== message.id)
          return [...kept, message, placeholder(answerId)]
        }),
        onDelta: text => setMessages(current => current.map((item, index) =>
          index === current.length - 1 ? { ...item, content: item.content + text } : item)),
      }, controller.signal)
      setMessages(current => current.map(item => item.id === turn.answer.id ? turn.answer : item.id === turn.message.id ? turn.message : item))
    } catch (failure) {
      if (controller.signal.aborted) {
        // Stop: the server kept what arrived; show the stored state.
        setMessages(current => current.map((item, index) =>
          index === current.length - 1 && item.role === 'assistant' ? { ...item, status: 'stopped' } : item))
        await recover(id, content, null)
      } else {
        const interrupted = failure instanceof ApiError && failure.detail === 'stream_interrupted'
        await recover(id, content, interrupted
          ? 'The answer was interrupted. What arrived is shown; press Retry if it is incomplete.'
          : failure instanceof ApiError ? failure.message : 'The answer failed. Please retry.')
      }
    } finally {
      if (active.current === controller) active.current = null
      setBusy(false)
      refreshList()
    }
  }

  const sending = useRef(false)
  // C17: the Coach's rewrite leaves blanks such as "[Which sources must it use?]". Sending
  // them unfilled is allowed, but only after saying so once for this exact text.
  const [blanks, setBlanks] = useState<string[]>([])
  const blanksConfirmed = useRef('')
  useEffect(() => { setBlanks([]) }, [draft])
  const send = async (anyway = false) => {
    const content = draft.trim()
    if (!content || busy || analysing || sending.current || content.length > MAX_CHARS) return
    if (anyway) blanksConfirmed.current = content
    const unfilled = content === blanksConfirmed.current ? [] : unfilledBlanks(content)
    setBlanks(unfilled)
    if (unfilled.length > 0) return
    sending.current = true
    try { await sendNow(content) } finally { sending.current = false }
  }
  const sendNow = async (content: string) => {
    // The analysis goes with the message only if it was made from this exact text.
    let analysis = draftAnalysis && draftAnalysis.text === draft ? draftAnalysis.analysis : null
    // With "Always analyse before sending" a message without one is analysed first. If that
    // fails the message is still sent, and the user is told it went without an analysis.
    const analysedNow = autoAnalyse && !analysis && !!selected
    if (analysedNow) analysis = await runAnalysis(false)
    let id: string
    try { id = await ensureChat() } catch { setError('Could not create a chat.'); return }
    const analysisId = analysis?.id
    setDraft(''); setDraftAnalysis(null); setOutcomeNote('')
    const question: ChatMessage = { ...placeholder('draft-question'), role: 'user', content, analysis_id: analysisId ?? null, completeness: analysis?.completeness ?? null }
    await run(id, `chats/${id}/messages`, { content, ...target, analysis_id: analysisId }, [...messages, question, placeholder('draft-answer')], content)
    if (analysedNow && !analysis) setError(current => current || 'The analysis failed, so this message was sent without one.')
  }
  const retry = () => {
    const last = messages[messages.length - 1]
    if (!chatId || !last || last.role !== 'assistant') return
    // A placeholder has no id on the server yet (Stop before the answer started): reload first.
    if (last.id.startsWith('draft-')) { void recover(chatId, undefined, null); return }
    if (current) retries.current.set(current.analysisId, (retries.current.get(current.analysisId) ?? 0) + 1)
    run(chatId, `chats/${chatId}/messages/${last.id}/retry`, target, [...messages.slice(0, -1), placeholder(last.id)])
  }
  // ADR-014 A11: when the chat model hit a limit, one click answers with the project's model.
  const retryWithAssessor = () => {
    const last = messages[messages.length - 1]
    if (!chatId || !last || last.role !== 'assistant' || !assessor) return
    setModel(assessor.id === autoId ? 'auto' : assessor.id); setRouterModel(null)
    run(chatId, `chats/${chatId}/messages/${last.id}/retry`, { provider: 'auto', configuration_id: assessor.id, model: undefined, allow_external: assessor.external }, [...messages.slice(0, -1), placeholder(last.id)])
  }
  const stop = () => active.current?.abort()
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); send() }
  }

  const stale = shown !== null && draftAnalysis?.analysis.id === shown.id && draftAnalysis.text !== draft
  // The panel's own Send: only for the analysis of exactly the text in the composer.
  const sendable = shown !== null && draftAnalysis?.analysis.id === shown.id && draftAnalysis.text === draft && !!draft.trim() && !!selected
  const locked = busy || analysing
  // The sidebar must not switch chats mid-answer: switching remounts this screen.
  useEffect(() => { onBusyChange(locked) }, [locked]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onBusyChange(false), []) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <main className="page chat-layout" data-chat-screen="">
      <section className="chat-main">
        <div className="chat-toolbar">
          <span className="chat-title">{chatId ? title : ''}</span>
        </div>
        <div className="chat-messages" aria-live="polite">
          {messages.length === 0 ? (
            <div className="chat-empty"><h2>What do you need to do?</h2><p>Write your prompt. <strong>Analyse</strong> shows how complete it is and which model fits; <strong>Send</strong> gets the answer.</p></div>
          ) : messages.map((message, index) => (
            <Bubble key={message.id} message={message} last={index === messages.length - 1} busy={busy} onRetry={retry} onShowAnalysis={showAnalysis}
              fallback={assessor && message.model !== assessor.model ? { label: assessor.model ?? assessor.label, onUse: retryWithAssessor } : undefined} />
          ))}
          {current && !busy && pending?.analysisId !== current.analysisId && current.answers.some(item => item.status === 'complete') && (
            <div className="chat-message theirs"><SolvedButton models={modelsLine(current)} disabled={savingOutcome} onAnswer={outcome => answerOutcome(current, outcome)} /></div>
          )}
          {outcomeNote && <p className="chat-message theirs muted" role="status" data-outcome-saved="">{outcomeNote}</p>}
          <div ref={end} />
        </div>
        {(error || listError) && <p className="error-banner" role="alert">{error || listError}</p>}
        {blanks.length > 0 && <p className="error-banner" role="alert" data-unfilled-blanks="">
          Your task still has {blanks.length === 1 ? 'a blank' : 'blanks'} to fill in: {blanks.join(' ')}. Replace {blanks.length === 1 ? 'it' : 'them'} with your answer, or{' '}
          <button type="button" className="chat-link" onClick={() => void send(true)} disabled={busy}>send anyway</button>.
        </p>}
        {pending && (
          <OutcomeCard title={pending.title} models={modelsLine(pending)} disabled={savingOutcome} onAnswer={(outcome, reason) => answerOutcome(pending, outcome, reason)} />
        )}
        <section className="chat-composer composer" data-analysis-id={draftAnalysis?.analysis.id ?? ''} data-session-id={chatId ?? ''}>
          <PromptCoachBubble analysis={draftAnalysis?.analysis} analysisId={draftAnalysis?.analysis.id} task={draft}
            disabled={locked} onTaskChange={setDraft} onAnalyse={analyse}>
            <textarea aria-label="Message" placeholder="Message AdaptAI…" value={draft} maxLength={MAX_CHARS}
              onChange={event => setDraft(event.target.value)} onKeyDown={onKey} rows={3} data-chat-input="" data-task-input="" disabled={busy} />
          </PromptCoachBubble>
          <div className="composer-footer">
            <ModelPicker options={options} value={model} autoId={autoId} loading={modelsLoading} disabled={locked} statuses={statuses} onChange={value => { setModel(value); setRouterModel(null) }} onConfigure={onConfigureModels} />
            {usesRouter && <OpenRouterModelPicker value={routerValue} disabled={locked} configurationId={selected?.source === 'personal' ? selected.id : undefined} onChange={value => setRouterModel(value)} />}
            <div className="composer-actions">
              <span>{draft.length}/{MAX_CHARS}</span>
              {/* Names the recommended model (ADR-014) and reopens this draft's analysis after the panel was closed with ×. */}
              {draftAnalysis && draftAnalysis.text === draft && (
                <button type="button" className="chat-recommendation" title="Show analysis" data-recommended-model="" data-analysis-open=""
                  onClick={() => { setShown(draftAnalysis.analysis); setShownFromHistory(false); setDrawer(true) }}>
                  Recommended: <strong>{candidateLabel(draftAnalysis.analysis.recommendation)}</strong>
                  {useRecommended?.state === 'selected' ? ' · selected' : ''}
                </button>
              )}
              {draftAnalysis && draftAnalysis.text === draft && useRecommended?.state === 'available' && (
                <button type="button" className="chat-link" onClick={useRecommended.onUse} data-use-recommended="">Use</button>
              )}
              <Button variant="secondary" onClick={analyse} disabled={locked || !draft.trim() || modelsLoading || !selected} data-analyse-button="">
                {analysing ? 'Analysing…' : 'Analyse'}
              </Button>
              {busy
                ? <Button variant="secondary" onClick={stop} data-chat-stop="">Stop</Button>
                : <Button onClick={() => void send()} disabled={analysing || !draft.trim() || modelsLoading || !selected || (usesRouter && !routerValue)} title={usesRouter && !routerValue ? 'Choose an OpenRouter model first' : undefined} data-chat-send="">Send</Button>}
            </div>
          </div>
        </section>
        {selected?.provider === 'iaedu' && <p className="processing-notice" role="status" data-iaedu-notice="">{IAEDU_CHAT_NOTICE}</p>}
        {assessor
          ? (assessor.external || selected?.external) && <p className="processing-notice" data-processing-notice="">Selecting <strong>Analyse</strong> sends your text to <strong>{assessor.provider}</strong> (the project's assessor); <strong>Send</strong> sends it to <strong>{selected?.provider}</strong>. Messages are saved in this chat until you delete it.</p>
          : selected?.external && <p className="processing-notice">Selecting <strong>Analyse</strong> or <strong>Send</strong> sends your text to <strong>{selected.provider}</strong>. Messages are saved in this chat until you delete it.</p>}
      </section>
      <div className="sheet-slot">
        <AnalysisDrawer open={drawer} onClose={() => setDrawer(false)} error={analysisError || undefined} useRecommended={recommendedFor(shown)} useSuggestion={recommendedFor(shown, 'suggestion')} analysis={shown} task={draftAnalysis && shown && draftAnalysis.analysis.id === shown.id ? draft : undefined} loading={analysing} stale={stale} fromHistory={shownFromHistory}
          onSend={sendable && !busy && !analysing ? () => { setDrawer(false); void send() } : undefined} />
      </div>
    </main>
  )
}

export type OpenTask = { analysisId: string; title: string; answers: ChatMessage[]; recommended?: ChatMessage['recommended'] }
export type TaskState = { open: OpenTask | null; pending: OpenTask | null }

/** "You used X · Recommended Y": what the feedback is about. */
function modelsLine(task: OpenTask) {
  const used = [...task.answers].reverse().find(item => item.status === 'complete' && item.model)
  const models = new Set(task.answers.filter(item => item.model).map(item => item.model))
  const best = task.recommended
  const others = models.size > 1 ? ` (and ${models.size - 1} other)` : ''
  // C15: one name for one model. When the answer came from the recommended model, say so.
  if (used && best?.name && !best.illustrative && best.model === used.model) return `You used the recommended model, ${best.name}${others}`
  const usedText = used ? `You used ${used.model}${others}` : 'Model used unknown'
  const bestText = !best?.name ? '' : best.illustrative ? ` · Recommended: ${best.name} (illustrative, not a real model)` : ` · Recommended: ${best.name}`
  return usedText + bestText
}

/** The task still open in a chat: the last analysed message without feedback, and its answers. */
function openTask(messages: ChatMessage[]): OpenTask | null {
  let index = -1
  messages.forEach((item, position) => { if (item.role === 'user' && item.analysis_id) index = position })
  const question = messages[index]
  if (!question || !question.analysis_id || question.outcome) return null
  const rest = messages.slice(index + 1)
  return { analysisId: question.analysis_id, title: titleFrom(question.content), answers: rest.filter(item => item.role === 'assistant'), recommended: question.recommended ?? null }
}

function titleFrom(text: string) {
  const line = text.split(/\s+/).join(' ')
  return line.length <= 60 ? line : `${line.slice(0, 59).trimEnd()}…`
}

const OUTCOME_LABELS: Record<TaskOutcome, string> = {
  resolved: 'solved', resolved_with_refinement: 'solved after refining', not_resolved: 'not solved', skipped: 'skipped',
}

const UNSENT_KEY = 'adaptai-unsent-draft'

/** C48: IAedu runs on the project's limited credits, so its quota errors say what to do. */
/** C17: the Coach's question blanks, "[Which sources must it use?]", still in the text. */
function unfilledBlanks(text: string): string[] {
  return [...new Set(text.match(/\[[A-Z][^\]\n]{2,}\?\]/g) ?? [])]
}

function chatErrorText(message: ChatMessage): string {
  if (message.provider === 'iaedu' && (message.error === 'provider_rate_limit' || message.error === 'provider_insufficient_credits')) {
    return 'The IAedu project credits are used up for now. Answer with Groq instead, or try IAedu again later.'
  }
  return errorMessage(message.error)
}

function placeholder(id: string): ChatMessage {
  return { id, role: 'assistant', content: '', provider: null, model: null, analysis_id: null, status: 'complete', error: null, created_at: '', completeness: null }
}
