import { join } from 'node:path'
import { and, desc, eq, gt, inArray, isNotNull, isNull, lte, ne, or } from 'drizzle-orm'
import { z } from 'zod'
import {
  activeRunStatuses,
  askOptions,
  changesReport,
  draftReply,
  qaReport,
  reviewReport,
  runEventKind,
  type Ask,
  type BoardRun,
  type BoardStage,
  type BoardTab,
  type ChangesReport,
  type DraftReply,
  type Finding,
  type FindingPatch,
  type QaReport,
  type ReviewReport,
  type Run,
  type RunEvent,
  type RunEventKind,
  type RunStatus,
  type Stage,
  withoutAiSignature,
} from '@shared/domain'
import { redact, redactText } from '../agents/redact'
import type { SessionTotals } from '../agents/types'
import {
  agentUsage,
  asks,
  findings,
  linearIssues,
  postGates,
  prs,
  runEvents,
  runs,
} from '../db/schema'
import { titleKey } from './anchors'
import type { Ctx } from './context'
import { issuesByRun } from './linear'
import { reviewDirection, type LoopFacts } from './pr-stage'

type RunRow = typeof runs.$inferSelect
type AskRow = typeof asks.$inferSelect

const reviewStages = new Set<Stage>(['review', 're-review'])
const pushingStages = new Set<Stage>(['address', 'resolve-conflicts'])

function parse<T>(schema: z.ZodType<T>, json: string | null, fallback: T): T {
  if (!json) return fallback
  try {
    return schema.parse(JSON.parse(json))
  } catch {
    return fallback
  }
}

function toAsk(row: AskRow): Ask {
  const schema = parse(askOptions, row.schemaJson, {})
  return {
    id: row.id,
    runId: row.runId,
    prompt: row.prompt,
    options: schema.options ?? [],
    placeholder: schema.placeholder ?? null,
    answer: parse(z.string(), row.answerJson, null as string | null),
    createdAt: row.createdAt,
    answeredAt: row.answeredAt,
  }
}

export function pendingAsk(ctx: Ctx, runId: number) {
  const row = ctx.db
    .select()
    .from(asks)
    .where(and(eq(asks.runId, runId), isNull(asks.answeredAt)))
    .orderBy(desc(asks.id))
    .get()
  return row ? toAsk(row) : null
}

export function latestAsk(ctx: Ctx, runId: number) {
  const row = ctx.db.select().from(asks).where(eq(asks.runId, runId)).orderBy(desc(asks.id)).get()
  return row ? toAsk(row) : null
}

function findingsById(ctx: Ctx, ids: number[]) {
  if (ids.length === 0) return []
  return ctx.db
    .select({
      id: findings.id,
      path: findings.anchorPath,
      line: findings.anchorLine,
      title: findings.title,
    })
    .from(findings)
    .where(inArray(findings.id, ids))
    .orderBy(findings.id)
    .all()
}

export function bodyFindings(ctx: Ctx, prId: number): Finding[] {
  return ctx.db
    .select({ finding: findings })
    .from(findings)
    .innerJoin(runs, eq(runs.id, findings.runId))
    .innerJoin(postGates, eq(postGates.runId, runs.id))
    .where(
      and(
        eq(findings.prId, prId),
        inArray(runs.stage, [...reviewStages]),
        inArray(findings.status, openFindingStatuses),
        isNotNull(postGates.ghReviewId),
        eq(findings.ghCommentId, postGates.ghReviewId),
      ),
    )
    .orderBy(findings.id)
    .all()
    .map(({ finding }) => toFinding(finding))
}

type RunGate = Run['gate']

function gatesFor(ctx: Ctx, runIds: number[]) {
  const gates = new Map<number, NonNullable<RunGate>>()
  if (runIds.length === 0) return gates
  const rows = ctx.db
    .select({
      runId: postGates.runId,
      postedAt: postGates.postedAt,
      skippedAt: postGates.skippedAt,
      mode: postGates.mode,
    })
    .from(postGates)
    .where(inArray(postGates.runId, runIds))
    .all()
  for (const { runId, ...gate } of rows) gates.set(runId, gate)
  return gates
}

function toRuns(ctx: Ctx, rows: RunRow[]) {
  const ids = rows.map((row) => row.id)
  const gates = gatesFor(ctx, ids)
  const issues = issuesByRun(ctx, ids)
  return rows.map((row) => toRun(ctx, row, gates.get(row.id) ?? null, issues.get(row.id) ?? []))
}

