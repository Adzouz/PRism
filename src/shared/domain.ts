import { z } from 'zod'

export const skillStages = [
  'review',
  're-review',
  'qa',
  'test-plan',
  'address',
  'draft-replies',
] as const
export type SkillStage = (typeof skillStages)[number]
export const stages = [...skillStages, 'resolve-conflicts'] as const
export const stage = z.enum(stages)
export type Stage = z.infer<typeof stage>

export const isSkillStage = (value: Stage): value is SkillStage =>
  (skillStages as readonly Stage[]).includes(value)

export const stageLabels: Record<Stage, string> = {
  review: 'Review',
  're-review': 'Re-review',
  qa: 'QA test',
  'test-plan': 'Test plan',
  address: 'Address comments',
  'draft-replies': 'Draft replies',
  'resolve-conflicts': 'Resolve conflicts',
}

export const agentIds = ['claude', 'codex', 'gemini', 'cursor-agent'] as const
export const agentId = z.enum(agentIds)
export type AgentId = z.infer<typeof agentId>

export const githubStatus = z.object({
  installed: z.boolean(),
  loggedIn: z.boolean(),
  login: z.string().nullable(),
  scopes: z.array(z.string()),
  missingScopes: z.array(z.string()),
  error: z.string().nullable(),
})
export type GithubStatus = z.infer<typeof githubStatus>

export const agentStatus = z.object({
  id: agentId,
  installed: z.boolean(),
  path: z.string().nullable(),
  version: z.string().nullable(),
  loggedIn: z.boolean().nullable(),
  detail: z.string().nullable(),
})
export type AgentStatus = z.infer<typeof agentStatus>

export const agentConfig = z.object({ agent: agentId, model: z.string() })
export type AgentConfig = z.infer<typeof agentConfig>

export function parseRepoInput(value: string): string | null {
  const text = value.trim()
  const match =
    /^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[/?#].*)?$/i.exec(
      text,
    ) ??
    /^git@github\.com:([\w.-]+)\/([\w.-]+?)(?:\.git)?$/i.exec(text) ??
    /^([\w.-]+)\/([\w.-]+)$/.exec(text)
  return match ? `${match[1]}/${match[2]}` : null
}

export const githubRepoSummary = z.object({
  fullName: z.string(),
  description: z.string().nullable(),
  private: z.boolean(),
  pushedAt: z.string().nullable(),
})
export type GithubRepoSummary = z.infer<typeof githubRepoSummary>

export const agentNames: Record<AgentId, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  gemini: 'Gemini CLI',
  'cursor-agent': 'Cursor Agent',
}

export const agentCommands: Record<AgentId, { install: string; login: string }> = {
  claude: { install: 'curl -fsSL https://claude.ai/install.sh | bash', login: 'claude auth login' },
  codex: { install: 'npm install -g @openai/codex', login: 'codex login' },
  gemini: { install: 'npm install -g @google/gemini-cli', login: 'gemini' },
  'cursor-agent': {
    install: 'curl https://cursor.com/install -fsS | bash',
    login: 'cursor-agent login',
  },
}

