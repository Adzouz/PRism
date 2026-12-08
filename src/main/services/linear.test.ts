import { resolve } from 'node:path'
import { eq } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { aiTag } from '@shared/domain'
import { openDb } from '../db/client'
import { getSetting } from '../db/settings'
import { findings, prs, repos, settings } from '../db/schema'
import type { Ctx } from './context'
import { createLinear, type Secrets } from './linear'
import { createRun, getRun, saveReview } from './runs'

const migrations = resolve(__dirname, '../../../drizzle')

type Handler = (variables: Record<string, unknown>) => unknown

const teamsData = {
  teams: {
    nodes: [
      { id: 'team-eng', key: 'ENG', name: 'Engineering' },
      { id: 'team-ops', key: 'OPS', name: 'Operations' },
    ],
  },
  issueLabels: {
    nodes: [
      { id: 'label-bug', name: 'Bug', color: '#f00', isGroup: false, team: null },
      { id: 'label-group', name: 'Area', color: '#0f0', isGroup: true, team: null },
      { id: 'label-api', name: 'API', color: '#00f', isGroup: false, team: { id: 'team-eng' } },
      { id: 'label-infra', name: 'Infra', color: '#ff0', isGroup: false, team: { id: 'team-ops' } },
    ],
  },
}

function setup(
  options: { handlers?: Record<string, Handler>; available?: boolean; connected?: boolean } = {},
) {
  const ctx: Ctx = {
    db: openDb(':memory:', migrations),
    userData: '',
    builtinSkillsDir: '',
    log: () => {},
    skillsChanged: () => {},
  }
  const repoId = ctx.db
    .insert(repos)
    .values({ owner: 'acme', name: 'app', addedAt: 0 })
    .returning()
    .get().id
  const prId = ctx.db
    .insert(prs)
    .values({
      repoId,
      nodeId: 'PR_42',
      number: 42,
      title: 'Add retries',
      url: 'https://github.com/acme/app/pull/42',
      author: 'octocat',
      isDraft: false,
      state: 'OPEN',
      headRef: 'retries',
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
    .get().id
  const runId = createRun(ctx, {
    prId,
    stage: 'review',
    skillId: null,
    skillName: null,
    agent: 'claude',
    model: 'claude-opus-5-5',
  }).id

  const calls: { op: string; variables: Record<string, unknown>; auth: string | undefined }[] = []
  const handlers: Record<string, Handler> = {
    PrismViewer: () => ({ viewer: { name: 'Octo Cat', organization: { name: 'Acme' } } }),
    PrismTeams: () => teamsData,
    ...options.handlers,
  }
  const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as {
      query: string
      variables: Record<string, unknown>
    }
    const op = /(?:query|mutation) (\w+)/.exec(body.query)![1]!
    const headers = init?.headers as Record<string, string>
    calls.push({ op, variables: body.variables, auth: headers.Authorization })
    const handler = handlers[op]
    if (!handler)
      return Response.json({ errors: [{ message: `Unexpected ${op}` }] }, { status: 400 })
    const result = handler(body.variables)
    return result instanceof Response ? result : Response.json({ data: result })
  })
  const secrets: Secrets = {
    available: () => options.available ?? true,
    encrypt: (value) => `enc:${value}`,
    decrypt: (value) => value.replace(/^enc:/, ''),
  }
  const changed = vi.fn<(runId: number) => void>()
  const linear = createLinear({ ctx, secrets, fetch: fetchImpl, changed })
  if (options.connected ?? true) {
    ctx.db
      .insert(settings)
      .values({
        key: 'linear',
        valueJson: JSON.stringify({ key: 'enc:lin_api_test', user: 'Octo Cat', workspace: 'Acme' }),
      })
      .run()
  }
  const setRepo = (teamId: string | null, labelIds: string[] = []) =>
    ctx.db
      .update(repos)
      .set({ linearTeamId: teamId, linearLabelsJson: JSON.stringify(labelIds) })
      .where(eq(repos.id, repoId))
      .run()
  return { ctx, linear, calls, changed, runId, prId, setRepo, fetchImpl }
}

