import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { eq } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import type { LinearIssue, Run, RunEvent, Stage } from '@shared/domain'
import type { AgentAdapter, SegmentInput, SegmentResult } from '../agents/types'
import { openDb } from '../db/client'
import {
  agentUsage,
  findings,
  postGates,
  prs,
  repos,
  runs as runTable,
  skills,
  stageBindings,
} from '../db/schema'
import { setSetting } from '../db/settings'
import type { Ctx } from './context'
import type { GithubApi } from './gh-api'
import { listPrs, setPrStage } from './prs'
import { createRunner, type RunnerDeps } from './runner'
import {
  boardRunFor,
  getRun,
  getRunRow,
  latestLoops,
  listEvents,
  listFindings,
  pendingAsk,
  qaScratchDir,
  runStage,
  type BoardRunInfo,
} from './runs'
import type { prepareWorktree } from './worktrees'

const conflictCheck = vi.hoisted(() => ({ fail: false }))

vi.mock('./delta', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./delta')>()
  return {
    ...actual,
    mergeConflicts: (...args: Parameters<typeof actual.mergeConflicts>) =>
      conflictCheck.fail ? Promise.resolve(null) : actual.mergeConflicts(...args),
  }
})

const migrations = resolve(__dirname, '../../../drizzle')

async function setup(count = 1) {
  const userData = await mkdtemp(join(tmpdir(), 'prism-runner-'))
  const ctx: Ctx = {
    db: openDb(':memory:', migrations),
    userData,
    builtinSkillsDir: '',
    log: () => {},
    skillsChanged: () => {},
  }
  const repo = ctx.db
    .insert(repos)
    .values({
      owner: 'acme',
      name: 'app',
      localPath: '/code/app',
      worktreeRoot: '/code/app-worktrees',
      addedAt: 0,
    })
    .returning()
    .get()
  const skillDir = join(userData, 'skills/pr-review')
  await mkdir(skillDir, { recursive: true })
  await writeFile(join(skillDir, 'SKILL.md'), '---\nname: pr-review\n---\nReview carefully.\n')
  const skill = ctx.db
    .insert(skills)
    .values({
      name: 'pr-review',
      description: 'Review',
      mode: 'custom',
      path: skillDir,
      contentHash: 'x',
    })
    .returning()
    .get()
  for (const stage of ['review', 'qa', 'test-plan', 'address', 'draft-replies']) {
    ctx.db
      .insert(stageBindings)
      .values({ scope: 'global', stage, skillId: skill.id, validatedAt: 1 })
      .run()
  }
  setSetting(ctx.db, 'agent', { agent: 'claude', model: 'claude-opus-5-5' })
  const ids = Array.from(
    { length: count },
    (_, index) =>
      ctx.db
        .insert(prs)
        .values({
          repoId: repo.id,
          nodeId: `PR_${index}`,
          number: index + 1,
          title: `Change ${index + 1}`,
          url: `https://github.com/acme/app/pull/${index + 1}`,
          author: 'someone',
          isDraft: false,
          state: 'OPEN',
          headRef: `feature-${index}`,
          headOid: 'head1',
          baseRef: 'main',
          baseOid: 'base1',
          ciState: 'none',
          additions: 1,
          deletions: 1,
          changedFiles: 1,
          reviewRequested: true,
          myRole: 'reviewer',
          derivedStage: 'to-review',
          stageSince: 0,
          createdAt: 0,
          updatedAt: 0,
          syncedAt: 0,
        })
        .returning()
        .get().id,
  )
  return { ctx, ids }
}

let threadNodes: unknown[] = []
let reviewNodes: unknown[] = []

const answeredNode = (id: string) => {
  const node = threadNode(id, false)
  return {
    ...node,
    comments: {
      totalCount: 2,
      nodes: [
        ...node.comments.nodes,
        { ...node.comments.nodes[0]!, id: `${id}-r`, body: 'Fixed.', viewerDidAuthor: true },
      ],
    },
  }
}

const threadNode = (id: string, isResolved: boolean) => ({
  id,
  isResolved,
  isOutdated: false,
  path: `src/${id}.ts`,
  line: 4,
  originalLine: 4,
  comments: {
    totalCount: 1,
    nodes: [
      {
        id: `${id}-c`,
        body: `Please fix ${id}`,
        createdAt: '2026-11-01T10:00:00Z',
        url: `https://github.com/acme/app/pull/1#${id}`,
        author: { login: 'reviewer', avatarUrl: '' },
      },
    ],
  },
})

const api: GithubApi = {
  graphql: async <T>(query: string) =>
    (query.includes('query Threads')
      ? {
          node: {
            reviews: { nodes: reviewNodes },
            comments: { nodes: [] },
            reviewThreads: {
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: threadNodes,
            },
          },
        }
      : { node: null }) as T,
  graphqlPartial: async <T>() => ({ data: { node: null } as T, errors: [] }),
  probe: async () => ({ status: 200, etag: null }),
  rate: async () => null,
} as unknown as GithubApi

const prepare: typeof prepareWorktree = async (_options, pr) => ({
  path: `/code/app-worktrees/pr-${pr.number}`,
  branch: pr.headRef,
  remote: 'origin',
  baseRemote: 'origin',
  created: true,
  headOid: 'head1',
  current: true,
  warning: null,
})

const ok = (sessionId: string, total = 1): SegmentResult => ({
  sessionId,
  tokensIn: 100 * total,
  tokensOut: 20 * total,
  costUsd: 0.01 * total,
  error: null,
})

function makeRunner(
  ctx: Ctx,
  run: (input: SegmentInput) => Promise<SegmentResult>,
  agentEnv: RunnerDeps['agentEnv'] = async () => ({ env: {}, executable: null }),
  prepareWith: typeof prepareWorktree = prepare,
  startMerge?: RunnerDeps['startMerge'],
  linear?: RunnerDeps['linear'],
) {
  const adapter: AgentAdapter = { run: vi.fn<AgentAdapter['run']>(run) }
  const runs: Run[] = []
  const events: RunEvent[] = []
  const runner = createRunner({
    ctx,
    api,
    adapters: { claude: adapter },
    emit: {
      run: (item) => runs.push(item),
      event: (item) => events.push(item),
      prsChanged: () => {},
    },
    agentEnv,
    prepare: prepareWith,
    startMerge,
    linear,
  })
  return { runner, adapter, runs, events }
}

async function until(check: () => boolean) {
  for (let tries = 0; tries < 200; tries += 1) {
    if (check()) return
    await new Promise((done) => setTimeout(done, 5))
  }
  throw new Error('timed out')
}

const finding = {
  path: 'src/a.ts',
  line: 3,
  side: 'RIGHT' as const,
  severity: 'blocking' as const,
  title: 'Null check',
  body: 'This can be null.',
}