export const agentModels: Partial<Record<AgentId, { id: string; label: string }[]>> = {
  claude: [
    { id: 'claude-opus-5-5', label: 'Opus 5.5' },
    { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
    { id: 'claude-haiku-5-5', label: 'Haiku 5.5' },
    { id: 'claude-fable-5-1', label: 'Fable 5.1' },
  ],
}

export const postMode = z.enum(['submit', 'draft'])
export type PostMode = z.infer<typeof postMode>

export const postModeLabels: Record<PostMode, string> = {
  submit: 'Submit now',
  draft: 'Stage as pending draft',
}

export const repo = z.object({
  id: z.number(),
  owner: z.string(),
  name: z.string(),
  localPath: z.string().nullable(),
  worktreeRoot: z.string().nullable(),
  skillSourceId: z.number().nullable(),
  autoRun: z.boolean(),
  mirador: z.boolean(),
  ignoredChecks: z.array(z.string()),
  qaLabels: z.array(z.string()),
  postMode: postMode.nullable(),
  linearTeamId: z.string().nullable(),
  linearLabelIds: z.array(z.string()),
})
export type Repo = z.infer<typeof repo>

export const repoOptions = z.object({
  autoRun: z.boolean(),
  mirador: z.boolean(),
  ignoredChecks: z.array(z.string()),
  qaLabels: z.array(z.string()),
})

export const manifest = z.object({
  name: z.string().optional(),
  setup: z.array(z.string()).optional(),
  health: z.string().optional(),
  identities: z
    .object({
      list: z.string(),
      current: z.object({ file: z.string(), jsonPath: z.string() }).optional(),
    })
    .optional(),
  skillRoots: z.array(z.string()).optional(),
  import: z.string().optional(),
  stageHints: z.partialRecord(stage, z.array(z.string())).optional(),
})
export type Manifest = z.infer<typeof manifest>

export const sourceKind = z.enum(['git', 'local', 'builtin'])
export type SourceKind = z.infer<typeof sourceKind>

export const skillSource = z.object({
  id: z.number(),
  kind: sourceKind,
  name: z.string(),
  urlOrPath: z.string(),
  localPath: z.string().nullable(),
  manifest: manifest.nullable(),
  manifestError: z.string().nullable(),
  identity: z.string().nullable(),
  identities: z.array(z.string()),
  needsSetup: z.boolean(),
  lastSyncedAt: z.number().nullable(),
})
export type SkillSource = z.infer<typeof skillSource>

export const skillMode = z.enum(['copy', 'link', 'custom', 'linked_file'])
export type SkillMode = z.infer<typeof skillMode>

export const skill = z.object({
  id: z.number(),
  sourceId: z.number().nullable(),
  name: z.string(),
  description: z.string(),
  mode: skillMode,
  path: z.string(),
  contentHash: z.string(),
})
export type Skill = z.infer<typeof skill>

export const scannedSkill = z.object({
  name: z.string(),
  description: z.string(),
  dir: z.string(),
  relDir: z.string(),
  identity: z.string().nullable(),
})
export type ScannedSkill = z.infer<typeof scannedSkill>

export const stageBinding = z.object({
  stage,
  repoId: z.number().nullable(),
  skillId: z.number(),
  validatedAt: z.number().nullable(),
})
export type StageBinding = z.infer<typeof stageBinding>

export const effectiveBinding = z.object({
  stage,
  skill: skill.nullable(),
  sourceName: z.string().nullable(),
  inherited: z.boolean(),
  validated: z.boolean(),
})
export type EffectiveBinding = z.infer<typeof effectiveBinding>

export const configIssue = z.object({
  key: z.string(),
  message: z.string(),
  repoId: z.number().nullable(),
})

export const configStatus = z.object({
  valid: z.boolean(),
  onboarded: z.boolean(),
  issues: z.array(configIssue),
})
export type ConfigStatus = z.infer<typeof configStatus>

export const proposal = z.object({
  stage,
  skillName: z.string().nullable(),
  sourceId: z.number().nullable(),
  relDir: z.string().nullable(),
  reason: z.enum(['hint', 'match', 'builtin', 'none']),
})
export type Proposal = z.infer<typeof proposal>

export const commandResult = z.object({ ok: z.boolean(), output: z.string() })

export const boardTabs = ['reviews', 'mine'] as const
export const boardTab = z.enum(boardTabs)
export type BoardTab = z.infer<typeof boardTab>

export const boardStages = [
  'needs-you',
  'waiting-review',
  'to-review',
  'reviewing',
  'changes-requested',
  'addressing',
  're-review',
  'to-approve',
  'approved',
  'done',
] as const
export const boardStage = z.enum(boardStages)
export type BoardStage = z.infer<typeof boardStage>

export type BoardColumn = {
  stage: BoardStage
  label: string
  needsMe?: boolean
  agent?: boolean
  approve?: boolean
  hideEmpty?: boolean
}

const needsYouColumn: BoardColumn = {
  stage: 'needs-you',
  label: 'Needs you',
  needsMe: true,
  agent: true,
  hideEmpty: true,
}

const loopColumns = (author: boolean): BoardColumn[] => [
  needsYouColumn,
  author
    ? { stage: 'waiting-review', label: 'Waiting review' }
    : { stage: 'to-review', label: 'To review', needsMe: true },
  { stage: 'reviewing', label: 'Reviewing', agent: true },
  author
    ? { stage: 'changes-requested', label: 'Changes requested', needsMe: true }
    : { stage: 'changes-requested', label: 'Waiting on author' },
  ...(author ? [{ stage: 'addressing', label: 'Addressing', agent: true } as const] : []),
  { stage: 're-review', label: 'To re-review', needsMe: true },
  { stage: 'to-approve', label: 'To approve', needsMe: true },
  { stage: 'approved', label: 'Approved', approve: true },
  { stage: 'done', label: 'Done' },
]

export const boardColumns: Record<BoardTab, BoardColumn[]> = {
  reviews: loopColumns(false),
  mine: loopColumns(true),
}

export const prRole = z.enum(['reviewer', 'author', 'takeover'])
export type PrRole = z.infer<typeof prRole>

export const ciState = z.enum(['success', 'failure', 'pending', 'none'])
export type CiState = z.infer<typeof ciState>

export const prLabel = z.object({ name: z.string(), color: z.string() })
export type PrLabel = z.infer<typeof prLabel>

export const runStatuses = [
  'queued',
  'preparing',
  'running',
  'needs_you',
  'done',
  'failed',
  'cancelled',
] as const
export const runStatus = z.enum(runStatuses)
export type RunStatus = z.infer<typeof runStatus>

export const activeRunStatuses: readonly RunStatus[] = [
  'queued',
  'preparing',
  'running',
  'needs_you',
]

export const askOptions = z.object({
  options: z.array(z.string()).optional(),
  placeholder: z.string().optional(),
})

export const ask = z.object({
  id: z.number(),
  runId: z.number(),
  prompt: z.string(),
  options: z.array(z.string()),
  placeholder: z.string().nullable(),
  answer: z.string().nullable(),
  createdAt: z.number(),
  answeredAt: z.number().nullable(),
})
export type Ask = z.infer<typeof ask>

export const severity = z.enum(['blocking', 'nit', 'refactor'])
export const nitDecision = z.enum(['address', 'followup', 'skip'])
export const findingSide = z.enum(['LEFT', 'RIGHT'])
export const findingStatus = z.enum(['open', 'resolved', 'still_open', 'disputed', 'obsolete'])
export const verdict = z.enum(['approve', 'comment', 'request_changes'])

export const verdictLabels: Record<z.infer<typeof verdict>, string> = {
  approve: 'Approve',
  comment: 'Comment',
  request_changes: 'Request changes',
}

export const reportedFinding = z.object({
  path: z.string().min(1),
  line: z.number().int().positive().nullable(),
  side: findingSide.default('RIGHT'),
  severity,
  nitDecision: nitDecision.optional(),
  title: z.string().min(1),
  body: z.string(),
  suggestion: z.string().optional(),
  priorFindingId: z.number().int().optional(),
})

export const dimensionScan = z.object({
  dimension: z.string(),
  status: z.enum(['clean', 'issues', 'skipped']),
  note: z.string().optional(),
})

export const reviewReport = z.object({
  verdict,
  summary: z.string(),
  dimensions: z.array(dimensionScan).default([]),
})
export type ReviewReport = z.infer<typeof reviewReport>

export const threadChange = z.object({
  threadId: z.string(),
  action: z.enum(['fix', 'push_back', 'defer']),
  note: z.string().optional(),
})

export const changesReport = z.object({
  threads: z.array(threadChange),
  filesTouched: z.array(z.string()).default([]),
  checks: z
    .array(z.object({ command: z.string(), ok: z.boolean(), note: z.string().optional() }))
    .default([]),
  summary: z.string().optional(),
})
export type ChangesReport = z.infer<typeof changesReport>

export const draftReply = z.object({ threadId: z.string(), body: z.string() })
export type DraftReply = z.infer<typeof draftReply>

export const qaResult = z.enum(['passed', 'partial', 'failed', 'not_tested'])
export type QaResult = z.infer<typeof qaResult>

export const qaResultLabels: Record<QaResult, string> = {
  passed: 'Tested',
  partial: 'Partially tested',
  failed: 'Failed',
  not_tested: 'Not tested',
}

export const qaReport = z.object({
  result: qaResult,
  summary: z.string(),
  report: z.string(),
})
export type QaReport = z.infer<typeof qaReport>

export const finding = z.object({
  id: z.number(),
  runId: z.number(),
  path: z.string(),
  line: z.number().nullable(),
  side: findingSide,
  severity,
  nitDecision: nitDecision.nullable(),
  title: z.string(),
  body: z.string(),
  suggestion: z.string().nullable(),
  status: findingStatus,
  included: z.boolean(),
  editedBody: z.string().nullable(),
  posted: z.boolean(),
})
export type Finding = z.infer<typeof finding>

export const findingPatch = z.object({
  id: z.number().int().positive(),
  included: z.boolean().optional(),
  editedBody: z.string().nullable().optional(),
})
export type FindingPatch = z.infer<typeof findingPatch>

export const linearPriorities = ['none', 'urgent', 'high', 'medium', 'low'] as const
export const linearPriority = z.enum(linearPriorities)
export type LinearPriority = z.infer<typeof linearPriority>

export const linearPriorityLabels: Record<LinearPriority, string> = {
  none: 'No priority',
  urgent: 'Urgent',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
}

export const linearLabel = z.object({ id: z.string(), name: z.string(), color: z.string() })
export type LinearLabel = z.infer<typeof linearLabel>

export const linearTeam = z.object({
  id: z.string(),
  key: z.string(),
  name: z.string(),
  labels: z.array(linearLabel),
})
export type LinearTeam = z.infer<typeof linearTeam>

export const linearStatus = z.object({
  connected: z.boolean(),
  user: z.string().nullable(),
  workspace: z.string().nullable(),
  canStoreKey: z.boolean(),
})
export type LinearStatus = z.infer<typeof linearStatus>

export const draftedIssue = z.object({
  title: z.string().trim().min(1).max(255),
  description: z.string(),
  team: z.string().optional(),
  priority: linearPriority.optional(),
  labels: z.array(z.string()).optional(),
})
export type DraftedIssue = z.infer<typeof draftedIssue>

export const linearIssue = z.object({
  id: z.number(),
  runId: z.number(),
  findingId: z.number().nullable(),
  title: z.string(),
  description: z.string(),
  teamId: z.string().nullable(),
  priority: linearPriority,
  labelIds: z.array(z.string()),
  status: z.enum(['draft', 'created']),
  identifier: z.string().nullable(),
  url: z.string().nullable(),
  createdAt: z.number(),
  issuedAt: z.number().nullable(),
})
export type LinearIssue = z.infer<typeof linearIssue>

export const linearIssuePatch = z.object({
  id: z.number().int().positive(),
  title: z.string().optional(),
  description: z.string().optional(),
  teamId: z.string().nullable().optional(),
  priority: linearPriority.optional(),
  labelIds: z.array(z.string()).optional(),
})
export type LinearIssuePatch = z.infer<typeof linearIssuePatch>

export const run = z.object({
  id: z.number(),
  prId: z.number(),
  stage,
  skillName: z.string().nullable(),
  agent: agentId,
  model: z.string(),
  status: runStatus,
  progress: z.string().nullable(),
  sessionId: z.string().nullable(),
  worktreePath: z.string().nullable(),
  reviewedHeadOid: z.string().nullable(),
  report: reviewReport.nullable(),
  qa: qaReport.nullable(),
  changes: changesReport.nullable(),
  replies: z.array(draftReply),
  threadIds: z.array(z.string()),
  bodyFindings: z.array(
    z.object({ id: z.number(), path: z.string(), line: z.number().nullable(), title: z.string() }),
  ),
  createdAt: z.number(),
  startedAt: z.number().nullable(),
  endedAt: z.number().nullable(),
  dismissedAt: z.number().nullable(),
  tokensIn: z.number(),
  tokensOut: z.number(),
  costUsd: z.number(),
  error: z.string().nullable(),
  ask: ask.nullable(),
  gate: z
    .object({
      postedAt: z.number().nullable(),
      skippedAt: z.number().nullable(),
      mode: postMode.nullable(),
    })
    .nullable(),
  issues: z.array(linearIssue),
})
export type Run = z.infer<typeof run>

export const runEventKinds = [
  'status',
  'message',
  'text',
  'tool',
  'tool_result',
  'progress',
  'ask',
  'answer',
  'denied',
  'error',
  'result',
  'note',
] as const
export const runEventKind = z.enum(runEventKinds)
export type RunEventKind = z.infer<typeof runEventKind>

export const runEvent = z.object({
  id: z.number(),
  runId: z.number(),
  ts: z.number(),
  kind: runEventKind,
  payload: z.record(z.string(), z.unknown()),
})
export type RunEvent = z.infer<typeof runEvent>

export const threadComment = z.object({
  id: z.string(),
  author: z.string(),
  avatar: z.string().nullable(),
  body: z.string(),
  createdAt: z.number(),
  url: z.string(),
})

export const reviewThread = z.object({
  id: z.string(),
  kind: z.enum(['thread', 'review']),
  changesRequested: z.boolean(),
  path: z.string(),
  line: z.number().nullable(),
  isResolved: z.boolean(),
  isOutdated: z.boolean(),
  comments: z.array(threadComment),
  totalComments: z.number(),
  answered: z.boolean(),
})
export type ReviewThread = z.infer<typeof reviewThread>

export const needsAnswer = (thread: Pick<ReviewThread, 'isResolved' | 'answered'>) =>
  !thread.isResolved && !thread.answered

export const threadStages: readonly Stage[] = ['address', 'draft-replies']

export const findingItem = (id: number) => `finding:${id}`
export const findingItemId = (item: string) =>
  item.startsWith('finding:') ? Number(item.slice('finding:'.length)) : null

export const reviewItem = (nodeId: string) => `review:${nodeId}`
export const reviewItemId = (item: string) =>
  item.startsWith('review:') ? item.slice('review:'.length) : null

export const runStagesByTab: Record<BoardTab, Stage[]> = {
  reviews: ['review', 're-review', 'qa', 'draft-replies', 'test-plan'],
  mine: ['review', 're-review', 'qa', 'address', 'resolve-conflicts', 'draft-replies', 'test-plan'],
}

export const runStagesFor = (pr: Pick<BoardPr, 'tab' | 'conflicting'>) =>
  runStagesByTab[pr.tab].filter((value) => value !== 'resolve-conflicts' || pr.conflicting)

export const appChoice = z.object({ id: z.string(), name: z.string() })
export type AppChoice = z.infer<typeof appChoice>

export const appPreferences = z.object({
  editor: z.string().nullable(),
  terminal: z.string().nullable(),
})
export type AppPreferences = z.infer<typeof appPreferences>

export const installedApps = z.object({
  editors: z.array(appChoice),
  terminals: z.array(appChoice),
  preferred: appPreferences,
})
export type InstalledApps = z.infer<typeof installedApps>

export const boardRun = z.object({
  id: z.number(),
  stage,
  status: runStatus,
  progress: z.string().nullable(),
  error: z.string().nullable(),
  verdict: verdict.nullable(),
  qaResult: qaResult.nullable(),
  findings: z.number(),
  ask: ask.nullable(),
  stale: z.boolean(),
  gateClosed: z.boolean(),
})
export type BoardRun = z.infer<typeof boardRun>

export const boardPr = z.object({
  id: z.number(),
  repoId: z.number(),
  repo: z.string(),
  number: z.number(),
  title: z.string(),
  url: z.string(),
  author: z.string(),
  authorAvatar: z.string().nullable(),
  isDraft: z.boolean(),
  state: z.enum(['OPEN', 'CLOSED', 'MERGED']),
  ciState,
  labels: z.array(prLabel),
  additions: z.number(),
  deletions: z.number(),
  changedFiles: z.number(),
  unresolvedThreads: z.number(),
  conflicting: z.boolean(),
  reviewRequested: z.boolean(),
  requestedTeam: z.string().nullable(),
  myReviewState: z.string().nullable(),
  role: prRole,
  tab: boardTab,
  derivedStage: boardStage,
  stage: boardStage,
  manual: z.boolean(),
  stageSince: z.number(),
  updatedAt: z.number(),
  closedAt: z.number().nullable(),
  starred: z.boolean(),
  hidden: z.boolean(),
  archivedAt: z.number().nullable(),
  reviewed: z.boolean(),
  run: boardRun.nullable(),
})
export type BoardPr = z.infer<typeof boardPr>

export const runStageLabel = (value: Stage, pr: Pick<BoardPr, 'reviewed'>) =>
  value === 'review' && pr.reviewed ? 'Full review' : stageLabels[value]

export const readyToPost = (pr: Pick<BoardPr, 'run' | 'stage'>) =>
  pr.run?.status === 'done' &&
  !pr.run.gateClosed &&
  (pr.stage === 'reviewing' || pr.stage === 'addressing')

const needsMeStages = (tab: BoardTab) =>
  new Set(boardColumns[tab].filter((column) => column.needsMe).map((column) => column.stage))

export function isNeedsMe(pr: BoardPr) {
  return (
    pr.run?.status === 'needs_you' ||
    (pr.state === 'OPEN' && (needsMeStages(pr.tab).has(pr.stage) || readyToPost(pr)))
  )
}

export const agentNeedsYou = (pr: BoardPr) =>
  pr.archivedAt === null && !pr.hidden && (pr.run?.status === 'needs_you' || readyToPost(pr))

export const drawerTab = z.enum(['overview', 'runs', 'post'])
export type DrawerTab = z.infer<typeof drawerTab>

export const openTarget = z.object({
  prId: z.number(),
  page: boardTab,
  tab: drawerTab,
  runId: z.number().nullable(),
})
export type OpenTarget = z.infer<typeof openTarget>

export function reviewStageFor(pr: Pick<BoardPr, 'reviewed' | 'myReviewState'>): Stage {
  return pr.reviewed || pr.myReviewState ? 're-review' : 'review'
}

export function columnStage(
  column: BoardStage,
  pr: Pick<BoardPr, 'tab' | 'reviewed' | 'myReviewState'>,
): Stage | null {
  if (column === 'reviewing') return reviewStageFor(pr)
  if (column === 'addressing' && pr.tab === 'mine') return 'address'
  return null
}

export function runStageFor(
  pr: Pick<BoardPr, 'tab' | 'stage' | 'reviewed' | 'myReviewState'>,
): Stage {
  if (pr.tab === 'mine' && (pr.stage === 'changes-requested' || pr.stage === 'addressing')) {
    return 'address'
  }
  return reviewStageFor(pr)
}

export type NextStep =
  { kind: 'run'; stage: Stage } | { kind: 'move'; stage: BoardStage } | { kind: 'approve' }

type NextStepPr = Pick<
  BoardPr,
  'tab' | 'stage' | 'state' | 'reviewed' | 'myReviewState' | 'unresolvedThreads' | 'conflicting'
>

function loopNextStep(pr: NextStepPr): NextStep | null {
  switch (pr.stage) {
    case 'to-review':
    case 'waiting-review':
    case 're-review':
      return { kind: 'run', stage: reviewStageFor(pr) }
    case 'changes-requested':
      return pr.tab === 'mine'
        ? { kind: 'run', stage: 'address' }
        : { kind: 'move', stage: 're-review' }
    case 'to-approve':
      return { kind: 'approve' }
    default:
      return null
  }
}

function secondaryNextStep(pr: NextStepPr): NextStep | null {
  return pr.tab === 'mine' && pr.stage === 'to-approve' && pr.unresolvedThreads > 0
    ? { kind: 'run', stage: 'address' }
    : null
}

const resolvesConflicts = (pr: NextStepPr) => pr.tab === 'mine' && pr.conflicting

const sameStep = (a: NextStep, b: NextStep) =>
  a.kind === b.kind && (a.kind === 'approve' || a.stage === (b as typeof a).stage)

export function nextSteps(
  pr: NextStepPr,
): { primary: NextStep | null; secondary: NextStep | null; others: NextStep[] } | null {
  const column = boardColumns[pr.tab].find((item) => item.stage === pr.stage)
  if (pr.state !== 'OPEN' || !column || column.agent) return null
  const loop = loopNextStep(pr)
  const primary: NextStep | null = resolvesConflicts(pr)
    ? { kind: 'run', stage: 'resolve-conflicts' }
    : loop
  const secondary = resolvesConflicts(pr) ? (loop ?? secondaryNextStep(pr)) : secondaryNextStep(pr)
  const shown = [primary, secondary].filter((step): step is NextStep => step !== null)
  const all: NextStep[] = [
    ...runStagesFor(pr).map((value) => ({ kind: 'run' as const, stage: value })),
    ...(column.approve ? [] : [{ kind: 'approve' as const }]),
    ...boardColumns[pr.tab]
      .filter((item) => !item.agent && !item.approve && item.stage !== pr.stage)
      .map((item) => ({ kind: 'move' as const, stage: item.stage })),
  ]
  return {
    primary,
    secondary,
    others: all.filter((step) => !shown.some((item) => sameStep(step, item))),
  }
}

export const checkState = z.enum(['success', 'failure', 'pending', 'neutral', 'skipped'])
export type CheckState = z.infer<typeof checkState>

export const prDetail = z.object({
  id: z.number(),
  bodyHtml: z.string(),
  headRef: z.string(),
  baseRef: z.string(),
  headOwner: z.string().nullable(),
  commits: z.number(),
  createdAt: z.number(),
  mergeable: z.string().nullable(),
  labels: z.array(prLabel),
  linkedIssues: z.array(
    z.object({ number: z.number(), title: z.string(), url: z.string(), state: z.string() }),
  ),
  reviewers: z.array(
    z.object({
      name: z.string(),
      avatar: z.string().nullable(),
      kind: z.enum(['user', 'team']),
      state: z.string(),
    }),
  ),
  checks: z.array(
    z.object({
      name: z.string(),
      state: checkState,
      url: z.string().nullable(),
      ignored: z.boolean(),
    }),
  ),
  ciState,
})
export type PrDetail = z.infer<typeof prDetail>

export const repoSyncState = z.object({
  repoId: z.number(),
  repo: z.string(),
  state: z.enum(['idle', 'syncing', 'done', 'skipped', 'error']),
  error: z.string().nullable(),
  reviews: z.number(),
  mine: z.number(),
})

export const syncStatus = z.object({
  running: z.boolean(),
  lastSyncAt: z.number().nullable(),
  lastError: z.string().nullable(),
  rate: z.object({ limit: z.number(), remaining: z.number(), resetAt: z.number() }).nullable(),
  repos: z.array(repoSyncState),
})
export type SyncStatus = z.infer<typeof syncStatus>

export const dashboardMetric = z.enum(['openPrs', 'awaitingMe', 'myOpen', 'openIssues'])
export type DashboardMetric = z.infer<typeof dashboardMetric>

export const dashboardMetricLabels: Record<DashboardMetric, string> = {
  openPrs: 'Open pull requests',
  awaitingMe: 'Awaiting my review',
  myOpen: 'My open pull requests',
  openIssues: 'Open issues',
}

const count = z.number().nullable()
const latencyWindow = z.object({ medianS: z.number().nullable(), count: z.number() })
const usageTotals = z.object({
  costUsd: z.number(),
  tokensIn: z.number(),
  tokensOut: z.number(),
  runs: z.number(),
})
export type UsageTotals = z.infer<typeof usageTotals>
const reviewTotals = z.object({
  reviews: z.number(),
  pullRequests: z.number(),
  approvals: z.number(),
})
export type ReviewTotals = z.infer<typeof reviewTotals>
const pullRequestTotals = z.object({ opened: count, merged: count })

export const dashboard = z.object({
  today: z.string(),
  tiles: z.array(z.object({ metric: dashboardMetric, value: count, from: count, to: count })),
  trend: z.array(z.object({ day: z.string(), openPrs: count })),
  activity: z.array(z.object({ day: z.string(), opened: count, merged: count, closed: count })),
  latency: z.object({ week: latencyWindow, month: latencyWindow }),
  myReviews: z.object({ week: reviewTotals, month: reviewTotals }).nullable(),
  myPullRequests: z.object({ week: pullRequestTotals, month: pullRequestTotals }),
  merged: z.object({ week: count, previousWeek: count, month: count }),
  usage: z.object({
    week: usageTotals,
    month: usageTotals,
    daily: z.array(z.object({ day: z.string(), costUsd: z.number(), tokens: z.number() })),
    byStage: z.array(usageTotals.extend({ stage })),
  }),
})
export type Dashboard = z.infer<typeof dashboard>

export const boardSettings = z.object({ autoArchiveDone: z.boolean() })
export type BoardSettings = z.infer<typeof boardSettings>

export const notificationSettings = z.object({
  needsYou: z.boolean(),
  runFinished: z.boolean(),
  reviewRequested: z.boolean(),
  ciFailed: z.boolean(),
  dockBadge: z.boolean(),
  menuBar: z.boolean(),
})
export type NotificationSettings = z.infer<typeof notificationSettings>

export const defaultNotificationSettings: NotificationSettings = {
  needsYou: true,
  runFinished: true,
  reviewRequested: true,
  ciFailed: true,
  dockBadge: true,
  menuBar: true,
}

export type NoticeKind = 'needsYou' | 'runFinished' | 'reviewRequested' | 'ciFailed'

export const gateKind = z.enum(['review', 'address', 'replies', 'conflicts', 'qa'])
export type GateKind = z.infer<typeof gateKind>

export const gateKindOf: Partial<Record<Stage, GateKind>> = {
  review: 'review',
  're-review': 'review',
  address: 'address',
  'draft-replies': 'replies',
  'resolve-conflicts': 'conflicts',
  qa: 'qa',
}

export const pushesCode = (kind: GateKind) => kind === 'address' || kind === 'conflicts'

export const gateCheckKey = z.enum([
  'findings',
  'event',
  'mode',
  'threads',
  'conflicts',
  'commit',
  'push',
  'replies',
  'comment',
])
export type GateCheckKey = z.infer<typeof gateCheckKey>

export const gateCheck = z.object({
  key: gateCheckKey,
  label: z.string(),
  ok: z.boolean(),
  detail: z.string().nullable(),
})
export type GateCheck = z.infer<typeof gateCheck>

export const gateReply = z.object({
  threadId: z.string(),
  body: z.string(),
  selected: z.boolean(),
  postedUrl: z.string().nullable(),
})
export type GateReply = z.infer<typeof gateReply>

export const gateWorktree = z.object({
  path: z.string(),
  dirty: z.array(z.string()),
  localHead: z.string().nullable(),
  checkoutHead: z.string().nullable(),
  remoteHead: z.string().nullable(),
  remoteInLocal: z.boolean().nullable(),
  branch: z.string().nullable(),
  merge: z
    .object({ merging: z.boolean(), unmerged: z.array(z.string()), markers: z.array(z.string()) })
    .nullable(),
})
export type GateWorktree = z.infer<typeof gateWorktree>

export const postGate = z.object({
  runId: z.number(),
  prId: z.number(),
  kind: gateKind,
  mode: postMode,
  modeFromRepo: z.boolean(),
  event: verdict,
  allowedEvents: z.array(verdict),
  body: z.string(),
  findings: z.object({
    included: z.number(),
    total: z.number(),
    outsideDiff: z.number(),
  }),
  pendingReview: z.boolean(),
  commitMessage: z.string(),
  worktree: gateWorktree.nullable(),
  replies: z.array(gateReply),
  checks: z.array(gateCheck),
  ready: z.boolean(),
  live: z.boolean(),
  confirmedAt: z.number().nullable(),
  postedAt: z.number().nullable(),
  skippedAt: z.number().nullable(),
  reviewUrl: z.string().nullable(),
  postedBody: z.string().nullable(),
  nextStage: boardStage.nullable(),
  warning: z.string().nullable(),
})
export type PostGate = z.infer<typeof postGate>

export const gatePatch = z.object({
  runId: z.number().int().positive(),
  mode: postMode.optional(),
  event: verdict.optional(),
  body: z.string().optional(),
  commitMessage: z.string().optional(),
  confirmed: z.boolean().optional(),
  replies: z
    .array(
      gateReply
        .pick({ threadId: true, body: true, selected: true })
        .partial({ body: true, selected: true }),
    )
    .optional(),
})
export type GatePatch = z.infer<typeof gatePatch>

export const aiTag = '_Drafted with AI, reviewed and posted by the author._'

const isAiSignature = (line: string) => {
  const trimmed = line.trim()
  const marked = /^([_*]).*\1$/.test(trimmed) || trimmed.startsWith('🤖')
  const text = trimmed.replace(/^[_*]+|[_*]+$/g, '').trim()
  return (
    marked &&
    text.length > 0 &&
    text.length <= 120 &&
    /\b(?:AI|Claude)\b/i.test(text) &&
    /\b(?:drafted|generated|written|assisted|reviewed)\b/i.test(text)
  )
}

export function withoutAiSignature(body: string) {
  if (body.trim() === aiTag) return ''
  const lines = body.trimEnd().split('\n')
  while (lines.length > 2 && lines.at(-2)!.trim() === '' && isAiSignature(lines.at(-1)!)) {
    lines.pop()
    while (lines.length > 1 && lines.at(-1)!.trim() === '') lines.pop()
  }
  return lines.join('\n').trimEnd()
}

export function withAiTag(body: string) {
  const text = withoutAiSignature(body).trim()
  return text ? `${text}\n\n${aiTag}` : aiTag
}

export function findingComment(
  item: Pick<Finding, 'severity' | 'title' | 'body' | 'suggestion'>,
): string {
  const title = `${item.severity === 'nit' ? 'Nit: ' : ''}**${item.title.trim()}**`
  const parts = [title, item.body.trim()]
  const suggestion = item.suggestion?.trimEnd()
  if (suggestion?.trim()) {
    const fence = suggestion.includes('```') ? '````' : '```'
    parts.push(`${fence}\n${suggestion}\n${fence}`)
  }
  return parts.filter(Boolean).join('\n\n')
}