const stored = (ctx: Ctx) =>
  getSetting(ctx.db, 'linear', z.object({ key: z.string() }).nullable(), null)

describe('connect', () => {
  it('checks the key with Linear, sends it without Bearer and stores it encrypted', async () => {
    const { ctx, linear, calls } = setup({ connected: false })
    expect(linear.status()).toEqual({
      connected: false,
      user: null,
      workspace: null,
      canStoreKey: true,
    })
    const status = await linear.connect('  lin_api_new  ')
    expect(calls).toEqual([{ op: 'PrismViewer', variables: {}, auth: 'lin_api_new' }])
    expect(status).toEqual({
      connected: true,
      user: 'Octo Cat',
      workspace: 'Acme',
      canStoreKey: true,
    })
    expect(stored(ctx)).toEqual({ key: 'enc:lin_api_new' })
  })

  it('stores nothing when Linear refuses the key', async () => {
    const { ctx, linear } = setup({
      connected: false,
      handlers: {
        PrismViewer: () =>
          Response.json(
            {
              errors: [
                {
                  message: 'Authentication required',
                  extensions: { type: 'authentication error' },
                },
              ],
            },
            { status: 400 },
          ),
      },
    })
    await expect(linear.connect('lin_api_bad')).rejects.toThrow('Linear refused the API key')
    expect(stored(ctx)).toBeNull()
  })

  it('refuses to store the key when the Mac cannot encrypt it', async () => {
    const { linear, calls } = setup({ connected: false, available: false })
    await expect(linear.connect('lin_api_new')).rejects.toThrow('cannot encrypt')
    expect(calls).toEqual([])
  })

  it('forgets the key on disconnect', async () => {
    const { ctx, linear } = setup()
    expect(linear.disconnect().connected).toBe(false)
    expect(stored(ctx)).toBeNull()
    await expect(linear.teams()).rejects.toThrow('Linear is not connected')
  })
})

describe('teams', () => {
  it('lists teams with their labels and the workspace labels, without label groups, cached', async () => {
    const { linear, calls } = setup()
    const teams = await linear.teams()
    expect(teams).toEqual([
      {
        id: 'team-eng',
        key: 'ENG',
        name: 'Engineering',
        labels: [
          { id: 'label-api', name: 'API', color: '#00f' },
          { id: 'label-bug', name: 'Bug', color: '#f00' },
        ],
      },
      {
        id: 'team-ops',
        key: 'OPS',
        name: 'Operations',
        labels: [
          { id: 'label-bug', name: 'Bug', color: '#f00' },
          { id: 'label-infra', name: 'Infra', color: '#ff0' },
        ],
      },
    ])
    await linear.teams()
    expect(calls.filter((call) => call.op === 'PrismTeams')).toHaveLength(1)
  })
})

describe('agent drafts', () => {
  it("uses the repository's team and labels and shows the draft on the run", async () => {
    const { ctx, linear, runId, setRepo, changed } = setup()
    setRepo('team-eng', ['label-api'])
    const { issue, replaced, notes } = await linear.draft(runId, {
      title: ' Retry storms ',
      description: 'Retries have no backoff.',
      priority: 'high',
      labels: ['bug'],
    })
    expect(replaced).toBe(false)
    expect(notes).toEqual([])
    expect(issue).toMatchObject({
      title: 'Retry storms',
      teamId: 'team-eng',
      priority: 'high',
      labelIds: ['label-api', 'label-bug'],
      status: 'draft',
      findingId: null,
    })
    expect(changed).toHaveBeenCalledWith(runId)
    expect(getRun(ctx, runId).issues).toEqual([issue])
  })

  it('takes the team the agent names and keeps only the default labels that team has', async () => {
    const { linear, runId, setRepo } = setup()
    setRepo('team-eng', ['label-api', 'label-bug'])
    const { issue, notes } = await linear.draft(runId, {
      title: 'Disk alerts',
      description: '',
      team: 'ops',
      labels: ['Infra', 'Nope'],
    })
    expect(issue.teamId).toBe('team-ops')
    expect(issue.labelIds).toEqual(['label-bug', 'label-infra'])
    expect(notes).toEqual(['Unknown labels left out: Nope.'])
  })

  it('notes an unknown team and replaces a draft with the same title', async () => {
    const { ctx, linear, runId } = setup()
    const first = await linear.draft(runId, { title: 'Flaky test', description: 'One', team: 'QA' })
    expect(first.issue.teamId).toBeNull()
    expect(first.notes).toEqual(['No Linear team matches "QA", so the user picks one.'])
    const second = await linear.draft(runId, { title: 'flaky test', description: 'Two' })
    expect(second.replaced).toBe(true)
    expect(second.issue.id).toBe(first.issue.id)
    expect(getRun(ctx, runId).issues.map((item) => item.description)).toEqual(['Two'])
  })

  it('keeps the draft when Linear is not connected and tells the agent', async () => {
    const { linear, runId, calls, setRepo } = setup({ connected: false })
    setRepo('team-eng')
    const { issue, notes } = await linear.draft(runId, { title: 'Later', description: 'x' })
    expect(issue.teamId).toBe('team-eng')
    expect(notes.join(' ')).toContain('Settings → Linear')
    expect(calls).toEqual([])
  })
})