function toRun(
  ctx: Ctx,
  row: RunRow,
  gate: RunGate = gatesFor(ctx, [row.id]).get(row.id) ?? null,
  issues: Run['issues'] = issuesByRun(ctx, [row.id]).get(row.id) ?? [],
): Run {
  return {
    id: row.id,
    prId: row.prId,
    stage: row.stage as Stage,
    skillName: row.skillName,
    agent: row.agent as Run['agent'],
    model: row.model,
    status: row.status,
    progress: row.progress,
    sessionId: row.sessionId,
    worktreePath: row.worktreePath,
    reviewedHeadOid: row.reviewedHeadOid,
    report: parse(reviewReport, row.reportJson, null as ReviewReport | null),
    qa: parse(qaReport, row.qaJson, null as QaReport | null),
    changes: parse(changesReport, row.changesJson, null as ChangesReport | null),
    replies: parse(z.array(draftReply), row.repliesJson, [] as DraftReply[]),
    threadIds: parse(z.array(z.string()), row.threadsJson, [] as string[]),
    bodyFindings: findingsById(ctx, parse(z.array(z.number()), row.findingsJson, [] as number[])),
    createdAt: row.createdAt,
    startedAt: row.startedAt,
    endedAt: row.endedAt,
    dismissedAt: row.dismissedAt,
    tokensIn: row.tokensIn,
    tokensOut: row.tokensOut,
    costUsd: row.costUsd,
    error: row.error,
    ask: row.status === 'needs_you' ? pendingAsk(ctx, row.id) : null,
    gate,
    issues,
  }
}

export function createRun(
  ctx: Ctx,
  input: {
    prId: number
    stage: Stage
    skillId: number | null
    skillName: string | null
    agent: string
    model: string
    threadIds?: string[]
  },
) {
  const { threadIds, ...values } = input
  const row = ctx.db
    .insert(runs)
    .values({
      ...values,
      threadsJson: threadIds ? JSON.stringify(threadIds) : null,
      status: 'queued',
      createdAt: Date.now(),
    })
    .returning()
    .get()
  return toRun(ctx, row)
}

export function getRunRow(ctx: Ctx, id: number) {
  const row = ctx.db.select().from(runs).where(eq(runs.id, id)).get()
  if (!row) throw new Error(`Run ${id} not found`)
  return row
}

export function getRun(ctx: Ctx, id: number) {
  return toRun(ctx, getRunRow(ctx, id))
}

export function updateRun(ctx: Ctx, id: number, set: Partial<Omit<RunRow, 'id'>>) {
  const clean = { ...set }
  if (clean.error) clean.error = redactText(clean.error)
  if (clean.progress) clean.progress = redactText(clean.progress)
  ctx.db.update(runs).set(clean).where(eq(runs.id, id)).run()
  return getRun(ctx, id)
}

export function recordUsage(
  ctx: Ctx,
  id: number,
  totals: SessionTotals,
  resumed: boolean,
  now = Date.now(),
) {
  const row = getRunRow(ctx, id)
  const merge = (before: number, after: number) =>
    resumed ? Math.max(before, after) : before + after
  const next = {
    tokensIn: merge(row.tokensIn, totals.tokensIn),
    tokensOut: merge(row.tokensOut, totals.tokensOut),
    costUsd: merge(row.costUsd, totals.costUsd),
  }
  const spent = {
    tokensIn: next.tokensIn - row.tokensIn,
    tokensOut: next.tokensOut - row.tokensOut,
    costUsd: next.costUsd - row.costUsd,
  }
  const pr = ctx.db.select({ repoId: prs.repoId }).from(prs).where(eq(prs.id, row.prId)).get()
  if (pr && (spent.tokensIn > 0 || spent.tokensOut > 0 || spent.costUsd > 0)) {
    ctx.db
      .insert(agentUsage)
      .values({
        repoId: pr.repoId,
        runId: id,
        stage: row.stage,
        model: row.model,
        at: now,
        ...spent,
      })
      .run()
  }
  return updateRun(ctx, id, next)
}

export function listRunsForPr(ctx: Ctx, prId: number) {
  return toRuns(
    ctx,
    ctx.db.select().from(runs).where(eq(runs.prId, prId)).orderBy(desc(runs.id)).all(),
  )
}