describe('agent runner', () => {
  it('runs three reviews in parallel and moves cards through agent columns', async () => {
    const { ctx, ids } = await setup(3)
    let inFlight = 0
    let peak = 0
    let release!: () => void
    const gate = new Promise<void>((done) => (release = done))
    const { runner, adapter } = makeRunner(ctx, async (input) => {
      inFlight += 1
      peak = Math.max(peak, inFlight)
      input.onSession(`session-${input.cwd}`)
      input.tools.progress('Reading the diff')
      await gate
      await input.tools.reportFindings(
        { verdict: 'request_changes', summary: 'One bug.', dimensions: [] },
        [finding],
      )
      inFlight -= 1
      return ok(`session-${input.cwd}`)
    })

    const started = ids.map((prId) => runner.start({ prId, stage: 'review' }))
    await until(() => inFlight === 3)
    expect(peak).toBe(3)
    expect(listPrs(ctx).map((pr) => [pr.stage, pr.run?.progress])).toEqual([
      ['reviewing', 'Reading the diff'],
      ['reviewing', 'Reading the diff'],
      ['reviewing', 'Reading the diff'],
    ])
    expect(() => runner.start({ prId: ids[0]!, stage: 'review' })).toThrow('already in progress')

    release()
    await until(() => started.every((run) => getRun(ctx, run.id).status === 'done'))
    const first = getRun(ctx, started[0]!.id)
    expect(first).toMatchObject({
      report: { verdict: 'request_changes' },
      sessionId: 'session-/code/app-worktrees/pr-1',
      worktreePath: '/code/app-worktrees/pr-1',
      tokensIn: 100,
      costUsd: 0.01,
    })
    expect(listFindings(ctx, first.id)).toHaveLength(1)
    expect(listPrs(ctx).map((pr) => pr.stage)).toEqual(['reviewing', 'reviewing', 'reviewing'])
    expect(listPrs(ctx)[0]!.run).toMatchObject({ verdict: 'request_changes', findings: 1 })
    const prompt = vi
      .mocked(adapter.run)
      .mock.calls.find(([input]) => input.cwd.endsWith('pr-1'))![0]
    expect(prompt.prompt).toContain('Review carefully.')
    expect(prompt.prompt).toContain('acme/app#1')
    expect(prompt.readOnly).toBe(true)
    expect(prompt.systemAppend).toContain('Never commit')
    expect(prompt.projectRoot).toBe('/code/app')
  })

  it('pauses on a question and resumes the same session with the answer', async () => {
    const { ctx, ids } = await setup()
    const waiting: boolean[] = []
    const { runner, adapter, events } = makeRunner(ctx, async (input) => {
      if (!input.resume) {
        input.tools.askUser({ question: 'Include tests?', options: ['Yes', 'No'] })
        waiting.push(input.tools.isWaiting())
        return ok('s1')
      }
      await input.tools.reportFindings({ verdict: 'approve', summary: 'Fine.', dimensions: [] }, [])
      return ok('s1', 2)
    })
    const run = runner.start({ prId: ids[0]!, stage: 'review' })
    await until(() => getRun(ctx, run.id).status === 'needs_you')
    const pending = getRun(ctx, run.id)
    expect(pending.ask).toMatchObject({ prompt: 'Include tests?', options: ['Yes', 'No'] })
    expect(listPrs(ctx)[0]).toMatchObject({
      stage: 'needs-you',
      run: { ask: { prompt: 'Include tests?' } },
    })

    runner.answer({ askId: pending.ask!.id, answer: 'Yes' })
    await until(() => getRun(ctx, run.id).status === 'done')
    const resumed = vi.mocked(adapter.run).mock.calls[1]![0]
    expect(resumed.resume).toBe('s1')
    expect(resumed.prompt).toContain('Include tests?')
    expect(resumed.prompt).toContain('Yes')
    expect(getRun(ctx, run.id)).toMatchObject({ tokensIn: 200, ask: null })
    expect(events.map((event) => event.kind)).toContain('answer')
    expect(() => runner.answer({ askId: pending.ask!.id, answer: 'No' })).toThrow(
      'already answered',
    )
    expect(waiting).toEqual([true])
  })

  it('notes why a run started when the caller gives a reason', async () => {
    const { ctx, ids } = await setup()
    const { runner, events } = makeRunner(ctx, async (input) => {
      await input.tools.reportFindings({ verdict: 'approve', summary: 'Fine.', dimensions: [] }, [])
      return ok('s1')
    })
    const run = runner.start({ prId: ids[0]!, stage: 'review', note: 'Started automatically.' })
    await until(() => getRun(ctx, run.id).status === 'done')
    const notes = events.filter((item) => item.runId === run.id && item.kind === 'note')
    expect(notes[0]?.payload).toEqual({ text: 'Started automatically.' })
  })

  it('tells the started hook about each new run, once', async () => {
    const { ctx, ids } = await setup()
    const started = vi.fn<(run: Run) => void>()
    const runner = createRunner({
      ctx,
      api,
      adapters: {
        claude: {
          run: async (input) => {
            await input.tools.reportFindings(
              { verdict: 'approve', summary: 'Fine.', dimensions: [] },
              [],
            )
            return ok('s1')
          },
        },
      },
      emit: { run: () => {}, event: () => {}, prsChanged: () => {}, started },
      agentEnv: async () => ({ env: {}, executable: null }),
      prepare,
    })
    const run = runner.start({ prId: ids[0]!, stage: 'review' })
    await until(() => getRun(ctx, run.id).status === 'done')
    expect(started.mock.calls).toEqual([[run]])
  })

  it('keeps a posted review when a follow-up reports findings again', async () => {
    const { ctx, ids } = await setup()
    const answers: string[] = []
    const { runner } = makeRunner(ctx, async (input) => {
      if (!input.resume) {
        await input.tools.reportFindings(
          { verdict: 'comment', summary: 'One nit.', dimensions: [] },
          [finding],
        )
        return ok('s1')
      }
      answers.push(
        await Promise.resolve()
          .then(() =>
            input.tools.reportFindings(
              { verdict: 'approve', summary: 'Fine.', dimensions: [] },
              [],
            ),
          )
          .catch((error: Error) => error.message),
      )
      return ok('s1', 2)
    })
    const run = runner.start({ prId: ids[0]!, stage: 'review' })
    await until(() => getRun(ctx, run.id).status === 'done')
    ctx.db.insert(postGates).values({ runId: run.id, kind: 'review', postedAt: 1 }).run()

    runner.followUp({ runId: run.id, message: 'Why is this only a nit?' })
    await until(() => getRun(ctx, run.id).status === 'done' && answers.length === 1)
    expect(answers[0]).toContain('already posted')
    expect(getRun(ctx, run.id).report?.verdict).toBe('comment')
    expect(listFindings(ctx, run.id)).toHaveLength(1)
    expect(getRun(ctx, run.id).gate).toEqual({ postedAt: 1, skippedAt: null, mode: null })
  })

  it('records a QA report, gives the agent a scratch folder and leaves the card in place', async () => {
    const { ctx, ids } = await setup()
    const { runner, adapter } = makeRunner(ctx, async (input) => {
      input.tools.reportQa({
        result: 'partial',
        summary: 'Tests pass; the app was not started.',
        report: '## QA test: Partially tested\n\nTests pass.\n\n_Drafted by AI with Claude._',
      })
      return ok('s1')
    })
    const run = runner.start({ prId: ids[0]!, stage: 'qa' })
    await until(() => getRun(ctx, run.id).status === 'done')
    const input = vi.mocked(adapter.run).mock.calls[0]![0]
    const scratch = qaScratchDir(ctx.userData, run.id)
    expect(input.readOnly).toBe(true)
    expect(input.scratchDir).toBe(scratch)
    expect(input.extraDirs).toContain(scratch)
    expect(input.prompt).toContain('prism_report_qa')
    expect(input.prompt).toContain(`scratch folder ${scratch}`)
    expect((await stat(scratch)).isDirectory()).toBe(true)
    expect(getRun(ctx, run.id).qa).toEqual({
      result: 'partial',
      summary: 'Tests pass; the app was not started.',
      report: '## QA test: Partially tested\n\nTests pass.',
    })
    const card = listPrs(ctx)[0]!
    expect(card.stage).toBe('to-review')
    expect(card.run).toMatchObject({ id: run.id, stage: 'qa', qaResult: 'partial' })
  })

  it('refuses a new QA report once the report is posted', async () => {
    const { ctx, ids } = await setup()
    const answers: string[] = []
    const report = { result: 'passed' as const, summary: 'All good.', report: 'Tested.' }
    const { runner } = makeRunner(ctx, async (input) => {
      if (!input.resume) {
        input.tools.reportQa(report)
        return ok('s1')
      }
      try {
        input.tools.reportQa({ ...report, result: 'failed' })
      } catch (error) {
        answers.push((error as Error).message)
      }
      return ok('s1', 2)
    })
    const run = runner.start({ prId: ids[0]!, stage: 'qa' })
    await until(() => getRun(ctx, run.id).status === 'done')
    ctx.db.insert(postGates).values({ runId: run.id, kind: 'qa', postedAt: 1 }).run()
    runner.followUp({ runId: run.id, message: 'Did you run the e2e tests?' })
    await until(() => getRun(ctx, run.id).status === 'done' && answers.length === 1)
    expect(answers[0]).toContain('already posted')
    expect(getRun(ctx, run.id).qa?.result).toBe('passed')
  })

  it('refuses a QA report from a run of another stage', async () => {
    const { ctx, ids } = await setup()
    const answers: string[] = []
    const { runner } = makeRunner(ctx, async (input) => {
      try {
        input.tools.reportQa({ result: 'passed', summary: 'Fine.', report: 'Tested.' })
      } catch (error) {
        answers.push((error as Error).message)
      }
      await input.tools.reportFindings({ verdict: 'approve', summary: 'Fine.', dimensions: [] }, [])
      return ok('s1')
    })
    const run = runner.start({ prId: ids[0]!, stage: 'review' })
    await until(() => getRun(ctx, run.id).status === 'done')
    expect(answers[0]).toContain('only for QA test runs')
    expect(getRun(ctx, run.id).qa).toBeNull()
  })

  it('refuses draft replies from a run that cannot post them', async () => {
    const { ctx, ids } = await setup()
    const answers: string[] = []
    const { runner } = makeRunner(ctx, async (input) => {
      try {
        input.tools.draftReplies([{ threadId: 'T1', body: 'Fixing it in this PR.' }])
      } catch (error) {
        answers.push((error as Error).message)
      }
      await input.tools.reportFindings({ verdict: 'approve', summary: 'Fine.', dimensions: [] }, [])
      return ok('s1')
    })
    const run = runner.start({ prId: ids[0]!, stage: 'review' })
    await until(() => getRun(ctx, run.id).status === 'done')
    expect(answers[0]).toContain('only Address and Draft replies runs')
    expect(getRun(ctx, run.id).replies).toEqual([])
  })

  it('nudges a QA run that ends without its report', async () => {
    const { ctx, ids } = await setup()
    const { runner, adapter } = makeRunner(ctx, async () => ok('s'))
    const run = runner.start({ prId: ids[0]!, stage: 'qa' })
    await until(() => getRun(ctx, run.id).status === 'failed')
    expect(vi.mocked(adapter.run).mock.calls[1]![0].prompt).toContain('prism_report_qa')
  })

  it('nudges once for a missing report, then fails', async () => {
    const { ctx, ids } = await setup()
    const { runner, adapter } = makeRunner(ctx, async () => ok('s'))
    const run = runner.start({ prId: ids[0]!, stage: 'review' })
    await until(() => getRun(ctx, run.id).status === 'failed')
    expect(adapter.run).toHaveBeenCalledTimes(2)
    expect(vi.mocked(adapter.run).mock.calls[1]![0].prompt).toContain('prism_report_findings')
    expect(getRun(ctx, run.id).error).toContain('without calling prism_report_findings')
    expect(listPrs(ctx)[0]!.stage).toBe('to-review')
  })

  it('records agent errors and cancels running work', async () => {
    const { ctx, ids } = await setup(2)
    const { runner } = makeRunner(ctx, async (input) => {
      if (input.cwd.endsWith('pr-1')) return { ...ok('s'), error: 'rate limited' }
      await new Promise((done) => input.signal.addEventListener('abort', done))
      return ok('s')
    })
    const failing = runner.start({ prId: ids[0]!, stage: 'review' })
    const slow = runner.start({ prId: ids[1]!, stage: 'review' })
    await until(() => getRun(ctx, failing.id).status === 'failed')
    expect(getRun(ctx, failing.id).error).toBe('rate limited')
    await until(() => runner.isActive(slow.id) && getRun(ctx, slow.id).status === 'running')
    runner.cancel(slow.id)
    await until(() => !runner.isActive(slow.id))
    expect(getRun(ctx, slow.id).status).toBe('cancelled')
    expect(
      listEvents(ctx, slow.id)
        .filter((event) => event.kind === 'status')
        .at(-1),
    ).toMatchObject({
      payload: { status: 'cancelled' },
    })
  })

  it('resumes interrupted runs after a restart', async () => {
    const { ctx, ids } = await setup()
    let calls = 0
    const first = makeRunner(ctx, async (input) => {
      calls += 1
      input.onSession('s9')
      await new Promise(() => {})
      return ok('s9')
    })
    const run = first.runner.start({ prId: ids[0]!, stage: 'review' })
    await until(() => getRun(ctx, run.id).sessionId === 's9')

    const second = makeRunner(ctx, async (input) => {
      await input.tools.reportFindings({ verdict: 'comment', summary: 'Ok.', dimensions: [] }, [])
      return ok(input.resume ?? 'new')
    })
    second.runner.resumeAll()
    await until(() => getRun(ctx, run.id).status === 'done')
    const call = vi.mocked(second.adapter.run).mock.calls[0]![0]
    expect(call.resume).toBe('s9')
    expect(call.prompt).toContain('restarted')
    expect(calls).toBe(1)
  })

  it('hands the selected review threads to address runs', async () => {
    const { ctx, ids } = await setup(2)
    threadNodes = [
      threadNode('T1', false),
      threadNode('T2', false),
      threadNode('T3', true),
      answeredNode('T4'),
    ]
    const { runner, adapter } = makeRunner(ctx, async (input) => {
      input.tools.reportChanges({
        threads: [{ threadId: 'T1', action: 'fix' }],
        filesTouched: ['src/T1.ts'],
        checks: [],
      })
      input.tools.draftReplies([{ threadId: 'T1', body: 'Done.' }])
      return ok('s')
    })
    const all = runner.start({ prId: ids[0]!, stage: 'address' })
    const picked = runner.start({ prId: ids[1]!, stage: 'address', threadIds: ['T2'] })
    await until(() => [all, picked].every((run) => getRun(ctx, run.id).status === 'done'))
    expect(getRun(ctx, all.id).threadIds).toEqual(['T1', 'T2'])
    expect(getRun(ctx, picked.id).threadIds).toEqual(['T2'])
    const prompt = (pr: number) =>
      vi.mocked(adapter.run).mock.calls.find(([input]) => input.cwd.endsWith(`pr-${pr}`))![0]
    expect(prompt(1).prompt).toContain('Thread `T1`')
    expect(prompt(1).prompt).toContain('Thread `T2`')
    expect(prompt(1).prompt).not.toContain('Thread `T3`')
    expect(prompt(1).prompt).not.toContain('Thread `T4`')
    expect(prompt(2).prompt).toContain('Thread `T2`')
    expect(prompt(2).prompt).not.toContain('Thread `T1`')
    expect(prompt(1).readOnly).toBe(false)
    expect(getRun(ctx, all.id)).toMatchObject({
      changes: { threads: [{ threadId: 'T1', action: 'fix' }] },
      replies: [{ threadId: 'T1', body: 'Done.' }],
    })
  })

  it('fails an address run on a worktree that does not contain the pull request head', async () => {
    const { ctx, ids } = await setup()
    threadNodes = [threadNode('T1', false)]
    const stale: typeof prepareWorktree = async (options, pr) => ({
      ...(await prepare(options, pr)),
      current: false,
      warning: 'Worktree is at old1, the pull request head is head2',
    })
    const { runner, adapter } = makeRunner(ctx, async () => ok('s'), undefined, stale)
    const run = runner.start({ prId: ids[0]!, stage: 'address' })
    await until(() => getRun(ctx, run.id).status === 'failed')
    expect(getRun(ctx, run.id).error).toBe(
      'Worktree is at old1, the pull request head is head2. Address runs start from the pull request head, so their changes can be pushed.',
    )
    expect(adapter.run).not.toHaveBeenCalled()
  })

  it('fails an address run while a base merge is in progress in the worktree', async () => {
    const { ctx, ids } = await setup()
    threadNodes = [threadNode('T1', false)]
    const adapter: AgentAdapter = { run: vi.fn<AgentAdapter['run']>(async () => ok('s')) }
    const runner = createRunner({
      ctx,
      api,
      adapters: { claude: adapter },
      emit: { run: () => {}, event: () => {}, prsChanged: () => {} },
      agentEnv: async () => ({ env: {}, executable: null }),
      prepare,
      merging: async () => true,
    })
    const run = runner.start({ prId: ids[0]!, stage: 'address' })
    await until(() => getRun(ctx, run.id).status === 'failed')
    expect(getRun(ctx, run.id).error).toMatch(
      /^A base merge from Resolve conflicts is in progress in \/code\/app-worktrees\/pr-1\. Finish it/,
    )
    expect(adapter.run).not.toHaveBeenCalled()
  })

  it('hands review findings posted in the body to address runs', async () => {
    const { ctx, ids } = await setup()
    threadNodes = [threadNode('T9', true)]
    const prompts: string[] = []
    const { runner } = makeRunner(ctx, async (input) => {
      prompts.push(input.prompt)
      if (input.stage === 'review') {
        await input.tools.reportFindings({ verdict: 'comment', summary: 'One.', dimensions: [] }, [
          finding,
        ])
      } else {
        input.tools.reportChanges({ threads: [], filesTouched: [], checks: [] })
      }
      return ok('s')
    })
    const review = runner.start({ prId: ids[0]!, stage: 'review' })
    await until(() => getRun(ctx, review.id).status === 'done' && !runner.isActive(review.id))
    const posted = listFindings(ctx, review.id)[0]!
    ctx.db
      .insert(postGates)
      .values({ runId: review.id, kind: 'review', ghReviewId: 'PRR_1', postedAt: 1 })
      .run()
    ctx.db.update(findings).set({ ghCommentId: 'PRR_1' }).run()

    const address = runner.start({ prId: ids[0]!, stage: 'address' })
    await until(() => getRun(ctx, address.id).status === 'done' && !runner.isActive(address.id))
    expect(getRun(ctx, address.id).bodyFindings).toEqual([
      { id: posted.id, path: 'src/a.ts', line: 3, title: 'Null check' },
    ])
    expect(prompts.at(-1)).toContain(`### Finding \`finding:${posted.id}\` · src/a.ts:3 [blocking]`)
    expect(prompts.at(-1)).not.toContain('No review threads were selected')

    ctx.db.update(findings).set({ status: 'resolved' }).run()
    const empty = runner.start({ prId: ids[0]!, stage: 'address' })
    await until(() => getRun(ctx, empty.id).status === 'failed')
    expect(getRun(ctx, empty.id).error).toBe(
      'There are no review threads or review findings waiting for an answer',
    )
  })

  it('hands a review that requests changes in its body only to address runs', async () => {
    const { ctx, ids } = await setup()
    threadNodes = [threadNode('T9', true)]
    reviewNodes = [
      {
        id: 'PRR_9',
        state: 'CHANGES_REQUESTED',
        body: 'Please move the legacy tests to tests-next.',
        submittedAt: '2026-11-02T10:00:00Z',
        url: 'https://github.com/acme/app/pull/1#pullrequestreview-9',
        viewerDidAuthor: false,
        author: { __typename: 'User', login: 'octocat', avatarUrl: '' },
        comments: { totalCount: 0 },
      },
    ]
    const prompts: string[] = []
    const { runner } = makeRunner(ctx, async (input) => {
      prompts.push(input.prompt)
      input.tools.reportChanges({
        threads: [{ threadId: 'review:PRR_9', action: 'fix' }],
        filesTouched: [],
        checks: [],
      })
      input.tools.draftReplies([{ threadId: 'review:PRR_9', body: 'Moved them.' }])
      return ok('s')
    })
    const run = runner.start({ prId: ids[0]!, stage: 'address' })
    await until(() => getRun(ctx, run.id).status === 'done' && !runner.isActive(run.id))
    reviewNodes = []
    expect(getRun(ctx, run.id).threadIds).toEqual(['review:PRR_9'])
    expect(prompts[0]).toContain('### Review `review:PRR_9` · @octocat requested changes')
    expect(prompts[0]).toContain('> Please move the legacy tests to tests-next.')
    expect(getRun(ctx, run.id).replies).toEqual([{ threadId: 'review:PRR_9', body: 'Moved them.' }])
  })

  it('fails draft replies when every thread is resolved or already answered', async () => {
    const { ctx, ids } = await setup()
    threadNodes = [threadNode('T9', true), answeredNode('T8')]
    const { runner, adapter } = makeRunner(ctx, async () => ok('s'))
    const run = runner.start({ prId: ids[0]!, stage: 'draft-replies' })
    await until(() => getRun(ctx, run.id).status === 'failed')
    expect(getRun(ctx, run.id).error).toBe('There are no review threads waiting for an answer')
    expect(adapter.run).not.toHaveBeenCalled()
  })

  it('continues a finished run with a follow-up message', async () => {
    const { ctx, ids } = await setup()
    const { runner, adapter, events } = makeRunner(ctx, async (input) => {
      const verdict = input.resume ? 'approve' : 'comment'
      await input.tools.reportFindings({ verdict, summary: 'Checked.', dimensions: [] }, [])
      return ok('s5')
    })
    const run = runner.start({ prId: ids[0]!, stage: 'review' })
    await until(() => getRun(ctx, run.id).status === 'done')
    expect(listPrs(ctx)[0]!.stage).toBe('reviewing')
    runner.dismiss(run.id)
    expect(listPrs(ctx)[0]!.stage).toBe('to-review')

    const next = runner.followUp({ runId: run.id, message: 'Also check the docs' })
    expect(next).toMatchObject({ status: 'running', dismissedAt: null, endedAt: null })
    await until(() => getRun(ctx, run.id).status === 'done')
    const call = vi.mocked(adapter.run).mock.calls[1]![0]
    expect(call).toMatchObject({ resume: 's5', prompt: 'Also check the docs' })
    expect(getRun(ctx, run.id).report?.verdict).toBe('approve')
    expect(listPrs(ctx)[0]!.stage).toBe('reviewing')
    expect(events.find((event) => event.kind === 'message')?.payload).toEqual({
      text: 'Also check the docs',
    })
  })

  it('guards dismiss and follow-up', async () => {
    const { ctx, ids } = await setup()
    const { runner } = makeRunner(ctx, async (input) => {
      await new Promise((done) => input.signal.addEventListener('abort', done))
      return { ...ok('s'), sessionId: null }
    })
    const run = runner.start({ prId: ids[0]!, stage: 'review' })
    await until(() => runner.isActive(run.id) && getRun(ctx, run.id).status === 'running')
    expect(() => runner.dismiss(run.id)).toThrow('Stop the run')
    expect(() => runner.followUp({ runId: run.id, message: 'x' })).toThrow('still in progress')
    expect(() => setPrStage(ctx, { id: ids[0]!, stage: 'changes-requested' })).toThrow(
      'Stop the agent run',
    )
    runner.cancel(run.id)
    await until(() => !runner.isActive(run.id))
    expect(() => runner.followUp({ runId: run.id, message: 'x' })).toThrow('no agent session')
    expect(runner.dismiss(run.id).dismissedAt).not.toBeNull()
  })

  it('merges the base before a resolve conflicts run, which needs no skill', async () => {
    const { ctx, ids } = await setup()
    const startMerge = vi.fn<NonNullable<RunnerDeps['startMerge']>>(async (_cwd, base) => ({
      base,
      baseOid: 'base2',
      conflicts: ['AGENTS.md', 'src/a.ts'],
      resumed: false,
    }))
    const { runner, adapter, events } = makeRunner(
      ctx,
      async (input) => {
        input.tools.reportChanges({
          threads: [],
          filesTouched: ['AGENTS.md', 'src/a.ts'],
          checks: [{ command: 'pnpm test', ok: true }],
          summary: 'Kept both sides.',
        })
        return ok('s')
      },
      undefined,
      prepare,
      startMerge,
    )
    const run = runner.start({ prId: ids[0]!, stage: 'resolve-conflicts' })
    await until(() => getRun(ctx, run.id).status === 'done')
    expect(startMerge).toHaveBeenCalledWith('/code/app-worktrees/pr-1', 'origin/main')
    const input = vi.mocked(adapter.run).mock.calls[0]![0]
    expect(input.readOnly).toBe(false)
    expect(input.prompt).toContain('## Merge in progress')
    expect(input.prompt).toContain('- `AGENTS.md`\n- `src/a.ts`')
    expect(input.prompt).toContain('`prism_report_changes` with `threads: []`')
    expect(getRun(ctx, run.id)).toMatchObject({ skillName: null, changes: { threads: [] } })
    expect(getRunRow(ctx, run.id).reviewedBaseOid).toBe('base2')
    expect(events.map((item) => item.payload.text)).toContain(
      'Merged origin/main (base2) into the worktree without committing: 2 files to resolve (AGENTS.md, src/a.ts).',
    )
  })

  it('fails a resolve conflicts run when the base cannot be merged', async () => {
    const { ctx, ids } = await setup()
    const startMerge = vi.fn<NonNullable<RunnerDeps['startMerge']>>(async () => {
      throw new Error('The branch already contains origin/main, so there is nothing to merge')
    })
    const { runner, adapter } = makeRunner(ctx, async () => ok('s'), undefined, prepare, startMerge)
    const run = runner.start({ prId: ids[0]!, stage: 'resolve-conflicts' })
    await until(() => getRun(ctx, run.id).status === 'failed')
    expect(getRun(ctx, run.id).error).toBe(
      'The branch already contains origin/main, so there is nothing to merge',
    )
    expect(getRun(ctx, run.id).worktreePath).toBe('/code/app-worktrees/pr-1')
    expect(adapter.run).not.toHaveBeenCalled()
  })

  it('refuses to start without a bound skill', async () => {
    const { ctx, ids } = await setup()
    const { runner } = makeRunner(ctx, async () => ok('s'))
    expect(() => runner.start({ prId: ids[0]!, stage: 're-review' })).toThrow('No skill is bound')
  })

  it('closes the open question when a waiting run is stopped', async () => {
    const { ctx, ids } = await setup()
    const waiting: boolean[] = []
    const { runner } = makeRunner(ctx, async (input) => {
      if (!input.resume) {
        input.tools.askUser({ question: 'Which base?' })
        return ok('s1')
      }
      waiting.push(input.tools.isWaiting())
      await input.tools.reportFindings({ verdict: 'comment', summary: 'Ok.', dimensions: [] }, [])
      return ok('s1', 2)
    })
    const run = runner.start({ prId: ids[0]!, stage: 'review' })
    await until(() => getRun(ctx, run.id).status === 'needs_you')
    const ask = getRun(ctx, run.id).ask!
    runner.cancel(run.id)
    expect(pendingAsk(ctx, run.id)).toBeNull()
    expect(() => runner.answer({ askId: ask.id, answer: 'main' })).toThrow('already answered')
    runner.followUp({ runId: run.id, message: 'Use main and finish' })
    await until(() => getRun(ctx, run.id).status === 'done')
    expect(waiting).toEqual([false])
  })

  it('refuses a second question while one is open', async () => {
    const { ctx, ids } = await setup()
    const replies: string[] = []
    const { runner } = makeRunner(ctx, async (input) => {
      replies.push(input.tools.askUser({ question: 'First?' }))
      replies.push(input.tools.askUser({ question: 'Second?' }))
      return ok('s1')
    })
    const run = runner.start({ prId: ids[0]!, stage: 'review' })
    await until(() => getRun(ctx, run.id).status === 'needs_you')
    expect(replies[1]).toContain('already waiting')
    expect(getRun(ctx, run.id).ask?.prompt).toBe('First?')
  })

  it('dismisses earlier finished runs along with the verdict', async () => {
    const { ctx, ids } = await setup()
    const { runner } = makeRunner(ctx, async (input) => {
      await input.tools.reportFindings({ verdict: 'comment', summary: 'Ok.', dimensions: [] }, [])
      return ok('s')
    })
    const first = runner.start({ prId: ids[0]!, stage: 'review' })
    await until(() => getRun(ctx, first.id).status === 'done' && !runner.isActive(first.id))
    const second = runner.start({ prId: ids[0]!, stage: 'review' })
    await until(() => getRun(ctx, second.id).status === 'done' && !runner.isActive(second.id))
    expect(listPrs(ctx)[0]).toMatchObject({ stage: 'reviewing', run: { id: second.id } })
    runner.dismiss(second.id)
    expect(listPrs(ctx)[0]).toMatchObject({ stage: 'to-review', run: null })
    expect(getRun(ctx, first.id).dismissedAt).not.toBeNull()
  })

  it('keeps the verdict when a run of another stage is dismissed', async () => {
    const { ctx, ids } = await setup()
    const { runner } = makeRunner(ctx, async (input) => {
      if (input.stage === 'test-plan') return { ...ok('s'), error: 'rate limited' }
      await input.tools.reportFindings({ verdict: 'comment', summary: 'Ok.', dimensions: [] }, [])
      return ok('s')
    })
    const review = runner.start({ prId: ids[0]!, stage: 'review' })
    await until(() => getRun(ctx, review.id).status === 'done' && !runner.isActive(review.id))
    const plan = runner.start({ prId: ids[0]!, stage: 'test-plan' })
    await until(() => getRun(ctx, plan.id).status === 'failed' && !runner.isActive(plan.id))
    runner.dismiss(plan.id)
    expect(getRun(ctx, plan.id).dismissedAt).not.toBeNull()
    expect(getRun(ctx, review.id).dismissedAt).toBeNull()
    expect(listPrs(ctx)[0]).toMatchObject({ stage: 'reviewing', run: { id: review.id } })
  })

  it('keeps the verdict when a failed re-review is dismissed', async () => {
    const { ctx, ids } = await setup()
    const skill = ctx.db.select().from(skills).get()!
    ctx.db
      .insert(stageBindings)
      .values({ scope: 'global', stage: 're-review', skillId: skill.id, validatedAt: 1 })
      .run()
    const { runner } = makeRunner(ctx, async (input) => {
      if (input.stage === 're-review') return { ...ok('s'), error: 'rate limited' }
      await input.tools.reportFindings({ verdict: 'comment', summary: 'Ok.', dimensions: [] }, [])
      return ok('s')
    })
    const review = runner.start({ prId: ids[0]!, stage: 'review' })
    await until(() => getRun(ctx, review.id).status === 'done' && !runner.isActive(review.id))
    const again = runner.start({ prId: ids[0]!, stage: 're-review' })
    await until(() => getRun(ctx, again.id).status === 'failed' && !runner.isActive(again.id))
    runner.dismiss(again.id)
    expect(getRun(ctx, again.id).dismissedAt).not.toBeNull()
    expect(getRun(ctx, review.id).dismissedAt).toBeNull()
    expect(listPrs(ctx)[0]).toMatchObject({ stage: 'reviewing', run: { id: review.id } })
  })

  it('blocks pushes to the clone remotes and hands the shell context to the agent', async () => {
    const { ctx, ids } = await setup()
    const clone = await mkdtemp(join(tmpdir(), 'prism-clone-'))
    execFileSync('git', ['init', '-q', clone])
    const inClone = (...args: string[]) => execFileSync('git', ['-C', clone, ...args])
    inClone('remote', 'add', 'origin', 'https://github.com/acme/app.git')
    inClone('remote', 'add', 'mirror', 'https://example.com/acme/app.git')
    inClone('config', 'remote.mirror.pushurl', 'https://example.com/acme/push.git')
    ctx.db.update(repos).set({ localPath: clone }).run()
    const shell = { aliases: new Map([['g', 'git']]), functions: new Map<string, string>() }
    const { runner, adapter, events } = makeRunner(
      ctx,
      async (input) => {
        await input.tools.reportFindings({ verdict: 'comment', summary: 'Ok.', dimensions: [] }, [])
        return ok('s')
      },
      async () => ({ env: {}, executable: null, shell }),
    )
    const run = runner.start({ prId: ids[0]!, stage: 'review' })
    await until(() => getRun(ctx, run.id).status === 'done' && !runner.isActive(run.id))
    const input = vi.mocked(adapter.run).mock.calls[0]![0]
    expect(input.shell).toBe(shell)
    const blocked = Object.entries(input.env)
      .filter(([key]) => key.startsWith('GIT_CONFIG_VALUE_'))
      .map(([, value]) => value)
    expect(blocked).toContain('https://github.com/acme/app.git')
    const notes = events.filter((item) => item.kind === 'note').map((item) => item.payload.text)
    expect(notes).toContainEqual(
      expect.stringContaining(
        'remote mirror: pushes to it go to https://example.com/acme/push.git',
      ),
    )
  })

  it('notes a failed shell probe in the transcript', async () => {
    const { ctx, ids } = await setup()
    const { runner, events } = makeRunner(
      ctx,
      async (input) => {
        await input.tools.reportFindings({ verdict: 'comment', summary: 'Ok.', dimensions: [] }, [])
        return ok('s')
      },
      async () => ({ env: {}, executable: null, shell: null, shellError: 'timed out' }),
    )
    const run = runner.start({ prId: ids[0]!, stage: 'review' })
    await until(() => getRun(ctx, run.id).status === 'done' && !runner.isActive(run.id))
    const notes = events.filter((item) => item.kind === 'note').map((item) => item.payload.text)
    expect(notes).toContainEqual(expect.stringContaining('could not read your shell aliases'))
  })

  it('gives re-reviews the open findings of earlier reviews and the last reviewed head', async () => {
    const { ctx, ids } = await setup()
    const skill = ctx.db.select().from(skills).get()!
    ctx.db
      .insert(stageBindings)
      .values({ scope: 'global', stage: 're-review', skillId: skill.id, validatedAt: 1 })
      .run()
    let firstId = 0
    let reReviews = 0
    const { runner, adapter } = makeRunner(ctx, async (input) => {
      if (input.stage === 're-review') {
        reReviews += 1
        if (reReviews === 1) {
          input.tools.reportPriorStatus([{ findingId: firstId, status: 'resolved' }])
          await input.tools.reportFindings(
            { verdict: 'comment', summary: 'One more.', dimensions: [] },
            [{ ...finding, title: 'Missing test' }],
          )
        } else {
          await input.tools.reportFindings(
            { verdict: 'approve', summary: 'Fine.', dimensions: [] },
            [],
          )
        }
      } else {
        const review = input.stage === 'review'
        await input.tools.reportFindings(
          { verdict: review ? 'request_changes' : 'comment', summary: 'Done.', dimensions: [] },
          review ? [finding] : [],
        )
      }
      return ok('s')
    })
    const runAndWait = async (stage: Stage) => {
      const run = runner.start({ prId: ids[0]!, stage })
      await until(() => getRun(ctx, run.id).status === 'done' && !runner.isActive(run.id))
      return run
    }
    const review = await runAndWait('review')
    firstId = listFindings(ctx, review.id)[0]!.id
    await runAndWait('test-plan')
    await runAndWait('re-review')
    await runAndWait('re-review')
    const prompts = vi
      .mocked(adapter.run)
      .mock.calls.map(([input]) => input)
      .filter((input) => input.stage === 're-review')
      .map((input) => input.prompt)
    expect(prompts[0]).toContain('Null check (open)')
    expect(prompts[0]).toContain('Nothing new to review since the last PRism review at head1')
    expect(prompts[1]).toContain('Missing test (open)')
    expect(prompts[1]).not.toContain('Null check')
  })

  it('refuses findings on lines outside the pull request diff', async () => {
    const { ctx, ids } = await setup()
    const dir = await mkdtemp(join(tmpdir(), 'prism-diff-'))
    const sh = (...args: string[]) =>
      execFileSync('git', ['-C', dir, ...args], {
        encoding: 'utf8',
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Octo',
          GIT_AUTHOR_EMAIL: 'octo@example.com',
          GIT_COMMITTER_NAME: 'Octo',
          GIT_COMMITTER_EMAIL: 'octo@example.com',
          GIT_CONFIG_GLOBAL: '/dev/null',
        },
      }).trim()
    execFileSync('git', ['init', '-q', '-b', 'main', dir])
    await mkdir(join(dir, 'src'))
    const rows = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`)
    await writeFile(join(dir, 'src/a.ts'), `${rows.join('\n')}\n`)
    sh('add', '-A')
    sh('commit', '-qm', 'base')
    const base = sh('rev-parse', 'HEAD')
    rows[2] = 'changed 3'
    await writeFile(join(dir, 'src/a.ts'), `${rows.join('\n')}\n`)
    sh('commit', '-qam', 'change')
    const head = sh('rev-parse', 'HEAD')
    ctx.db.update(prs).set({ baseOid: base }).run()
    const replies: string[] = []
    const { runner } = makeRunner(
      ctx,
      async (input) => {
        const report = { verdict: 'comment' as const, summary: 'Done.', dimensions: [] }
        for (const line of [25, 3]) {
          try {
            replies.push(await input.tools.reportFindings(report, [{ ...finding, line }]))
          } catch (error) {
            replies.push(`error: ${(error as Error).message}`)
          }
        }
        return ok('s')
      },
      undefined,
      async () => ({
        path: dir,
        branch: 'feature',
        remote: 'origin',
        baseRemote: 'origin',
        created: true,
        headOid: head,
        current: true,
        warning: null,
      }),
    )
    const run = runner.start({ prId: ids[0]!, stage: 'review' })
    await until(() => getRun(ctx, run.id).status === 'done' && !runner.isActive(run.id))
    expect(replies[0]).toContain('Nothing was recorded')
    expect(replies[0]).toContain('- src/a.ts:25 (RIGHT) Null check')
    expect(replies[1]).toContain('Recorded the comment verdict with 1 finding(s).')
    expect(listFindings(ctx, run.id).map((item) => item.line)).toEqual([3])
  })

  it('notes an unchecked conflict only once a verdict is recorded', async () => {
    const { ctx, ids } = await setup()
    const dir = await mkdtemp(join(tmpdir(), 'prism-unchecked-'))
    const sh = (...args: string[]) =>
      execFileSync('git', ['-C', dir, ...args], {
        encoding: 'utf8',
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Octo',
          GIT_AUTHOR_EMAIL: 'octo@example.com',
          GIT_COMMITTER_NAME: 'Octo',
          GIT_COMMITTER_EMAIL: 'octo@example.com',
          GIT_CONFIG_GLOBAL: '/dev/null',
        },
      }).trim()
    execFileSync('git', ['init', '-q', '-b', 'main', dir])
    await mkdir(join(dir, 'src'))
    const rows = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`)
    await writeFile(join(dir, 'src/a.ts'), `${rows.join('\n')}\n`)
    sh('add', '-A')
    sh('commit', '-qm', 'base')
    const base = sh('rev-parse', 'HEAD')
    rows[2] = 'changed 3'
    await writeFile(join(dir, 'src/a.ts'), `${rows.join('\n')}\n`)
    sh('commit', '-qam', 'change')
    const head = sh('rev-parse', 'HEAD')
    ctx.db.update(prs).set({ baseOid: base }).run()
    const note =
      'PRism could not check whether the pull request conflicts with its base, so the verdict was recorded without that check.'
    const replies: string[] = []
    let notesAfterRefusal: string[] = []
    conflictCheck.fail = true
    try {
      const { runner, events } = makeRunner(
        ctx,
        async (input) => {
          const report = { verdict: 'approve' as const, summary: 'Done.', dimensions: [] }
          for (const line of [25, 3]) {
            try {
              replies.push(await input.tools.reportFindings(report, [{ ...finding, line }]))
            } catch (error) {
              replies.push(`error: ${(error as Error).message}`)
            }
            if (line === 25) {
              notesAfterRefusal = events
                .filter((item) => item.kind === 'note')
                .map((item) => String(item.payload.text))
            }
          }
          return ok('s')
        },
        undefined,
        async () => ({
          path: dir,
          branch: 'feature',
          remote: 'origin',
          baseRemote: 'origin',
          created: true,
          headOid: head,
          warning: null,
          current: true,
        }),
      )
      const run = runner.start({ prId: ids[0]!, stage: 'review' })
      await until(() => getRun(ctx, run.id).status === 'done' && !runner.isActive(run.id))
      expect(replies[0]).toContain('Nothing was recorded')
      expect(notesAfterRefusal).not.toContain(note)
      expect(replies[1]).toContain('Recorded the approve verdict')
      const notes = events.filter((item) => item.kind === 'note').map((item) => item.payload.text)
      expect(notes.filter((text) => text === note)).toHaveLength(1)
    } finally {
      conflictCheck.fail = false
    }
  })

  it('refuses a GO verdict while the pull request conflicts with its base', async () => {
    const { ctx, ids } = await setup()
    const dir = await mkdtemp(join(tmpdir(), 'prism-conflict-'))
    const sh = (...args: string[]) =>
      execFileSync('git', ['-C', dir, ...args], {
        encoding: 'utf8',
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'Octo',
          GIT_AUTHOR_EMAIL: 'octo@example.com',
          GIT_COMMITTER_NAME: 'Octo',
          GIT_COMMITTER_EMAIL: 'octo@example.com',
          GIT_CONFIG_GLOBAL: '/dev/null',
        },
      }).trim()
    execFileSync('git', ['init', '-q', '-b', 'main', dir])
    await writeFile(join(dir, 'a.txt'), 'one\n')
    sh('add', '-A')
    sh('commit', '-qm', 'base')
    sh('checkout', '-qb', 'feature')
    await writeFile(join(dir, 'a.txt'), 'two\n')
    sh('commit', '-qam', 'feature')
    const head = sh('rev-parse', 'HEAD')
    sh('checkout', '-q', 'main')
    await writeFile(join(dir, 'a.txt'), 'three\n')
    sh('commit', '-qam', 'main')
    sh('update-ref', 'refs/remotes/origin/main', 'main')
    sh('checkout', '-q', 'feature')
    let prompt = ''
    const replies: string[] = []
    const { runner, events } = makeRunner(
      ctx,
      async (input) => {
        prompt = input.prompt
        for (const verdict of ['approve', 'comment'] as const) {
          try {
            replies.push(
              await input.tools.reportFindings({ verdict, summary: 'Done.', dimensions: [] }, []),
            )
          } catch (error) {
            replies.push(`error: ${(error as Error).message}`)
          }
        }
        return ok('s')
      },
      undefined,
      async () => ({
        path: dir,
        branch: 'feature',
        remote: 'origin',
        baseRemote: 'origin',
        created: true,
        headOid: head,
        warning: null,
        current: true,
      }),
    )
    const run = runner.start({ prId: ids[0]!, stage: 'review' })
    await until(() => getRun(ctx, run.id).status === 'done' && !runner.isActive(run.id))
    expect(prompt).toContain('## Merge conflicts')
    expect(prompt).toContain('conflicts with `origin/main` in `a.txt`')
    expect(replies[0]).toContain('the verdict cannot be approve')
    expect(replies[1]).toContain('Recorded the comment verdict')
    expect(getRun(ctx, run.id).report?.verdict).toBe('comment')
    const notes = events.filter((item) => item.kind === 'note').map((item) => item.payload.text)
    expect(notes).toContain(
      'The pull request conflicts with main in a.txt, so a GO verdict is refused until the conflicts are resolved.',
    )

    let afterRestart = ''
    const restarted = makeRunner(ctx, async (input) => {
      afterRestart = await Promise.resolve()
        .then(() =>
          input.tools.reportFindings({ verdict: 'approve', summary: 'Done.', dimensions: [] }, []),
        )
        .catch((error: Error) => error.message)
      return ok('s')
    })
    restarted.runner.followUp({ runId: run.id, message: 'Approve it now' })
    await until(() => afterRestart !== '' && !restarted.runner.isActive(run.id))
    expect(afterRestart).toContain('the verdict cannot be approve')
    expect(getRun(ctx, run.id).report?.verdict).toBe('comment')
  })

  it('notes a conflict check that could not run', async () => {
    const { ctx, ids } = await setup()
    const { runner, events } = makeRunner(ctx, async (input) => {
      await input.tools.reportFindings({ verdict: 'approve', summary: 'Done.', dimensions: [] }, [])
      return ok('s')
    })
    const run = runner.start({ prId: ids[0]!, stage: 'review' })
    await until(() => getRun(ctx, run.id).status === 'done' && !runner.isActive(run.id))
    expect(getRun(ctx, run.id).report?.verdict).toBe('approve')
    const notes = events.filter((item) => item.kind === 'note').map((item) => item.payload.text)
    expect(notes).toContain(
      'PRism could not check whether the pull request conflicts with its base, so the verdict was recorded without that check.',
    )
  })

  it('keeps a different finding on the same code as an open one', async () => {
    const { ctx, ids } = await setup()
    const dir = await mkdtemp(join(tmpdir(), 'prism-repeat-'))
    await mkdir(join(dir, 'src'))
    const rows = Array.from({ length: 60 }, (_, index) => `line ${index + 1}`)
    await writeFile(join(dir, 'src/a.ts'), `${rows.join('\n')}\n`)
    const skill = ctx.db.select().from(skills).get()!
    ctx.db
      .insert(stageBindings)
      .values({ scope: 'global', stage: 're-review', skillId: skill.id, validatedAt: 1 })
      .run()
    const { runner } = makeRunner(
      ctx,
      async (input) => {
        const items =
          input.stage === 'review'
            ? [finding]
            : [
                { ...finding, title: 'Unescaped HTML' },
                { ...finding, line: 50 },
                { ...finding, line: 4 },
              ]
        await input.tools.reportFindings(
          { verdict: 'comment', summary: 'Done.', dimensions: [] },
          items,
        )
        return ok('s')
      },
      undefined,
      async (options, pr) => ({ ...(await prepare(options, pr)), path: dir }),
    )
    const runAndWait = async (stage: Stage) => {
      const run = runner.start({ prId: ids[0]!, stage })
      await until(() => getRun(ctx, run.id).status === 'done' && !runner.isActive(run.id))
      return run
    }
    await runAndWait('review')
    const again = await runAndWait('re-review')
    expect(listFindings(ctx, again.id).map((item) => [item.title, item.line])).toEqual([
      ['Unescaped HTML', 3],
      ['Null check', 50],
    ])
  })

  it('drops findings that repeat an open earlier finding', async () => {
    const { ctx, ids } = await setup()
    const skill = ctx.db.select().from(skills).get()!
    ctx.db
      .insert(stageBindings)
      .values({ scope: 'global', stage: 're-review', skillId: skill.id, validatedAt: 1 })
      .run()
    const replies: string[] = []
    const { runner } = makeRunner(ctx, async (input) => {
      const items =
        input.stage === 'review'
          ? [finding]
          : [
              { ...finding, line: 40, title: `  ${finding.title.toUpperCase()} ` },
              { ...finding, title: 'Missing test' },
            ]
      replies.push(
        await input.tools.reportFindings(
          { verdict: 'comment', summary: 'Done.', dimensions: [] },
          items,
        ),
      )
      return ok('s')
    })
    const runAndWait = async (stage: Stage) => {
      const run = runner.start({ prId: ids[0]!, stage })
      await until(() => getRun(ctx, run.id).status === 'done' && !runner.isActive(run.id))
      return run
    }
    const review = await runAndWait('review')
    const earlier = listFindings(ctx, review.id)[0]!
    const again = await runAndWait('re-review')
    expect(listFindings(ctx, again.id).map((item) => item.title)).toEqual(['Missing test'])
    expect(replies[1]).toContain(`Dropped 1 that repeat open findings`)
    expect(replies[1]).toContain(`= #${earlier.id}`)
    expect(
      listEvents(ctx, again.id).some((event) =>
        String(event.payload.text).startsWith('Dropped 1 finding(s) already reported'),
      ),
    ).toBe(true)
    expect(
      listEvents(ctx, again.id).some((event) =>
        String(event.payload.text).startsWith('No new commits since the last review'),
      ),
    ).toBe(true)
  })

  it('counts session cost once across resumed segments', async () => {
    const { ctx, ids } = await setup()
    const { runner } = makeRunner(ctx, async (input) => {
      await input.tools.reportFindings({ verdict: 'comment', summary: 'Ok.', dimensions: [] }, [])
      return input.resume ? ok('s7', 3) : ok('s7', 2)
    })
    const run = runner.start({ prId: ids[0]!, stage: 'review' })
    await until(() => getRun(ctx, run.id).status === 'done' && !runner.isActive(run.id))
    expect(getRun(ctx, run.id).costUsd).toBeCloseTo(0.02)
    runner.followUp({ runId: run.id, message: 'Again' })
    await until(() => getRun(ctx, run.id).status === 'done' && !runner.isActive(run.id))
    expect(getRun(ctx, run.id)).toMatchObject({ tokensIn: 300, tokensOut: 60 })
    expect(getRun(ctx, run.id).costUsd).toBeCloseTo(0.03)
    const spent = ctx.db.select().from(agentUsage).where(eq(agentUsage.runId, run.id)).all()
    expect(spent.map(({ stage, tokensIn, tokensOut }) => ({ stage, tokensIn, tokensOut }))).toEqual(
      [
        { stage: 'review', tokensIn: 200, tokensOut: 40 },
        { stage: 'review', tokensIn: 100, tokensOut: 20 },
      ],
    )
    expect(spent.map((row) => row.costUsd)).toEqual([expect.closeTo(0.02), expect.closeTo(0.01)])
  })

  it('refuses follow-ups and new runs while a stopped run winds down', async () => {
    const { ctx, ids } = await setup()
    let finish!: () => void
    const wound = new Promise<void>((done) => (finish = done))
    const { runner } = makeRunner(ctx, async (input) => {
      input.onSession('s3')
      await new Promise((done) => input.signal.addEventListener('abort', done))
      await wound
      return ok('s3')
    })
    const run = runner.start({ prId: ids[0]!, stage: 'review' })
    await until(
      () => getRun(ctx, run.id).status === 'running' && getRun(ctx, run.id).sessionId !== null,
    )
    runner.cancel(run.id)
    expect(getRun(ctx, run.id).status).toBe('cancelled')
    expect(() => runner.followUp({ runId: run.id, message: 'x' })).toThrow('still stopping')
    expect(() => runner.start({ prId: ids[0]!, stage: 'review' })).toThrow('still stopping')
    finish()
    await until(() => !runner.isActive(run.id))
    expect(runner.followUp({ runId: run.id, message: 'x' }).status).toBe('running')
    runner.cancel(run.id)
    await until(() => !runner.isActive(run.id))
  })

  it('keeps the skill a run started with when the stage is rebound', async () => {
    const { ctx, ids } = await setup()
    const other = ctx.db
      .insert(skills)
      .values({
        name: 'other',
        description: 'x',
        mode: 'custom',
        path: '/nowhere',
        contentHash: 'y',
      })
      .returning()
      .get()
    const { runner, adapter } = makeRunner(ctx, async (input) => {
      await input.tools.reportFindings({ verdict: 'comment', summary: 'Ok.', dimensions: [] }, [])
      return ok('s')
    })
    const run = runner.start({ prId: ids[0]!, stage: 'review' })
    ctx.db.update(stageBindings).set({ skillId: other.id }).run()
    await until(() => getRun(ctx, run.id).status === 'done')
    expect(vi.mocked(adapter.run).mock.calls[0]![0].prompt).toContain('Review carefully.')
  })

  it('fails a run whose skill was removed from the library', async () => {
    const { ctx, ids } = await setup()
    const { runner, adapter } = makeRunner(ctx, async () => ok('s'))
    const run = runner.start({ prId: ids[0]!, stage: 'review' })
    ctx.db.delete(stageBindings).run()
    ctx.db.delete(skills).run()
    await until(() => getRun(ctx, run.id).status === 'failed')
    expect(getRun(ctx, run.id).error).toContain('pr-review is no longer in the library')
    expect(adapter.run).not.toHaveBeenCalled()
  })

  it('stops the runs of a repository before it is removed', async () => {
    const { ctx, ids } = await setup(2)
    const { runner } = makeRunner(ctx, async (input) => {
      await new Promise((done) => input.signal.addEventListener('abort', done))
      return ok('s')
    })
    const started = ids.map((prId) => runner.start({ prId, stage: 'review' }))
    await until(() =>
      started.every((run) => runner.isActive(run.id) && getRun(ctx, run.id).status === 'running'),
    )
    runner.cancelForRepo(9999)
    expect(started.map((run) => getRun(ctx, run.id).status)).toEqual(['running', 'running'])
    runner.cancelForRepo(ctx.db.select().from(repos).get()!.id)
    expect(started.map((run) => getRun(ctx, run.id).status)).toEqual(['cancelled', 'cancelled'])
    await until(() => started.every((run) => !runner.isActive(run.id)))
  })

  it('survives its pull request disappearing mid-run', async () => {
    const { ctx, ids } = await setup()
    let finish!: () => void
    const gate = new Promise<void>((done) => (finish = done))
    const { runner } = makeRunner(ctx, async () => {
      await gate
      return ok('s')
    })
    const run = runner.start({ prId: ids[0]!, stage: 'review' })
    await until(() => getRun(ctx, run.id).status === 'running')
    ctx.db.delete(prs).run()
    finish()
    await until(() => !runner.isActive(run.id))
    expect(listPrs(ctx)).toEqual([])
    expect(() => getRun(ctx, run.id)).toThrow('not found')
  })

  it('flags a verdict made on an older head', async () => {
    const { ctx, ids } = await setup()
    const { runner } = makeRunner(ctx, async (input) => {
      await input.tools.reportFindings({ verdict: 'approve', summary: 'Ok.', dimensions: [] }, [])
      return ok('s')
    })
    const run = runner.start({ prId: ids[0]!, stage: 'review' })
    await until(() => getRun(ctx, run.id).status === 'done')
    expect(listPrs(ctx)[0]!.run).toMatchObject({ stale: false })
    ctx.db.update(prs).set({ headOid: 'head2' }).run()
    expect(listPrs(ctx)[0]).toMatchObject({ stage: 'reviewing', run: { stale: true } })
  })
})

