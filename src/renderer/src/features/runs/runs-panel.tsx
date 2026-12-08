import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useNavigate } from '@tanstack/react-router'
import {
  ArrowRight,
  Bot,
  CircleCheck,
  CircleX,
  FolderGit2,
  GitCommitHorizontal,
  Loader2,
  MessageSquare,
  Play,
  Send,
  Settings,
  Square,
  SquareTerminal,
  X,
} from 'lucide-react'
import {
  findingItem,
  gateKindOf,
  needsAnswer,
  runStagesFor,
  runStageLabel,
  stageLabels,
  threadStages,
  type Ask,
  type BoardPr,
  type ChangesReport,
  type Finding,
  type ReviewThread,
  type Run,
  type Stage,
} from '@shared/domain'
import { ErrorText } from '@/components/page'
import { Timeline, toneText, type TimelineTone } from '@/components/timeline'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import {
  runStageFor,
  useApps,
  useCancelRun,
  useConfigStatus,
  useDismissRun,
  useFollowUp,
  usePrRuns,
  usePrThreads,
  useResumeInTerminal,
  useRunEvents,
  useRunFindings,
  useStartRun,
} from '@/lib/api'
import { useRepoFocus } from '@/lib/repo-focus'
import { cn } from '@/lib/utils'
import { age, useBoardStore, useNow } from '../board/model'
import { LinearIssueCard, NewIssueButton } from '../linear/issue-card'
import {
  AnswerForm,
  isLive,
  Loading,
  Markdown,
  RunStatusBadge,
  statusLabel,
  qaLabel,
  qaTone,
  verdictLabel,
  verdictTone,
} from './parts'
import { lastComment, threadLabel, threadWhere, ThreadPicker } from './threads'
import { Transcript } from './transcript'

export const severityOrder: Finding['severity'][] = ['blocking', 'refactor', 'nit']

export const severityTone: Record<Finding['severity'], 'destructive' | 'warning' | 'default'> = {
  blocking: 'destructive',
  refactor: 'warning',
  nit: 'default',
}

const actionLabel: Record<ChangesReport['threads'][number]['action'], string> = {
  fix: 'Fixed',
  push_back: 'Push back',
  defer: 'Deferred',
}

const actionTone: Record<
  ChangesReport['threads'][number]['action'],
  'success' | 'warning' | 'default'
> = {
  fix: 'success',
  push_back: 'warning',
  defer: 'default',
}

const terminal = (run: Run) =>
  run.status === 'done' || run.status === 'failed' || run.status === 'cancelled'

export function Heading({ children }: { children: ReactNode }) {
  return (
    <h3 className="text-xs font-medium tracking-[0.12em] text-muted-foreground uppercase">
      {children}
    </h3>
  )
}

function Findings({ run }: { run: Run }) {
  const { data: findings, error } = useRunFindings(run.id)
  if (error && !findings) return <ErrorText error={error} />
  if (!findings?.length) return null
  const sorted = [...findings].sort(
    (a, b) => severityOrder.indexOf(a.severity) - severityOrder.indexOf(b.severity),
  )
  return (
    <ul className="space-y-2">
      {sorted.map((finding) => (
        <li key={finding.id} className="space-y-1.5 rounded-xl border p-3">
          <div className="flex items-center gap-2 text-xs">
            <Badge variant={severityTone[finding.severity]}>{finding.severity}</Badge>
            <span className="min-w-0 flex-1 truncate font-mono text-muted-foreground select-text">
              {finding.path}
              {finding.line ? `:${finding.line}` : ''}
            </span>
            {!issueFor(run, finding.id) && <NewIssueButton findingId={finding.id} />}
          </div>
          <p className="text-sm font-medium select-text">{finding.title}</p>
          <Markdown text={finding.body} className="text-muted-foreground" />
          {finding.suggestion && (
            <pre className="overflow-x-auto rounded-md bg-secondary/60 p-2 font-mono text-xs select-text">
              {finding.suggestion}
            </pre>
          )}
          <FindingIssue run={run} findingId={finding.id} />
        </li>
      ))}
    </ul>
  )
}

export const issueFor = (run: Run, findingId: number) =>
  run.issues.find((issue) => issue.findingId === findingId)

export function FindingIssue({ run, findingId }: { run: Run; findingId: number }) {
  const issue = issueFor(run, findingId)
  return issue ? <LinearIssueCard issue={issue} /> : null
}