export function listRuns(ctx: Ctx, statuses?: readonly RunStatus[]) {
  const query = ctx.db.select().from(runs)
  const rows = statuses
    ? query
        .where(inArray(runs.status, [...statuses]))
        .orderBy(desc(runs.id))
        .all()
    : query.orderBy(desc(runs.id)).limit(200).all()
  return toRuns(ctx, rows)
}

export function activeRunFor(ctx: Ctx, prId: number) {
  return (
    ctx.db
      .select()
      .from(runs)
      .where(and(eq(runs.prId, prId), inArray(runs.status, [...activeRunStatuses])))
      .get() ?? null
  )
}

export function addEvent(
  ctx: Ctx,
  runId: number,
  kind: RunEventKind,
  payload: Record<string, unknown>,
): RunEvent {
  const clean = redact(payload)
  const row = ctx.db
    .insert(runEvents)
    .values({ runId, ts: Date.now(), kind, payloadJson: JSON.stringify(clean) })
    .returning()
    .get()
  return { id: row.id, runId, ts: row.ts, kind, payload: clean }
}

export function listEvents(ctx: Ctx, runId: number, afterId = 0): RunEvent[] {
  return ctx.db
    .select()
    .from(runEvents)
    .where(and(eq(runEvents.runId, runId), gt(runEvents.id, afterId)))
    .orderBy(runEvents.id)
    .all()
    .map((row) => ({
      id: row.id,
      runId: row.runId,
      ts: row.ts,
      kind: runEventKind.catch('note').parse(row.kind),
      payload: parse(z.record(z.string(), z.unknown()), row.payloadJson, {}),
    }))
}

export type NewFinding = {
  path: string
  line: number | null
  side: 'LEFT' | 'RIGHT'
  severity: 'blocking' | 'nit' | 'refactor'
  nitDecision?: 'address' | 'followup' | 'skip'
  title: string
  body: string
  suggestion?: string
  priorFindingId?: number
  hunkHash?: string
}

export function saveReview(
  ctx: Ctx,
  runId: number,
  report: ReviewReport,
  items: NewFinding[],
): Run {
  const row = getRunRow(ctx, runId)
  ctx.db.transaction((tx) => {
    const linked = tx
      .select({ issueId: linearIssues.id, path: findings.anchorPath, title: findings.title })
      .from(linearIssues)
      .innerJoin(findings, eq(findings.id, linearIssues.findingId))
      .where(eq(findings.runId, runId))
      .all()
    tx.delete(findings).where(eq(findings.runId, runId)).run()
    for (const item of items) {
      const title = redactText(item.title)
      const findingId = tx
        .insert(findings)
        .values({
          prId: row.prId,
          runId,
          anchorPath: item.path,
          anchorLine: item.line,
          side: item.side,
          severity: item.severity,
          nitDecision: item.nitDecision ?? null,
          title,
          body: redactText(item.body),
          suggestion: item.suggestion === undefined ? null : redactText(item.suggestion),
          priorFindingId: item.priorFindingId ?? null,
          hunkHash: item.hunkHash ?? null,
        })
        .returning({ id: findings.id })
        .get().id
      const key = titleKey(item.path, title)
      const issue = linked.findIndex((link) => titleKey(link.path, link.title) === key)
      if (issue === -1) continue
      tx.update(linearIssues)
        .set({ findingId })
        .where(eq(linearIssues.id, linked[issue]!.issueId))
        .run()
      linked.splice(issue, 1)
    }
    tx.update(runs)
      .set({ reportJson: JSON.stringify(redact(report)) })
      .where(eq(runs.id, runId))
      .run()
  })
  return getRun(ctx, runId)
}

export const qaScratchDir = (userData: string, runId: number) =>
  join(userData, 'qa', `run-${runId}`)

export function saveQa(ctx: Ctx, runId: number, report: QaReport): Run {
  const clean = { ...report, report: withoutAiSignature(report.report) }
  return updateRun(ctx, runId, { qaJson: JSON.stringify(redact(clean)) })
}

export function setPriorStatus(
  ctx: Ctx,
  prId: number,
  items: { findingId: number; status: Finding['status'] }[],
) {
  let updated = 0
  for (const item of items) {
    updated += ctx.db
      .update(findings)
      .set({ status: item.status })
      .where(and(eq(findings.id, item.findingId), eq(findings.prId, prId)))
      .run().changes
  }
  return updated
}

type FindingRow = typeof findings.$inferSelect