describe('review loop', () => {
  async function closedGate(ctx: Ctx, prId: number, stage: Stage, kind: 'review' | 'replies') {
    const run = ctx.db
      .insert(runTable)
      .values({ prId, stage, agent: 'claude', model: 'm', status: 'done', createdAt: 1 })
      .returning()
      .get()
    ctx.db.insert(postGates).values({ runId: run.id, kind, postedAt: run.id }).run()
  }

  it('hands my pull request back to reviewers after replies are posted', async () => {
    const { ctx, ids } = await setup(2)
    ctx.db.update(prs).set({ myRole: 'author' }).where(eq(prs.id, ids[0]!)).run()
    for (const id of ids) {
      await closedGate(ctx, id, 'review', 'review')
      await closedGate(ctx, id, 'draft-replies', 'replies')
    }
    const loops = latestLoops(ctx)
    expect(loops.get(ids[0]!)?.kind).toBe('handback')
    expect(loops.get(ids[1]!)?.kind).toBe('review')
  })

  it('keeps the review stage across base merges PRism pushed', async () => {
    const { ctx, ids } = await setup(2)
    const insert = (prId: number, stage: Stage, kind: 'review' | 'conflicts', at: number) => {
      const run = ctx.db
        .insert(runTable)
        .values({
          prId,
          stage,
          agent: 'claude',
          model: 'm',
          status: 'done',
          createdAt: at,
          reviewedHeadOid: 'h1',
        })
        .returning()
        .get()
      ctx.db
        .insert(postGates)
        .values({
          runId: run.id,
          kind,
          mode: 'submit',
          event: 'comment',
          postedAt: at,
          postedHeadOid: kind === 'review' ? 'h1' : 'h2',
        })
        .run()
    }
    ctx.db.update(prs).set({ myRole: 'author', headOid: 'h2', unresolvedThreads: 2 }).run()
    for (const id of ids) insert(id, 'review', 'review', 10)
    insert(ids[0]!, 'resolve-conflicts', 'conflicts', 20)
    const loops = latestLoops(ctx)
    expect(loops.get(ids[0]!)).toMatchObject({ reviewedHeadOid: 'h2', postedHeadOid: 'h2' })
    expect(loops.get(ids[1]!)).toMatchObject({ reviewedHeadOid: 'h1', postedHeadOid: 'h1' })
    const stages = new Map(listPrs(ctx).map((pr) => [pr.id, pr.stage]))
    expect(stages.get(ids[0]!)).toBe('changes-requested')
    expect(stages.get(ids[1]!)).toBe('re-review')
  })

  it('carries the review head only through base merges pushed after it from that head', async () => {
    const { ctx, ids } = await setup()
    const add = (
      stage: Stage,
      kind: 'review' | 'conflicts',
      at: number,
      from: string,
      to: string,
    ) => {
      const run = ctx.db
        .insert(runTable)
        .values({
          prId: ids[0]!,
          stage,
          agent: 'claude',
          model: 'm',
          status: 'done',
          createdAt: at,
          reviewedHeadOid: from,
        })
        .returning()
        .get()
      ctx.db
        .insert(postGates)
        .values({ runId: run.id, kind, postedAt: at, postedHeadOid: to })
        .run()
    }
    add('review', 'review', 10, 'h1', 'h1')
    add('resolve-conflicts', 'conflicts', 5, 'h1', 'h2')
    add('resolve-conflicts', 'conflicts', 20, 'h0', 'h3')
    expect(latestLoops(ctx).get(ids[0]!)).toMatchObject({ postedHeadOid: 'h1' })
    add('resolve-conflicts', 'conflicts', 30, 'h1', 'h4')
    add('resolve-conflicts', 'conflicts', 40, 'h4', 'h5')
    expect(latestLoops(ctx).get(ids[0]!)).toMatchObject({ postedHeadOid: 'h5' })
  })
})