describe('drafts from findings', () => {
  it('prefills the draft from the finding once', () => {
    const { ctx, linear, runId, setRepo } = setup()
    setRepo('team-eng', ['label-bug'])
    saveReview(ctx, runId, { verdict: 'comment', summary: 'ok', dimensions: [] }, [
      {
        path: 'src/retry.ts',
        line: 12,
        side: 'RIGHT',
        severity: 'nit',
        title: 'Name the constant',
        body: 'Magic number.',
        suggestion: 'const MAX_RETRIES = 3',
      },
    ])
    const findingId = ctx.db.select().from(findings).get()!.id
    const issue = linear.draftFromFinding(findingId)
    expect(issue).toMatchObject({
      findingId,
      title: 'Name the constant',
      teamId: 'team-eng',
      labelIds: ['label-bug'],
      priority: 'low',
    })
    expect(issue.description).toBe(
      [
        'Magic number.',
        '```\nconst MAX_RETRIES = 3\n```',
        'Found in `src/retry.ts:12` while reviewing [acme/app#42](https://github.com/acme/app/pull/42).',
      ].join('\n\n'),
    )
    expect(linear.draftFromFinding(findingId).id).toBe(issue.id)
    expect(getRun(ctx, runId).issues).toHaveLength(1)
  })
})

describe('create', () => {
  it('creates the issue with the AI tag, links the pull request and locks the draft', async () => {
    const created = {
      id: 'issue-1',
      identifier: 'ENG-7',
      url: 'https://linear.app/acme/issue/ENG-7',
    }
    const { ctx, linear, runId, calls, setRepo } = setup({
      handlers: {
        PrismIssueCreate: () => ({ issueCreate: { success: true, issue: created } }),
        PrismIssueLink: () => ({ attachmentLinkURL: { success: true } }),
      },
    })
    setRepo('team-eng')
    const { issue: draft } = await linear.draft(runId, {
      title: 'Retry storms',
      description: 'No backoff.',
      priority: 'urgent',
      labels: ['API', 'Bug'],
    })
    linear.update({ id: draft.id, labelIds: ['label-api', 'label-infra'] })
    const issue = await linear.create(draft.id)
    expect(issue).toMatchObject({
      status: 'created',
      identifier: 'ENG-7',
      url: 'https://linear.app/acme/issue/ENG-7',
    })
    expect(calls.find((call) => call.op === 'PrismIssueCreate')?.variables).toEqual({
      input: {
        teamId: 'team-eng',
        title: 'Retry storms',
        description: `No backoff.\n\n${aiTag}`,
        priority: 1,
        labelIds: ['label-api'],
      },
    })
    expect(calls.find((call) => call.op === 'PrismIssueLink')?.variables).toEqual({
      issueId: 'issue-1',
      url: 'https://github.com/acme/app/pull/42',
      title: 'acme/app#42 Add retries',
    })
    expect(getRun(ctx, runId).issues[0]?.identifier).toBe('ENG-7')
    expect(() => linear.update({ id: draft.id, title: 'Again' })).toThrow(
      'ENG-7 is already in Linear',
    )
    expect(() => linear.discard(draft.id)).toThrow('already in Linear')
    await expect(linear.create(draft.id)).rejects.toThrow('already in Linear')
  })

  it('keeps the created issue when linking the pull request fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { linear, runId, setRepo } = setup({
      handlers: {
        PrismIssueCreate: () => ({
          issueCreate: { success: true, issue: { id: 'i', identifier: 'ENG-8', url: 'u' } },
        }),
      },
    })
    setRepo('team-eng')
    const { issue: draft } = await linear.draft(runId, { title: 'T', description: '' })
    await expect(linear.create(draft.id)).resolves.toMatchObject({ identifier: 'ENG-8' })
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('needs a team and leaves the draft as is when Linear fails', async () => {
    const { linear, runId, setRepo } = setup({
      handlers: { PrismIssueCreate: () => ({ issueCreate: { success: false, issue: null } }) },
    })
    const { issue: draft } = await linear.draft(runId, { title: 'T', description: '' })
    await expect(linear.create(draft.id)).rejects.toThrow('Pick a Linear team first')
    setRepo('team-eng')
    linear.update({ id: draft.id, teamId: 'team-eng' })
    await expect(linear.create(draft.id)).rejects.toThrow('Linear did not create the issue')
    linear.discard(draft.id)
    await expect(linear.create(draft.id)).rejects.toThrow('not found')
  })
})