const toFinding = (row: FindingRow): Finding => ({
  id: row.id,
  runId: row.runId,
  path: row.anchorPath,
  line: row.anchorLine,
  side: row.side,
  severity: row.severity,
  nitDecision: row.nitDecision,
  title: row.title,
  body: row.body,
  suggestion: row.suggestion,
  status: row.status,
  included: row.included,
  editedBody: row.editedBody,
  posted: row.ghCommentId !== null,
})

export function updateFinding(ctx: Ctx, patch: FindingPatch): Finding {
  const row = ctx.db.select().from(findings).where(eq(findings.id, patch.id)).get()
  if (!row) throw new Error(`Finding ${patch.id} not found`)
  if (row.ghCommentId) throw new Error('This finding is already posted on GitHub')
  const set: Partial<FindingRow> = {}
  if (patch.included !== undefined) set.included = patch.included
  if (patch.editedBody !== undefined) {
    const text = patch.editedBody?.trim() ?? ''
    set.editedBody = text ? patch.editedBody : null
  }
  if (Object.keys(set).length > 0) {
    ctx.db.update(findings).set(set).where(eq(findings.id, patch.id)).run()
  }
  return toFinding({ ...row, ...set })
}

export function linkFinding(ctx: Ctx, id: number, ghCommentId: string) {
  ctx.db.update(findings).set({ ghCommentId }).where(eq(findings.id, id)).run()
}

export function listFindings(ctx: Ctx, runId: number): Finding[] {
  return ctx.db
    .select()
    .from(findings)
    .where(eq(findings.runId, runId))
    .orderBy(findings.id)
    .all()
    .map(toFinding)
}

const openFindingStatuses: Finding['status'][] = ['open', 'still_open', 'disputed']

export function openReviewFindings(ctx: Ctx, prId: number): Finding[] {
  return ctx.db
    .select({ finding: findings })
    .from(findings)
    .innerJoin(runs, eq(runs.id, findings.runId))
    .where(
      and(
        eq(findings.prId, prId),
        inArray(runs.stage, [...reviewStages]),
        inArray(findings.status, openFindingStatuses),
      ),
    )
    .orderBy(findings.id)
    .all()
    .map(({ finding }) => toFinding(finding))
}

export function lastReviewed(ctx: Ctx, prId: number, exceptRunId: number) {
  const row = ctx.db
    .select({ head: runs.reviewedHeadOid, base: runs.reviewedBaseOid })
    .from(runs)
    .where(
      and(
        eq(runs.prId, prId),
        eq(runs.status, 'done'),
        inArray(runs.stage, [...reviewStages]),
        ne(runs.id, exceptRunId),
      ),
    )
    .orderBy(desc(runs.id))
    .get()
  return { head: row?.head ?? null, base: row?.base ?? null }
}

export type RepeatCheck = NewFinding & { hunkHash: string }

const nearbyLines = 3

export function splitRepeats(ctx: Ctx, prId: number, runId: number, items: RepeatCheck[]) {
  const open = ctx.db
    .select({ finding: findings })
    .from(findings)
    .innerJoin(runs, eq(runs.id, findings.runId))
    .where(
      and(
        eq(findings.prId, prId),
        ne(findings.runId, runId),
        inArray(runs.stage, [...reviewStages]),
        inArray(findings.status, openFindingStatuses),
      ),
    )
    .all()
    .map(({ finding }) => finding)
  const ids = new Set(open.map((item) => item.id))
  const byTitle = Map.groupBy(open, (item) => titleKey(item.anchorPath, item.title))
  const sameSpot = (item: RepeatCheck, prior: (typeof open)[number]) =>
    prior.hunkHash === item.hunkHash ||
    item.line === null ||
    prior.anchorLine === null ||
    Math.abs(prior.anchorLine - item.line) <= nearbyLines
  const kept: RepeatCheck[] = []
  const repeats: { title: string; findingId: number }[] = []
  for (const item of items) {
    const match =
      item.priorFindingId !== undefined && ids.has(item.priorFindingId)
        ? item.priorFindingId
        : byTitle.get(titleKey(item.path, item.title))?.find((prior) => sameSpot(item, prior))?.id
    if (match === undefined) kept.push(item)
    else repeats.push({ title: item.title, findingId: match })
  }
  return { kept, repeats }
}