describe('run stage overlay', () => {
  const open = { state: 'OPEN', myReviewAt: null }
  it('maps runs to agent columns', () => {
    expect(runStage('reviews', { stage: 'review', status: 'running', endedAt: null }, open)).toBe(
      'reviewing',
    )
    expect(runStage('reviews', { stage: 're-review', status: 'done', endedAt: 10 }, open)).toBe(
      'reviewing',
    )
    expect(
      runStage(
        'reviews',
        { stage: 'review', status: 'done', endedAt: 10 },
        { state: 'OPEN', myReviewAt: 20 },
      ),
    ).toBeNull()
    expect(
      runStage(
        'reviews',
        { stage: 'review', status: 'done', endedAt: 10 },
        { state: 'MERGED', myReviewAt: null },
      ),
    ).toBeNull()
    expect(runStage('mine', { stage: 'address', status: 'queued', endedAt: null }, open)).toBe(
      'addressing',
    )
    expect(runStage('mine', { stage: 'address', status: 'done', endedAt: 5 }, open)).toBe(
      'addressing',
    )
    expect(runStage('mine', { stage: 'resolve-conflicts', status: 'done', endedAt: 5 }, open)).toBe(
      'addressing',
    )
    expect(runStage('mine', { stage: 'review', status: 'needs_you', endedAt: null }, open)).toBe(
      'needs-you',
    )
    expect(runStage('reviews', { stage: 'review', status: 'failed', endedAt: 5 }, open)).toBeNull()
  })

  it('keeps a verdict visible while another stage runs', () => {
    const info = (
      id: number,
      stage: BoardRunInfo['stage'],
      status: BoardRunInfo['status'],
      endedAt: number | null = 10,
    ): BoardRunInfo => ({
      id,
      stage,
      status,
      progress: null,
      error: null,
      verdict: null,
      qaResult: null,
      findings: 0,
      ask: null,
      endedAt,
      reviewedHeadOid: null,
      gateClosed: false,
    })
    const review = info(1, 'review', 'done')
    const plan = info(2, 'test-plan', 'running', null)
    const failed = info(3, 'test-plan', 'failed')
    expect(
      boardRunFor(
        'reviews',
        { latest: plan, active: plan, reviewed: review, addressed: null },
        open,
      ),
    ).toEqual({ stage: 'reviewing', run: plan })
    expect(
      boardRunFor(
        'reviews',
        { latest: failed, active: null, reviewed: review, addressed: null },
        open,
      ),
    ).toEqual({ stage: 'reviewing', run: review })
    expect(
      boardRunFor(
        'reviews',
        { latest: failed, active: null, reviewed: null, addressed: null },
        open,
      ),
    ).toEqual({ stage: null, run: failed })
    expect(
      boardRunFor(
        'mine',
        { latest: review, active: null, reviewed: review, addressed: null },
        open,
      ),
    ).toEqual({ stage: 'reviewing', run: review })
  })
})