function LinearIssues({ run }: { run: Run }) {
  const issues = run.issues.filter((issue) => issue.findingId === null)
  if (issues.length === 0) return null
  return (
    <section className="space-y-2">
      <Heading>Linear issues</Heading>
      {issues.map((issue) => (
        <LinearIssueCard key={issue.id} issue={issue} />
      ))}
    </section>
  )
}

type BodyFinding = Run['bodyFindings'][number]

export function ThreadContext({
  thread,
  id,
  finding,
}: {
  thread: ReviewThread | undefined
  id: string
  finding?: BodyFinding
}) {
  if (finding) {
    return (
      <div className="mb-1.5 space-y-0.5">
        <p className="truncate font-mono text-xs text-muted-foreground">
          {threadWhere(finding)} · review finding
        </p>
        <p className="line-clamp-2 text-xs text-muted-foreground">{finding.title}</p>
      </div>
    )
  }
  return (
    <div className="mb-1.5 space-y-0.5">
      <p className="truncate font-mono text-xs text-muted-foreground">
        {thread ? threadLabel(thread) : id}
      </p>
      {thread && (
        <p className="line-clamp-2 text-xs text-muted-foreground">{lastComment(thread)}</p>
      )}
    </div>
  )
}

function Changes({
  changes,
  threads,
  findings,
}: {
  changes: ChangesReport
  threads: Map<string, ReviewThread>
  findings: BodyFinding[]
}) {
  return (
    <section className="space-y-2">
      <Heading>Changes</Heading>
      {changes.summary && <Markdown text={changes.summary} />}
      {changes.threads.map((item) => (
        <div key={item.threadId} className="rounded-xl border p-3">
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <ThreadContext
                thread={threads.get(item.threadId)}
                id={item.threadId}
                finding={findings.find((entry) => findingItem(entry.id) === item.threadId)}
              />
            </div>
            <Badge variant={actionTone[item.action]}>{actionLabel[item.action]}</Badge>
          </div>
          {item.note && <Markdown text={item.note} />}
        </div>
      ))}
      {changes.filesTouched.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Files touched:{' '}
          <span className="font-mono select-text">{changes.filesTouched.join(', ')}</span>
        </p>
      )}
      {changes.checks.length > 0 && (
        <ul className="space-y-1 text-xs">
          {changes.checks.map((check, index) => (
            <li key={`${check.command}-${index}`} className="flex items-center gap-1.5">
              {check.ok ? (
                <CircleCheck className="size-3.5 text-success" />
              ) : (
                <CircleX className="size-3.5 text-destructive" />
              )}
              <span className="font-mono select-text">{check.command}</span>
              {check.note && <span className="text-muted-foreground">· {check.note}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function FollowUp({ run, onClose }: { run: Run; onClose: () => void }) {
  const [text, setText] = useState('')
  const followUp = useFollowUp()
  const form = useRef<HTMLFormElement>(null)
  useEffect(() => {
    void form.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [])
  const send = (event?: FormEvent) => {
    event?.preventDefault()
    if (!text.trim() || followUp.isPending) return
    followUp.mutate({ runId: run.id, message: text.trim() }, { onSuccess: () => setText('') })
  }
  return (
    <form ref={form} onSubmit={send} className="space-y-1.5">
      <div className="flex items-end gap-1.5">
        <textarea
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) send()
            if (event.key === 'Escape' && !text.trim()) onClose()
          }}
          rows={2}
          autoFocus
          aria-label="Follow-up message"
          placeholder="Ask the agent to check or change something in this run…"
          className="min-h-9 flex-1 resize-none rounded-lg border bg-background px-2.5 py-1.5 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
        />
        <Button
          type="submit"
          size="icon"
          className="size-9"
          aria-label="Send follow-up"
          disabled={!text.trim() || followUp.isPending}
        >
          {followUp.isPending ? <Loader2 className="animate-spin" /> : <Send />}
        </Button>
      </div>
      <ErrorText error={followUp.error} />
    </form>
  )
}

function PendingQuestion({ runId, ask }: { runId: number; ask: Ask }) {
  const transcript = useRunEvents(runId)
  const box = useRef<HTMLDivElement>(null)
  const ready = !transcript.isLoading
  useLayoutEffect(() => {
    if (ready) box.current?.scrollIntoView({ block: 'nearest' })
  }, [ready])
  if (!ready) return null
  return (
    <div ref={box} className="rounded-xl border border-warning/40 bg-warning/5 p-3">
      <AnswerForm ask={ask} />
    </div>
  )
}

function NextActions({ run, canAsk, onPost }: { run: Run; canAsk: boolean; onPost: () => void }) {
  const askRunId = useBoardStore((state) => state.askRunId)
  const clearAsk = useBoardStore((state) => state.clearAsk)
  const transcript = useRunEvents(run.id)
  const [asking, setAsking] = useState(false)
  const open = asking || askRunId === run.id
  const close = () => {
    setAsking(false)
    if (askRunId === run.id) clearAsk()
  }
  const toPost = run.status === 'done' && gateKindOf[run.stage] !== undefined
  if (!toPost && !canAsk) return null
  return (
    <section className="space-y-3 border-t pt-4">
      <div className="flex flex-wrap gap-2">
        {toPost && (
          <Button onClick={onPost}>
            <ArrowRight />
            Continue to Actions
          </Button>
        )}
        {canAsk && !open && (
          <Button variant="outline" onClick={() => setAsking(true)}>
            <MessageSquare />
            Ask agent anything
          </Button>
        )}
      </div>
      {canAsk && open && !transcript.isLoading && <FollowUp run={run} onClose={close} />}
    </section>
  )
}

function Duration({ run }: { run: Run }) {
  const now = useNow(10_000)
  if (!run.startedAt) return null
  return <span>{age(run.startedAt, run.endedAt ?? now).replace('now', '<1m')}</span>
}

function useTerminalName() {
  const { data: apps } = useApps()
  const iterm =
    apps?.preferred.terminal === 'iterm' && apps.terminals.some((app) => app.id === 'iterm')
  return iterm ? 'iTerm' : 'Terminal'
}

function RunDetail({
  run,
  canFollowUp,
  stale,
}: {
  run: Run
  canFollowUp: boolean
  stale: boolean
}) {
  const cancel = useCancelRun()
  const dismiss = useDismissRun()
  const resume = useResumeInTerminal()
  const terminalName = useTerminalName()
  const selectRun = useBoardStore((state) => state.selectRun)
  const setDrawerTab = useBoardStore((state) => state.setDrawerTab)
  const live = isLive(run.status)
  const wantsThreads = run.threadIds.length > 0 || run.replies.length > 0 || run.changes !== null
  const { data: threadList } = usePrThreads(run.prId, wantsThreads)
  const threads = new Map((threadList ?? []).map((thread) => [thread.id, thread]))
  const done = terminal(run)
  return (
    <div className="space-y-5">
      <div className="flex min-h-7 flex-wrap items-center gap-2 text-sm">
        <RunStatusBadge status={run.status} />
        <span className="font-medium">{stageLabels[run.stage]}</span>
        {run.skillName && <span className="text-muted-foreground">· {run.skillName}</span>}
        <span className="ml-auto flex gap-1.5">
          {(live || run.status === 'needs_you') && (
            <Button
              size="sm"
              variant="outline"
              className="h-7"
              disabled={cancel.isPending}
              onClick={() => cancel.mutate(run.id)}
            >
              <Square />
              Stop
            </Button>
          )}
          {done && run.sessionId && run.worktreePath && (
            <Button
              size="sm"
              variant="outline"
              className="h-7"
              disabled={resume.isPending}
              onClick={() => resume.mutate(run.id)}
            >
              <SquareTerminal />
              Resume in {terminalName}
            </Button>
          )}
          {run.status === 'done' && gateKindOf[run.stage] && (
            <Button
              size="sm"
              className="h-7"
              onClick={() => {
                selectRun(run.id)
                setDrawerTab('post')
              }}
            >
              <Send />
              Post
            </Button>
          )}
          {done && run.dismissedAt === null && (
            <Button
              size="sm"
              variant="outline"
              className="h-7"
              disabled={dismiss.isPending}
              onClick={() => dismiss.mutate(run.id)}
            >
              <X />
              Dismiss
            </Button>
          )}
        </span>
      </div>
      <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span>{run.model}</span>
        <Duration run={run} />
        <span>
          {(run.tokensIn + run.tokensOut).toLocaleString()} tokens · ${run.costUsd.toFixed(2)}
        </span>
        {run.threadIds.length > 0 && (
          <span>
            {run.threadIds.length} thread{run.threadIds.length === 1 ? '' : 's'}
          </span>
        )}
        {run.dismissedAt !== null && <span>Dismissed</span>}
        {run.worktreePath && (
          <span className="flex min-w-0 items-center gap-1 font-mono select-text">
            <FolderGit2 className="size-3.5 shrink-0" />
            <span className="truncate">{run.worktreePath}</span>
          </span>
        )}
      </p>
      {run.progress && live && <p className="text-sm text-primary">{run.progress}…</p>}
      <ErrorText error={cancel.error ?? dismiss.error ?? resume.error} />
      {run.error && <p className="text-sm text-destructive select-text">{run.error}</p>}

      {run.qa && (
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <Heading>QA result</Heading>
            <Badge variant={qaTone[run.qa.result]}>{qaLabel[run.qa.result]}</Badge>
          </div>
          {stale && (
            <p className="flex items-center gap-1.5 text-sm text-warning">
              <GitCommitHorizontal className="size-4 shrink-0" />
              New commits since this QA test. Run it again to cover them.
            </p>
          )}
          <p className="text-sm">{run.qa.summary}</p>
          <Markdown text={run.qa.report} />
        </section>
      )}

      {run.report && run.stage === 'test-plan' && (
        <section className="space-y-3">
          <Heading>How to test</Heading>
          <Markdown text={run.report.summary} />
        </section>
      )}

      {run.report && run.stage !== 'test-plan' && (
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <Heading>Verdict</Heading>
            <Badge variant={verdictTone[run.report.verdict]}>
              {verdictLabel[run.report.verdict]}
            </Badge>
          </div>
          {stale && (
            <p className="flex items-center gap-1.5 text-sm text-warning">
              <GitCommitHorizontal className="size-4 shrink-0" />
              New commits since this review. Run a re-review to cover them.
            </p>
          )}
          <Markdown text={run.report.summary} />
          <Findings run={run} />
        </section>
      )}

      {run.changes && (
        <Changes changes={run.changes} threads={threads} findings={run.bodyFindings} />
      )}

      {run.replies.length > 0 && (
        <section className="space-y-2">
          <Heading>Draft replies</Heading>
          {run.replies.map((reply) => (
            <div key={reply.threadId} className="rounded-xl border p-3">
              <ThreadContext thread={threads.get(reply.threadId)} id={reply.threadId} />
              <Markdown text={reply.body} />
            </div>
          ))}
        </section>
      )}

      <section className="space-y-2">
        <Heading>Transcript</Heading>
        <Transcript runId={run.id} live={live} pendingAskId={run.ask?.id ?? null} />
        {run.ask && <PendingQuestion key={run.ask.id} runId={run.id} ask={run.ask} />}
      </section>

      <LinearIssues run={run} />

      <NextActions
        run={run}
        canAsk={done && Boolean(run.sessionId && run.worktreePath) && canFollowUp}
        onPost={() => {
          selectRun(run.id)
          setDrawerTab('post')
        }}
      />
    </div>
  )
}

function runTone(run: Run): TimelineTone {
  if (isLive(run.status) || run.status === 'needs_you') return 'live'
  if (run.status === 'failed') return 'failed'
  if (run.status === 'cancelled' || run.dismissedAt !== null) return 'muted'
  return 'done'
}

function RunTitle({ run, now }: { run: Run; now: number }) {
  return (
    <>
      <span className="font-medium">{stageLabels[run.stage]}</span>
      {run.report && run.stage !== 'draft-replies' && (
        <span className="text-muted-foreground">· {verdictLabel[run.report.verdict]}</span>
      )}
      {run.qa && <span className="text-muted-foreground">· {qaLabel[run.qa.result]}</span>}
      <span className={cn('text-xs', toneText[runTone(run)])}>
        {run.status === 'done' && run.dismissedAt !== null ? 'Dismissed' : statusLabel[run.status]}
      </span>
      <span className="text-xs text-muted-foreground">
        · {age(run.endedAt ?? run.startedAt ?? run.createdAt, now)}
      </span>
    </>
  )
}

function SetupNeeded({ pr }: { pr: BoardPr }) {
  const { data: status } = useConfigStatus()
  const reveal = useRepoFocus((state) => state.reveal)
  const openPr = useBoardStore((state) => state.openPr)
  const navigate = useNavigate()
  const issues = status?.issues.filter((issue) => issue.repoId === pr.repoId) ?? []
  if (issues.length === 0) return null
  return (
    <div className="flex items-center gap-3 rounded-xl border border-warning/40 bg-warning/5 p-3">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{pr.repo} is not fully set up</p>
        <p className="text-xs text-muted-foreground">
          {issues[0]!.message}
          {issues.length > 1 && ` and ${issues.length - 1} more`}
        </p>
      </div>
      <Button
        size="sm"
        onClick={() => {
          reveal(pr.repoId)
          openPr(null)
          void navigate({ to: '/settings' })
        }}
      >
        <Settings />
        Set up
      </Button>
    </div>
  )
}

export function RunsPanel({ pr }: { pr: BoardPr }) {
  const { data: runs, isLoading, error } = usePrRuns(pr.id)
  const start = useStartRun()
  const openRunId = useBoardStore((state) => state.openRunId)
  const selectRun = useBoardStore((state) => state.selectRun)
  const now = useNow()
  const [pickedStage, setStage] = useState<Stage | null>(null)
  const stage = pickedStage ?? runStageFor(pr)
  const [chosenThreads, setChosenThreads] = useState<Set<string> | null>(null)
  const isOpen = pr.state === 'OPEN'
  const needsThreads = isOpen && threadStages.includes(stage)
  const { data: threads } = usePrThreads(pr.id, needsThreads)
  const openThreads = (threads ?? []).filter(needsAnswer).length
  const threadCount = chosenThreads ? chosenThreads.size : openThreads
  const active = runs?.find((run) => isLive(run.status) || run.status === 'needs_you')
  const current = runs?.find((run) => run.id === openRunId) ?? runs?.[0] ?? null
  const blocked = needsThreads && threads !== undefined && threadCount === 0

  const run = () =>
    start.mutate(
      {
        prId: pr.id,
        stage,
        threadIds: needsThreads && chosenThreads ? [...chosenThreads] : undefined,
      },
      { onSuccess: (created) => selectRun(created.id) },
    )

  return (
    <div className="space-y-5">
      <SetupNeeded pr={pr} />
      {isOpen && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <ToggleGroup
              type="single"
              value={stage}
              onValueChange={(value) => value && setStage(value as Stage)}
              aria-label="Run stage"
              className="flex-wrap"
            >
              {runStagesFor(pr).map((item) => (
                <ToggleGroupItem key={item} value={item}>
                  {runStageLabel(item, pr)}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <Button
              className="h-10"
              disabled={!runs || Boolean(active) || start.isPending || blocked}
              onClick={run}
            >
              {start.isPending ? <Loader2 className="animate-spin" /> : <Play />}
              Run {runStageLabel(stage, pr).toLowerCase()}
              {needsThreads && threads && ` · ${threadCount} thread${threadCount === 1 ? '' : 's'}`}
            </Button>
          </div>
          {needsThreads && (
            <ThreadPicker prId={pr.id} selected={chosenThreads} onChange={setChosenThreads} />
          )}
          <ErrorText error={start.error} />
        </div>
      )}
      {isLoading ? (
        <Loading>Loading runs…</Loading>
      ) : error && !runs ? (
        <ErrorText error={error} />
      ) : runs && current ? (
        <div className={cn(isOpen && 'border-t pt-4')}>
          <Timeline
            label="Runs, newest first"
            items={runs.map((item) => ({
              id: item.id,
              tone: runTone(item),
              title: <RunTitle run={item} now={now} />,
            }))}
            selectedId={current.id}
            onSelect={selectRun}
          >
            <RunDetail
              key={current.id}
              run={current}
              canFollowUp={!active}
              stale={pr.run?.id === current.id && pr.run.stale}
            />
          </Timeline>
        </div>
      ) : (
        <div className="flex flex-col items-center gap-2 py-10 text-center text-sm text-muted-foreground">
          <Bot className="size-6" />
          No runs yet. Pick a stage and run it, or drag the card into{' '}
          {pr.tab === 'reviews' ? 'Reviewing' : 'Reviewing or Addressing'}.
        </div>
      )}
    </div>
  )
}