export function createAsk(
  ctx: Ctx,
  runId: number,
  input: { prompt: string; options?: string[]; placeholder?: string },
) {
  const row = ctx.db
    .insert(asks)
    .values({
      runId,
      prompt: redactText(input.prompt),
      schemaJson: JSON.stringify(
        redact({ options: input.options, placeholder: input.placeholder }),
      ),
      createdAt: Date.now(),
    })
    .returning()
    .get()
  return toAsk(row)
}

export function closePendingAsks(ctx: Ctx, runId: number) {
  return ctx.db
    .update(asks)
    .set({ answeredAt: Date.now() })
    .where(and(eq(asks.runId, runId), isNull(asks.answeredAt)))
    .run().changes
}

export function answerAsk(ctx: Ctx, askId: number, answer: string) {
  const row = ctx.db.select().from(asks).where(eq(asks.id, askId)).get()
  if (!row) throw new Error(`Question ${askId} not found`)
  if (row.answeredAt) throw new Error('This question was already answered')
  ctx.db
    .update(asks)
    .set({ answerJson: JSON.stringify(answer), answeredAt: Date.now() })
    .where(eq(asks.id, askId))
    .run()
  return toAsk({ ...row, answerJson: JSON.stringify(answer), answeredAt: Date.now() })
}

export function runStage(
  tab: BoardTab,
  run: Pick<BoardRun, 'stage' | 'status'> & { endedAt: number | null; gateClosed?: boolean },
  pr: { state: string; myReviewAt: number | null },
): BoardStage | null {
  if (run.status === 'needs_you') return 'needs-you'
  const active = run.status === 'queued' || run.status === 'preparing' || run.status === 'running'
  if (!active && (pr.state !== 'OPEN' || run.gateClosed)) return null
  if (reviewStages.has(run.stage)) {
    if (active) return 'reviewing'
    if (run.status === 'done' && (pr.myReviewAt ?? 0) < (run.endedAt ?? 0)) return 'reviewing'
  }
  if (tab === 'mine' && pushingStages.has(run.stage)) {
    if (active) return 'addressing'
    if (run.status === 'done') return 'addressing'
  }
  return null
}

export type BoardRunInfo = Omit<BoardRun, 'stale'> & {
  endedAt: number | null
  reviewedHeadOid: string | null
  gateClosed: boolean
}

export type PrRuns = {
  latest: BoardRunInfo
  active: BoardRunInfo | null
  reviewed: BoardRunInfo | null
  addressed: BoardRunInfo | null
}

export function isStaleVerdict(
  run: Pick<BoardRunInfo, 'stage' | 'status' | 'reviewedHeadOid'>,
  headOid: string | null,
) {
  return (
    (reviewStages.has(run.stage) || run.stage === 'qa') &&
    run.status === 'done' &&
    !!run.reviewedHeadOid &&
    !!headOid &&
    run.reviewedHeadOid !== headOid
  )
}

const isActive = (status: RunStatus) => activeRunStatuses.includes(status)

const boardColumns = {
  id: runs.id,
  prId: runs.prId,
  stage: runs.stage,
  status: runs.status,
  progress: runs.progress,
  error: runs.error,
  endedAt: runs.endedAt,
  reviewedHeadOid: runs.reviewedHeadOid,
}