describe('reading', () => {
  it('formats an issue for the agent and accepts its URL', async () => {
    const { linear, calls } = setup({
      handlers: {
        PrismIssue: () => ({
          issue: {
            identifier: 'ENG-3',
            title: 'Retries',
            description: 'Add backoff.',
            url: 'https://linear.app/acme/issue/ENG-3/retries',
            priorityLabel: 'High',
            state: { name: 'In Progress' },
            assignee: null,
            team: { key: 'ENG', name: 'Engineering' },
            project: null,
            labels: { nodes: [{ name: 'Bug' }] },
            comments: {
              nodes: [
                { body: 'Second', createdAt: '2026-12-02T00:00:00Z', user: null },
                { body: 'First', createdAt: '2026-12-01T00:00:00Z', user: { name: 'Ada' } },
              ],
            },
          },
        }),
      },
    })
    const text = await linear.getIssue('https://linear.app/acme/issue/ENG-3/retries')
    expect(calls[0]?.variables).toEqual({ id: 'ENG-3' })
    expect(text).toBe(
      [
        '# ENG-3: Retries',
        '',
        '- State: In Progress',
        '- Priority: High',
        '- Team: Engineering (ENG)',
        '- Assignee: none',
        '- Labels: Bug',
        '- URL: https://linear.app/acme/issue/ENG-3/retries',
        '',
        '## Description',
        '',
        'Add backoff.',
        '',
        '## Comments (2, oldest first)',
        '\n**Ada** (2026-12-01):\nFirst',
        '\n**Someone** (2026-12-02):\nSecond',
      ].join('\n'),
    )
  })

  it('searches open issues in a team', async () => {
    const { linear, calls } = setup({
      handlers: {
        PrismSearch: () => ({
          searchIssues: {
            nodes: [
              {
                identifier: 'ENG-1',
                title: 'Retries',
                url: 'https://linear.app/acme/issue/ENG-1',
                state: { name: 'Todo' },
                team: { key: 'ENG' },
                assignee: { name: 'Ada' },
              },
            ],
          },
        }),
      },
    })
    const text = await linear.search({ query: 'retry', team: 'eng', limit: 50 })
    expect(text).toBe('- ENG-1 [Todo] Retries (Ada) — https://linear.app/acme/issue/ENG-1')
    expect(calls.find((call) => call.op === 'PrismSearch')?.variables).toEqual({
      term: 'retry',
      first: 25,
      teamId: 'team-eng',
      filter: { state: { type: { nin: ['completed', 'canceled', 'duplicate'] } } },
    })
    await expect(linear.search({ query: 'x', team: 'nope' })).rejects.toThrow(
      'No Linear team matches "nope". Teams: ENG, OPS.',
    )
  })
})
