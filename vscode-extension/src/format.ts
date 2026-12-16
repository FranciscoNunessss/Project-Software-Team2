// Turns an analysis into Markdown for an editor tab. Pure: no VS Code import, so it is unit tested.
// The wording follows the app (frontend/src/AnalysisResult.tsx): needs, coverage, alternatives, why.
import type { Analysis, Candidate, Coverage, CoverageState, Need, QualityDimension } from './api'
import { DIMENSION_LABELS } from './learning'

const LEVEL = ['', 'Low', 'Medium', 'High'] as const
export const level = (value: number | null | undefined): string => (value ? LEVEL[value] ?? String(value) : 'Not determined')

const NEED_LABEL: Record<Need, string> = {
  reasoning: 'Reasoning',
  context: 'Context',
  domain: 'Domain',
  reliability: 'Reliability',
  tools: 'Tools',
}
const DIMENSION_LABEL: Record<string, string> = {
  reasoning: 'Reasoning depth',
  context: 'Context demand',
  ambiguity: 'Ambiguity',
  domain: 'Domain specificity',
  risk: 'Risk of error',
  tools: 'Tool / integration need',
  modality: 'Modality',
}
const STATE: Record<CoverageState, string> = {
  covers: 'Covers every need',
  covers_as_described: 'Covers the task as described',
  short: 'Falls short',
}

/** One plain sentence first, for people who do not read levels (the web app's words). */
export function plainSummary(analysis: Analysis): string {
  const best = analysis.recommendation
  const name = modelName(best)
  const needs = (best.shortfalls ?? []).map(need => (NEED_LABEL[need as Need] ?? need).toLowerCase())
  if (best.status === 'covers') return `${name} can handle everything this task needs, and it is the cheapest of your models that can.`
  if (best.status === 'covers_as_described') return `${name} fits this task as you wrote it. Answering the questions above makes the recommendation surer.`
  return `${name} is the best of your models for this task${needs.length ? `, but it may struggle with ${needs.join(', ')}` : ''}. Answering the questions above, or splitting the task, helps.`
}

/** How the recommended model stands: "Falls short" is kept for the alternatives only. */
const bestState = (state: CoverageState): string => (state === 'short' ? 'Best available for you' : STATE[state])

/** Table cells and inline text cannot hold a pipe or a line break. */
const cell = (value: unknown): string => String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')

export function modelName(candidate: Candidate): string {
  return candidate.label || (candidate.model ? `${candidate.provider ?? ''} ${candidate.model}`.trim() : candidate.name)
}

export function price(candidate: Candidate): string {
  if (candidate.free) return 'free'
  if (candidate.local) return 'local, no cost'
  const band = candidate.cost_band ? `${candidate.cost_band} cost band` : 'cost not known'
  return candidate.blended_price != null ? `${band} (${candidate.blended_price.toFixed(2)} USD per million tokens, blended)` : band
}

const legacyTier = (candidate: Candidate): string | undefined => (candidate.capacity ? ['', 'Small', 'Medium', 'Large'][candidate.capacity] : undefined)

function coverageTable(coverage: Coverage[]): string {
  if (!coverage.length) return ''
  const rows = coverage.map(item => `| ${NEED_LABEL[item.need] ?? item.need} | ${level(item.estimated)}${item.top !== item.estimated ? ` to ${level(item.top)}` : ''} | ${level(item.capability)} | ${item.state === 'short' ? 'Not fully' : STATE[item.state]}${item.provisional ? ' (provisional level)' : ''} |`)
  return ['| Need | Task needs | Model level | Result |', '| --- | --- | --- | --- |', ...rows].join('\n')
}

function alternativesTable(alternatives: Candidate[], recommended: Candidate): string {
  if (!alternatives.length) return ''
  const rows = alternatives.map(item => {
    const vs = item.gap == null ? '' : item.gap > 0 ? 'covers more than needed' : item.gap < 0 ? 'covers less' : 'as recommended'
    return `| ${cell(modelName(item))} | ${item.status ? STATE[item.status] : legacyTier(item) ?? ''} | ${cell(price(item))} | ${cell(item.shortfalls?.length ? item.shortfalls.join(', ') : '')} | ${vs} |`
  })
  return ['| Model | Result | Cost | Short on | Compared with the recommendation |', '| --- | --- | --- | --- | --- |', ...rows].join('\n')
}

function needsTable(analysis: Analysis): string {
  const needs = analysis.needs?.needs
  if (!needs) return ''
  const rows = (Object.keys(NEED_LABEL) as Need[]).filter(name => needs[name]).map(name => {
    const need = needs[name]
    return `| ${NEED_LABEL[name]} | ${need.determined ? level(need.estimated) + (need.top !== need.estimated ? ` to ${level(need.top)}` : '') : 'Not determined (assumed Medium to High)'} |`
  })
  return ['| Need | Level the task needs |', '| --- | --- |', ...rows].join('\n')
}