describe('Linear tools', () => {
  it('drafts issues through PRism and reads Linear for the agent', async () => {
    const { ctx, ids } = await setup()
    type Linear = NonNullable<RunnerDeps['linear']>
    const linear = {
      draft: vi.fn<Linear['draft']>(async (_runId, input) => ({
        issue: { title: input.title } as LinearIssue,
        replaced: false,
        notes: ['Unknown labels left out: X.'],
      })),
      getIssue: vi.fn<Linear['getIssue']>(async (id) => `# ${id}`),
      search: vi.fn<Linear['search']>(async () => '- ENG-1 [Todo] Retries'),
    }
    const replies: string[] = []
    const { runner } = makeRunner(
      ctx,
      async (input) => {
        replies.push(await input.tools.draftIssue({ title: 'Retry storms', description: 'x' }))
        replies.push(await input.tools.readLinearIssue('ENG-3'))
        replies.push(await input.tools.searchLinear({ query: 'retry' }))
        await input.tools.reportFindings(
          { verdict: 'comment', summary: 'Fine.', dimensions: [] },
          [],
        )
        return ok('s')
      },
      undefined,
      prepare,
      undefined,
      linear,
    )
    const run = runner.start({ prId: ids[0]!, stage: 'review' })
    await until(() => getRun(ctx, run.id).status === 'done')
    expect(linear.draft).toHaveBeenCalledWith(run.id, { title: 'Retry storms', description: 'x' })
    expect(linear.search).toHaveBeenCalledWith({ query: 'retry' })
    expect(replies).toEqual([
      'Saved the Linear issue draft "Retry storms". The user reviews it and creates it in Linear from PRism. Unknown labels left out: X.',
      '# ENG-3',
      '- ENG-1 [Todo] Retries',
    ])
  })

  it('tells the agent when PRism has no Linear service', async () => {
    const { ctx, ids } = await setup()
    let error: unknown = null
    const { runner } = makeRunner(ctx, async (input) => {
      error = await input.tools.draftIssue({ title: 'T', description: '' }).catch((e) => e)
      await input.tools.reportFindings({ verdict: 'comment', summary: 'Fine.', dimensions: [] }, [])
      return ok('s')
    })
    const run = runner.start({ prId: ids[0]!, stage: 'review' })
    await until(() => getRun(ctx, run.id).status === 'done')
    expect(String(error)).toContain('Linear is not available')
  })
})