export function latestBoardRuns(ctx: Ctx, onlyPrId?: number) {
  const undismissed = isNull(runs.dismissedAt)
  const rows = ctx.db
    .select(boardColumns)
    .from(runs)
    .where(onlyPrId === undefined ? undismissed : and(undismissed, eq(runs.prId, onlyPrId)))
    .orderBy(desc(runs.id))
    .all()
  type Row = (typeof rows)[number]
  type Picked = { latest: Row; active?: Row; reviewed?: Row; addressed?: Row }
  const picked = new Map<number, Picked>()
  for (const row of rows) {
    const entry = picked.get(row.prId) ?? { latest: row }
    entry.active ??= isActive(row.status) ? row : undefined
    entry.reviewed ??=
      row.status === 'done' && reviewStages.has(row.stage as Stage) ? row : undefined
    entry.addressed ??=
      row.status === 'done' && pushingStages.has(row.stage as Stage) ? row : undefined
    picked.set(row.prId, entry)
  }
  const used = new Set<number>()
  for (const entry of picked.values()) {
    for (const row of [entry.latest, entry.active, entry.reviewed, entry.addressed]) {
      if (row) used.add(row.id)
    }
  }
  const counts = new Map<number, number>()
  const verdicts = new Map<number, ReviewReport['verdict']>()
  const qaResults = new Map<number, QaReport['result']>()
  const closed = new Set<number>()
  if (used.size > 0) {
    for (const item of ctx.db
      .select({ runId: postGates.runId })
      .from(postGates)
      .where(
        and(
          inArray(postGates.runId, [...used]),
          or(isNotNull(postGates.postedAt), isNotNull(postGates.skippedAt)),
        ),
      )
      .all()) {
      closed.add(item.runId)
    }
    for (const item of ctx.db
      .select({ runId: findings.runId })
      .from(findings)
      .where(inArray(findings.runId, [...used]))
      .all()) {
      counts.set(item.runId, (counts.get(item.runId) ?? 0) + 1)
    }
    for (const item of ctx.db
      .select({ id: runs.id, reportJson: runs.reportJson, qaJson: runs.qaJson })
      .from(runs)
      .where(inArray(runs.id, [...used]))
      .all()) {
      const verdict = parse(reviewReport, item.reportJson, null as ReviewReport | null)?.verdict
      if (verdict) verdicts.set(item.id, verdict)
      const qa = parse(qaReport, item.qaJson, null as QaReport | null)?.result
      if (qa) qaResults.set(item.id, qa)
    }
  }
  const info = (row: Row | undefined): BoardRunInfo | null =>
    row
      ? {
          id: row.id,
          stage: row.stage as Stage,
          status: row.status,
          progress: row.progress,
          error: row.error,
          verdict: verdicts.get(row.id) ?? null,
          qaResult: qaResults.get(row.id) ?? null,
          findings: counts.get(row.id) ?? 0,
          ask: row.status === 'needs_you' ? pendingAsk(ctx, row.id) : null,
          endedAt: row.endedAt,
          reviewedHeadOid: row.reviewedHeadOid,
          gateClosed: closed.has(row.id),
        }
      : null
  const result = new Map<number, PrRuns>()
  for (const [prId, entry] of picked) {
    result.set(prId, {
      latest: info(entry.latest)!,
      active: info(entry.active),
      reviewed: info(entry.reviewed),
      addressed: info(entry.addressed),
    })
  }
  return result
}

export function boardRunFor(
  tab: BoardTab,
  set: PrRuns,
  pr: { state: string; myReviewAt: number | null },
): { run: BoardRunInfo; stage: BoardStage | null } {
  const activeStage = set.active ? runStage(tab, set.active, pr) : null
  const candidates = [set.reviewed, tab === 'mine' ? set.addressed : null]
    .filter((item): item is BoardRunInfo => item !== null)
    .sort((a, b) => b.id - a.id)
  const done = candidates.find((item) => runStage(tab, item, pr) !== null) ?? null
  const doneStage = done ? runStage(tab, done, pr) : null
  return {
    stage: activeStage ?? doneStage,
    run: set.active ?? (doneStage && done ? done : set.latest),
  }
}

const finishedStatuses: RunStatus[] = ['done', 'failed', 'cancelled']

const runGroups: Stage[][] = [
  ['review', 're-review'],
  ['address'],
  ['resolve-conflicts'],
  ['qa'],
  ['test-plan'],
  ['draft-replies'],
]

export function dismissRunsForPr(ctx: Ctx, prId: number) {
  ctx.db
    .update(runs)
    .set({ dismissedAt: Date.now() })
    .where(
      and(eq(runs.prId, prId), isNull(runs.dismissedAt), inArray(runs.status, finishedStatuses)),
    )
    .run()
}

export function dismissRun(ctx: Ctx, runId: number) {
  const run = getRunRow(ctx, runId)
  const group =
    run.status === 'done'
      ? runGroups.find((stages) => stages.includes(run.stage as Stage))
      : undefined
  return ctx.db
    .update(runs)
    .set({ dismissedAt: Date.now() })
    .where(
      and(
        eq(runs.prId, run.prId),
        isNull(runs.dismissedAt),
        inArray(runs.status, finishedStatuses),
        lte(runs.id, runId),
        or(
          eq(runs.id, runId),
          group ? inArray(runs.stage, group) : undefined,
          inArray(runs.status, ['failed', 'cancelled']),
        ),
      ),
    )
    .returning({ id: runs.id })
    .all()
    .map((row) => row.id)
}

export function keepsPrTracked(ctx: Ctx, prId: number) {
  const row = ctx.db
    .select({ id: runs.id })
    .from(runs)
    .where(and(eq(runs.prId, prId), isNull(runs.dismissedAt)))
    .get()
  return row !== undefined
}