function profileTable(analysis: Analysis): string {
  const rows = ['reasoning', 'context', 'ambiguity', 'domain', 'risk', 'tools'].map(key => {
    const item = analysis.profile[key as 'reasoning']
    return `| ${DIMENSION_LABEL[key]} | ${level(item.score)} | ${item.confidence} | ${cell(item.evidence)} |`
  })
  const modality = analysis.profile.modality
  rows.push(`| ${DIMENSION_LABEL.modality} | ${cell(modality.required?.join(', ') ?? 'Not determined')} | ${modality.confidence} | ${cell(modality.evidence)} |`)
  return ['| Dimension | Level | Confidence | Evidence |', '| --- | --- | --- | --- |', ...rows].join('\n')
}

export function assessedBy(analysis: Analysis): string {
  return analysis.mode === 'demonstration' ? 'the demonstration heuristic (no model; a fixed example, not a real assessment)' : `${analysis.provider}${analysis.assessment_model ? ` · ${analysis.assessment_model}` : ''}`
}

export function summaryLine(analysis: Analysis): string {
  const model = analysis.recommendation
  const tier = legacyTier(model)
  return `${modelName(model)}${tier ? ` (${tier} tier, stored before ADR-014)` : ''}${analysis.recommendation_provisional ? ' · provisional' : ''}`
}

// RQ-01 to RQ-03 (release plan E5, WS4 L1 and L5). The names and words are the ones of the web app.
const QUALITY_WORD = ['Missing', 'Partial', 'Clear'] as const
const NOT_RETAINED = 'Reason is not retained in history.'

export type QualityRow = { key: QualityDimension; name: string; word: string; reason: string; dispute: boolean; note: string }
export type QualityView = { title: string | null; hint: string | null; rows: QualityRow[] }
/** The answers to the disputes of one analysis, kept while the window is open (PRG-05). */
export type Disputes = Partial<Record<QualityDimension, { accepted: boolean; after: number }>>

/** The same view for the document and the chat panel; null when the analysis has no request quality (RQ-03). */
export function qualityView(analysis: Analysis, panel: { task?: string; disputes?: Disputes } = {}): QualityView | null {
  const quality = analysis.profile.request_quality
  if (!quality) return null
  const summary = analysis.request_quality_summary
  const hint = analysis.educator_hint
  const rows: QualityView['rows'] = []
  for (const name of Object.keys(DIMENSION_LABELS) as QualityDimension[]) {
    const item = quality[name]
    if (!item) continue
    const answer = panel.disputes?.[name]
    const score = answer ? answer.after : item.score
    // The backend caps some parts for this request (short, or asking for marks): no dispute can go above.
    const ceiling = summary?.ceilings?.[name] ?? 2
    const low = item.score !== null && item.score < 2
    const capped = low && (item.score as number) >= ceiling
    let note = ''
    if (answer) note = answer.accepted ? `Dispute accepted: now ${QUALITY_WORD[answer.after]?.toLowerCase()}.` : 'Dispute not accepted: the passage does not show more than this.'
    // Only the marks guard caps the objective, so a capped objective means the request asks for marks.
    else if (capped) note = summary?.ceilings?.objective === 1 ? 'This request asks for a score, so it cannot be clear here.' : 'This request is too short to be clear here: add detail and analyse again.'
    rows.push({
      key: name,
      name: DIMENSION_LABELS[name],
      word: score === null ? 'Not needed' : QUALITY_WORD[score] ?? String(score),
      reason: item.reason === NOT_RETAINED ? '' : item.reason,
      // Only while the analysed request is still here: the backend compares it with what it analysed.
      dispute: Boolean(panel.task) && low && !capped && !answer,
      note,
    })
  }
  return {
    title: summary ? `${summary.clear} of ${summary.applicable} clear` : null,
    hint: hint ? `You often leave out ${DIMENSION_LABELS[hint.dimension].toLowerCase()} (${hint.hits} of your last ${hint.window} tasks), and this message does too. Add it before you send?` : null,
    rows,
  }
}

function requestQualitySection(analysis: Analysis): string[] {
  const view = qualityView(analysis)
  if (!view) return []
  const out = ['## How you described it', '']
  if (view.title) out.push(`**${view.title}**`, '')
  if (view.hint) out.push(`> ${view.hint} You can dismiss this hint in the web app.`, '')
  out.push('| Part | How clear | Why |', '| --- | --- | --- |')
  for (const row of view.rows) out.push(`| ${row.name} | ${row.word} | ${cell(row.reason)} |`)
  out.push('')
  return out
}

export function renderAnalysis(analysis: Analysis, extra: { task?: string; source?: string; truncated?: boolean; at?: string } = {}): string {
  const model = analysis.recommendation
  const out: string[] = []
  out.push(`# AdaptAI · ${summaryLine(analysis)}`)
  out.push('')
  out.push(`_Assessed by ${assessedBy(analysis)}${extra.at ? ` at ${extra.at}` : ''}.${extra.source ? ` Source: ${extra.source}.` : ''}${extra.truncated ? ' The text was cut to 8000 characters.' : ''}_`)
  out.push('')
  if (analysis.mode === 'demonstration') out.push('> **Demonstration mode.** No model assessed this task; the profile below is a fixed example.', '')
  if (analysis.recommendation_provisional) out.push('> **Provisional.** Some needs are undetermined or the evidence is weak, so the recommendation may change once the task is clearer.', '')
  out.push('## Recommended model', '')
  out.push(`**${modelName(model)}**${model.status ? ` · ${bestState(model.status)}` : ''}`, '')
  if (model.status) out.push(plainSummary(analysis), '')
  const facts = [price(model), model.levels_from ? `levels from ${model.levels_from}` : '', model.calibrated ? 'calibrated by the team' : 'not calibrated', model.illustrative ? 'illustrative catalogue entry, not a real model' : ''].filter(Boolean)
  out.push(facts.join(' · '), '')
  const coverage = coverageTable(model.coverage ?? [])
  if (coverage) out.push(coverage, '')
  out.push('## Why', '', analysis.rationale, '')
  for (const note of analysis.notes ?? []) out.push(`- ${note}`)
  for (const warning of analysis.warnings) out.push(`- **Warning:** ${warning}`)
  if ((analysis.notes?.length ?? 0) + analysis.warnings.length) out.push('')
  const needs = needsTable(analysis)
  if (needs) {
    out.push('## What the task needs', '', needs, '')
    const bits = [analysis.needs?.modalities?.length ? `modalities: ${analysis.needs.modalities.join(', ')}` : '', analysis.needs ? `about ${analysis.needs.length_tokens} tokens long` : '', analysis.needs?.ambiguous ? 'ambiguous: see the questions below' : '']
    out.push(bits.filter(Boolean).join(' · '), '')
  }
  const alternatives = alternativesTable(analysis.alternatives, model)
  if (alternatives) out.push('## Alternatives', '', alternatives, '')
  if (analysis.suggestion) {
    out.push('## Also on OpenRouter', '', `**${modelName(analysis.suggestion)}**: ${analysis.suggestion_reason ?? ''} (${price(analysis.suggestion)}${analysis.suggestion.levels_from ? `, levels from ${analysis.suggestion.levels_from}` : ''})`, '')
  }
  if (analysis.clarification_questions.length) out.push('## Questions that would sharpen the result', '', ...analysis.clarification_questions.map(item => `- ${item}`), '')
  if (analysis.tips.length || analysis.guidance.length) {
    out.push('## Improve your request', '')
    for (const tip of analysis.tips) out.push(`- **${tip.dimension ? DIMENSION_LABEL[tip.dimension] ?? tip.dimension : 'General'}:** ${tip.text}`)
    for (const line of analysis.guidance) out.push(`- ${line}`)
    out.push('')
  }
  if (analysis.changes?.length) {
    out.push('## Changes since the previous analysis', '')
    for (const change of analysis.changes) out.push(`- ${DIMENSION_LABEL[change.dimension] ?? change.dimension}: ${JSON.stringify(change.before)} → ${JSON.stringify(change.after)}`)
    out.push('')
  }
  out.push(...requestQualitySection(analysis))
  out.push('## Task profile', '', profileTable(analysis), '', analysis.profile.explanation, '')
  out.push(`Completeness: ${analysis.completeness ?? 'n/a'}/100 · profile ${analysis.profile_version} · policy ${analysis.policy_version} · catalogue ${analysis.catalogue_version}${analysis.rubric_version ? ` · rubric ${analysis.rubric_version}` : ''}. Levels are uncalibrated unless marked calibrated.`)
  return out.join('\n') + '\n'
}

/** One paragraph for the clipboard or a message. */
export function textSummary(analysis: Analysis): string {
  const model = analysis.recommendation
  const lines = [`AdaptAI recommends: ${summaryLine(analysis)} (${price(model)})`, '', analysis.rationale, '', `Assessed by ${assessedBy(analysis)}.`]
  if (analysis.alternatives.length) lines.push('', `Alternatives: ${analysis.alternatives.map(modelName).join(', ')}`)
  for (const warning of analysis.warnings) lines.push(`! ${warning}`)
  return lines.join('\n')
}