export function saveChanges(ctx: Ctx, runId: number, changes: ChangesReport) {
  return updateRun(ctx, runId, { changesJson: JSON.stringify(redact(changes)) })
}

export function saveReplies(ctx: Ctx, runId: number, replies: DraftReply[]) {
  const existing = getRun(ctx, runId).replies
  const merged = new Map(existing.map((reply) => [reply.threadId, reply]))
  for (const reply of replies)
    merged.set(reply.threadId, { ...reply, body: withoutAiSignature(reply.body) })
  return updateRun(ctx, runId, { repliesJson: JSON.stringify(redact([...merged.values()])) })
}

export function reviewedPrIds(ctx: Ctx, onlyPrId?: number) {
  const reviewed = and(eq(runs.status, 'done'), inArray(runs.stage, [...reviewStages]))
  return new Set(
    ctx.db
      .selectDistinct({ prId: runs.prId })
      .from(runs)
      .where(onlyPrId === undefined ? reviewed : and(reviewed, eq(runs.prId, onlyPrId)))
      .all()
      .map((row) => row.prId),
  )
}

export function latestLoops(ctx: Ctx, onlyPrId?: number) {
  const closed = and(
    or(
      inArray(postGates.kind, ['review', 'address']),
      and(eq(postGates.kind, 'replies'), ne(prs.myRole, 'reviewer')),
    ),
    or(isNotNull(postGates.postedAt), isNotNull(postGates.skippedAt)),
  )
  const rows = ctx.db
    .select({
      prId: runs.prId,
      kind: postGates.kind,
      mode: postGates.mode,
      event: postGates.event,
      postedAt: postGates.postedAt,
      skippedAt: postGates.skippedAt,
      reportJson: runs.reportJson,
      reviewedHeadOid: runs.reviewedHeadOid,
      postedHeadOid: postGates.postedHeadOid,
    })
    .from(postGates)
    .innerJoin(runs, eq(runs.id, postGates.runId))
    .innerJoin(prs, eq(prs.id, runs.prId))
    .where(onlyPrId === undefined ? closed : and(closed, eq(runs.prId, onlyPrId)))
    .all()
  const latest = new Map<number, (typeof rows)[number]>()
  const closedAt = (row: (typeof rows)[number]) => Math.max(row.postedAt ?? 0, row.skippedAt ?? 0)
  for (const row of rows) {
    const current = latest.get(row.prId)
    if (!current || closedAt(row) > closedAt(current)) latest.set(row.prId, row)
  }
  const merges = baseMergePushes(ctx, onlyPrId)
  const result = new Map<number, LoopFacts>()
  for (const [prId, row] of latest) {
    const verdict = parse(reviewReport, row.reportJson, null as ReviewReport | null)?.verdict
    const direction = reviewDirection(row.mode, row.event, verdict)
    const since = closedAt(row)
    const carry = (oid: string | null) => {
      let head = oid
      for (const merge of merges) {
        if (merge.prId === prId && merge.postedAt > since && head && merge.from === head) {
          head = merge.to
        }
      }
      return head
    }
    result.set(prId, {
      kind: row.kind === 'review' ? 'review' : 'handback',
      goes: direction.goes,
      approvedOnGithub: direction.approvedOnGithub && row.postedAt !== null,
      reviewedHeadOid: carry(row.reviewedHeadOid),
      postedHeadOid: carry(row.postedHeadOid),
      closedAt: since,
    })
  }
  return result
}

function baseMergePushes(ctx: Ctx, onlyPrId?: number) {
  const pushed = and(eq(postGates.kind, 'conflicts'), isNotNull(postGates.postedAt))
  return ctx.db
    .select({
      prId: runs.prId,
      from: runs.reviewedHeadOid,
      to: postGates.postedHeadOid,
      postedAt: postGates.postedAt,
    })
    .from(postGates)
    .innerJoin(runs, eq(runs.id, postGates.runId))
    .where(onlyPrId === undefined ? pushed : and(pushed, eq(runs.prId, onlyPrId)))
    .orderBy(postGates.postedAt)
    .all()
    .flatMap((row) =>
      row.from && row.to && row.postedAt !== null
        ? [{ prId: row.prId, from: row.from, to: row.to, postedAt: row.postedAt }]
        : [],
    )
}
