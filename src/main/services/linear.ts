import { eq, inArray } from 'drizzle-orm'
import { z } from 'zod'
import {
  withAiTag,
  type DraftedIssue,
  type LinearIssue,
  type LinearIssuePatch,
  type LinearPriority,
  type LinearStatus,
  type LinearTeam,
} from '@shared/domain'
import { redactText } from '../agents/redact'
import { getSetting, setSetting } from '../db/settings'
import { findings, linearIssues, prs, repos, runs, settings } from '../db/schema'
import type { Ctx } from './context'

export type Secrets = {
  available: () => boolean
  encrypt: (value: string) => string
  decrypt: (value: string) => string
}

const endpoint = 'https://api.linear.app/graphql'
const settingKey = 'linear'
const teamsTtl = 5 * 60_000

const account = z.object({ key: z.string(), user: z.string(), workspace: z.string() })

const priorityValue: Record<LinearPriority, number> = {
  none: 0,
  urgent: 1,
  high: 2,
  medium: 3,
  low: 4,
}

const findingPriority: Record<string, LinearPriority> = {
  blocking: 'high',
  refactor: 'medium',
  nit: 'low',
}

type IssueRow = typeof linearIssues.$inferSelect

function parseIds(json: string) {
  try {
    const value = JSON.parse(json) as unknown
    return Array.isArray(value)
      ? value.filter((item): item is string => typeof item === 'string')
      : []
  } catch {
    return []
  }
}

const toIssue = (row: IssueRow): LinearIssue => ({
  id: row.id,
  runId: row.runId,
  findingId: row.findingId,
  title: row.title,
  description: row.description,
  teamId: row.teamId,
  priority: row.priority,
  labelIds: parseIds(row.labelIdsJson),
  status: row.status,
  identifier: row.identifier,
  url: row.url,
  createdAt: row.createdAt,
  issuedAt: row.issuedAt,
})

export function issuesByRun(ctx: Ctx, runIds: number[]) {
  const byRun = new Map<number, LinearIssue[]>()
  if (runIds.length === 0) return byRun
  const rows = ctx.db
    .select()
    .from(linearIssues)
    .where(inArray(linearIssues.runId, runIds))
    .orderBy(linearIssues.id)
    .all()
  for (const row of rows) byRun.set(row.runId, [...(byRun.get(row.runId) ?? []), toIssue(row)])
  return byRun
}

const clip = (value: string, max: number) =>
  value.length > max ? `${value.slice(0, max)}\n… (${value.length - max} more characters)` : value

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

type GraphqlPayload<T> = {
  data?: T | null
  errors?: {
    message: string
    extensions?: { type?: string; code?: string; userPresentableMessage?: string }
  }[]
}

type IssueNode = {
  identifier: string
  title: string
  description: string | null
  url: string
  priorityLabel: string
  state: { name: string }
  assignee: { name: string } | null
  team: { key: string; name: string }
  project: { name: string } | null
  labels: { nodes: { name: string }[] }
  comments: { nodes: { body: string; createdAt: string; user: { name: string } | null }[] }
}

type SearchNode = {
  identifier: string
  title: string
  url: string
  state: { name: string }
  team: { key: string }
  assignee: { name: string } | null
}

const issueQuery = `
  query PrismIssue($id: String!) {
    issue(id: $id) {
      identifier title description url priorityLabel
      state { name }
      assignee { name }
      team { key name }
      project { name }
      labels(first: 20) { nodes { name } }
      comments(first: 50) { nodes { body createdAt user { name } } }
    }
  }
`

const searchQuery = `
  query PrismSearch($term: String!, $first: Int, $teamId: String, $filter: IssueFilter) {
    searchIssues(term: $term, first: $first, teamId: $teamId, filter: $filter) {
      nodes { identifier title url state { name } team { key } assignee { name } }
    }
  }
`

const teamsQuery = `
  query PrismTeams($after: String) {
    page: teams(first: 100, after: $after) {
      nodes { id key name }
      pageInfo { hasNextPage endCursor }
    }
  }
`

const labelsQuery = `
  query PrismLabels($after: String) {
    page: issueLabels(first: 250, after: $after) {
      nodes { id name color isGroup team { id } }
      pageInfo { hasNextPage endCursor }
    }
  }
`

const maxPages = 40

type Page<T> = {
  page: { nodes: T[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } }
}

type LabelNode = {
  id: string
  name: string
  color: string
  isGroup: boolean
  team: { id: string } | null
}

const createMutation = `
  mutation PrismIssueCreate($input: IssueCreateInput!) {
    issueCreate(input: $input) { success issue { id identifier url } }
  }
`

const linkMutation = `
  mutation PrismIssueLink($issueId: String!, $url: String!, $title: String) {
    attachmentLinkURL(issueId: $issueId, url: $url, title: $title) { success }
  }
`

export type LinearSearch = {
  query: string
  team?: string
  includeClosed?: boolean
  limit?: number
}

export type LinearService = ReturnType<typeof createLinear>

export function createLinear(deps: {
  ctx: Ctx
  secrets: Secrets
  fetch?: typeof fetch
  changed?: (runId: number) => void
}) {
  const { ctx, secrets } = deps
  const fetchImpl: typeof fetch = (input, init) => (deps.fetch ?? globalThis.fetch)(input, init)
  const changed = (runId: number) => deps.changed?.(runId)
  const creating = new Set<number>()
  let teamsCache: { at: number; teams: LinearTeam[] } | null = null

  const stored = () => getSetting(ctx.db, settingKey, account.nullable(), null)

  async function request<T>(key: string, query: string, variables: Record<string, unknown> = {}) {
    let response: Response
    try {
      response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { Authorization: key, 'Content-Type': 'application/json', 'User-Agent': 'PRism' },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(20_000),
      })
    } catch (error) {
      throw new Error(
        `Could not reach Linear: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      )
    }
    const payload = (await response.json().catch(() => null)) as GraphqlPayload<T> | null
    const first = payload?.errors?.[0]
    const auth =
      response.status === 401 ||
      first?.extensions?.type === 'authentication error' ||
      first?.extensions?.code === 'AUTHENTICATION_ERROR'
    if (auth) throw new Error('Linear refused the API key. Connect Linear again in Settings.')
    if (first)
      throw new Error(`Linear: ${first.extensions?.userPresentableMessage ?? first.message}`)
    if (!response.ok || !payload?.data) throw new Error(`Linear returned ${response.status}`)
    return payload.data
  }

  function apiKey() {
    const value = stored()
    if (!value) throw new Error('Linear is not connected. Connect it in Settings → Linear.')
    try {
      return secrets.decrypt(value.key)
    } catch {
      throw new Error('PRism could not read the Linear API key. Connect Linear again in Settings.')
    }
  }

  const api = <T>(query: string, variables?: Record<string, unknown>) =>
    request<T>(apiKey(), query, variables)

  async function all<T>(query: string) {
    const nodes: T[] = []
    let after: string | null = null
    for (let index = 0; index < maxPages; index++) {
      const { page }: Page<T> = await api<Page<T>>(query, { after })
      nodes.push(...page.nodes)
      if (!page.pageInfo.hasNextPage || !page.pageInfo.endCursor) break
      after = page.pageInfo.endCursor
    }
    return nodes
  }

  function status(): LinearStatus {
    const value = stored()
    return {
      connected: value !== null,
      user: value?.user ?? null,
      workspace: value?.workspace ?? null,
      canStoreKey: secrets.available(),
    }
  }

  async function teams(): Promise<LinearTeam[]> {
    if (teamsCache && Date.now() - teamsCache.at < teamsTtl) return teamsCache.teams
    const [teamNodes, labelNodes] = await Promise.all([
      all<{ id: string; key: string; name: string }>(teamsQuery),
      all<LabelNode>(labelsQuery),
    ])
    const labels = labelNodes.filter((label) => !label.isGroup)
    const list = teamNodes
      .map((team) => ({
        ...team,
        labels: labels
          .filter((label) => label.team === null || label.team.id === team.id)
          .map(({ id, name, color }) => ({ id, name, color }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      }))
      .sort((a, b) => a.name.localeCompare(b.name))
    teamsCache = { at: Date.now(), teams: list }
    return list
  }

  const findTeam = (list: LinearTeam[], hint: string) =>
    list.find((team) => team.id === hint || same(team.key, hint) || same(team.name, hint)) ?? null

  function contextOf(runId: number) {
    const row = ctx.db
      .select({ pr: prs, repo: repos })
      .from(runs)
      .innerJoin(prs, eq(prs.id, runs.prId))
      .innerJoin(repos, eq(repos.id, prs.repoId))
      .where(eq(runs.id, runId))
      .get()
    if (!row) throw new Error(`Run ${runId} not found`)
    return row
  }

  function getRow(id: number) {
    const row = ctx.db.select().from(linearIssues).where(eq(linearIssues.id, id)).get()
    if (!row) throw new Error(`Linear issue draft ${id} not found`)
    return row
  }

  function draftRow(id: number) {
    const row = getRow(id)
    if (row.status !== 'draft') {
      throw new Error(`${row.identifier ?? 'This issue'} is already in Linear.`)
    }
    return row
  }

  function idleDraftRow(id: number) {
    if (creating.has(id)) throw new Error('This issue is being created in Linear.')
    return draftRow(id)
  }

  return {
    status,

    async connect(key: string) {
      const value = key.trim()
      if (!value) throw new Error('Paste a Linear API key.')
      if (!secrets.available()) {
        throw new Error('This Mac cannot encrypt the key for PRism, so it was not saved.')
      }
      const { viewer } = await request<{
        viewer: { name: string; organization: { name: string } }
      }>(value, 'query PrismViewer { viewer { name organization { name } } }')
      setSetting(ctx.db, settingKey, {
        key: secrets.encrypt(value),
        user: viewer.name,
        workspace: viewer.organization.name,
      })
      teamsCache = null
      return status()
    },

    disconnect() {
      ctx.db.delete(settings).where(eq(settings.key, settingKey)).run()
      teamsCache = null
      return status()
    },

    teams,

    async getIssue(id: string) {
      const ref = /\/issue\/([A-Za-z0-9]+-\d+)/.exec(id)?.[1] ?? id.trim()
      const { issue } = await api<{ issue: IssueNode }>(issueQuery, { id: ref })
      const facts = [
        `State: ${issue.state.name}`,
        `Priority: ${issue.priorityLabel}`,
        `Team: ${issue.team.name} (${issue.team.key})`,
        `Assignee: ${issue.assignee?.name ?? 'none'}`,
        issue.project ? `Project: ${issue.project.name}` : null,
        issue.labels.nodes.length
          ? `Labels: ${issue.labels.nodes.map((label) => label.name).join(', ')}`
          : null,
      ].filter(Boolean)
      const comments = [...issue.comments.nodes]
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .slice(-20)
      return [
        `# ${issue.identifier}: ${issue.title}`,
        '',
        ...facts.map((fact) => `- ${fact}`),
        `- URL: ${issue.url}`,
        '',
        '## Description',
        '',
        clip(issue.description?.trim() || '(none)', 12_000),
        ...(comments.length
          ? [
              '',
              `## Comments (${comments.length}, oldest first)`,
              ...comments.map(
                (comment) =>
                  `\n**${comment.user?.name ?? 'Someone'}** (${comment.createdAt.slice(0, 10)}):\n${clip(comment.body.trim(), 2_000)}`,
              ),
            ]
          : []),
      ].join('\n')
    },

    async search(input: LinearSearch) {
      const team = input.team ? findTeam(await teams(), input.team) : null
      if (input.team && !team) {
        const known = (await teams()).map((item) => item.key).join(', ')
        throw new Error(`No Linear team matches "${input.team}". Teams: ${known}.`)
      }
      const { searchIssues } = await api<{ searchIssues: { nodes: SearchNode[] } }>(searchQuery, {
        term: input.query,
        first: Math.min(Math.max(input.limit ?? 10, 1), 25),
        teamId: team?.id,
        filter: input.includeClosed
          ? undefined
          : { state: { type: { nin: ['completed', 'canceled', 'duplicate'] } } },
      })
      if (searchIssues.nodes.length === 0) {
        return `No ${input.includeClosed ? '' : 'open '}Linear issues match "${input.query}".`
      }
      return searchIssues.nodes
        .map(
          (node) =>
            `- ${node.identifier} [${node.state.name}] ${node.title}${node.assignee ? ` (${node.assignee.name})` : ''} — ${node.url}`,
        )
        .join('\n')
    },

    async draft(runId: number, input: DraftedIssue) {
      const { repo } = contextOf(runId)
      const notes: string[] = []
      const connected = stored() !== null
      const list = connected ? await teams().catch(() => null) : null
      let team = list && repo.linearTeamId ? findTeam(list, repo.linearTeamId) : null
      if (input.team && list) {
        const named = findTeam(list, input.team)
        if (named) team = named
        else notes.push(`No Linear team matches "${input.team}", so the user picks one.`)
      }
      const labelIds = new Set(
        parseIds(repo.linearLabelsJson).filter(
          (id) => !team || team.labels.some((label) => label.id === id),
        ),
      )
      const unknown: string[] = []
      for (const name of input.labels ?? []) {
        const label = team?.labels.find((item) => same(item.name, name))
        if (label) labelIds.add(label.id)
        else unknown.push(name)
      }
      if (unknown.length) {
        notes.push(
          team
            ? `Unknown labels left out: ${unknown.join(', ')}.`
            : `Labels left out until the user picks a team: ${unknown.join(', ')}.`,
        )
      }
      if (!connected) {
        notes.push(
          'Linear is not connected yet: tell the user to connect it in Settings → Linear, then create the issue from the run.',
        )
      }
      const values = {
        title: redactText(input.title).trim(),
        description: redactText(input.description).trim(),
        teamId: team?.id ?? (list ? null : repo.linearTeamId),
        priority: input.priority ?? 'none',
        labelIdsJson: JSON.stringify([...labelIds]),
      }
      const existing = ctx.db
        .select()
        .from(linearIssues)
        .where(eq(linearIssues.runId, runId))
        .all()
        .find(
          (row) =>
            row.status === 'draft' &&
            row.findingId === null &&
            !creating.has(row.id) &&
            same(row.title, values.title),
        )
      const row = existing
        ? ctx.db
            .update(linearIssues)
            .set(values)
            .where(eq(linearIssues.id, existing.id))
            .returning()
            .get()
        : ctx.db
            .insert(linearIssues)
            .values({ runId, ...values, createdAt: Date.now() })
            .returning()
            .get()
      changed(runId)
      return { issue: toIssue(row), replaced: existing !== undefined, notes }
    },

    draftFromFinding(findingId: number) {
      const existing = ctx.db
        .select()
        .from(linearIssues)
        .where(eq(linearIssues.findingId, findingId))
        .get()
      if (existing) return toIssue(existing)
      const finding = ctx.db.select().from(findings).where(eq(findings.id, findingId)).get()
      if (!finding) throw new Error(`Finding ${findingId} not found`)
      const { pr, repo } = contextOf(finding.runId)
      const where = `${finding.anchorPath}${finding.anchorLine ? `:${finding.anchorLine}` : ''}`
      const suggestion = finding.suggestion?.trimEnd()
      const fence = suggestion?.includes('```') ? '````' : '```'
      const description = [
        finding.body.trim(),
        suggestion?.trim() ? `${fence}\n${suggestion}\n${fence}` : '',
        `Found in \`${where}\` while reviewing [${repo.owner}/${repo.name}#${pr.number}](${pr.url}).`,
      ]
        .filter(Boolean)
        .join('\n\n')
      const row = ctx.db
        .insert(linearIssues)
        .values({
          runId: finding.runId,
          findingId,
          title: finding.title.trim().slice(0, 255),
          description,
          teamId: repo.linearTeamId,
          priority: findingPriority[finding.severity] ?? 'none',
          labelIdsJson: repo.linearLabelsJson,
          createdAt: Date.now(),
        })
        .returning()
        .get()
      changed(finding.runId)
      return toIssue(row)
    },

    update(patch: LinearIssuePatch) {
      const row = idleDraftRow(patch.id)
      if (patch.title !== undefined && !patch.title.trim()) throw new Error('Add a title.')
      const set: Partial<IssueRow> = {}
      if (patch.title !== undefined) set.title = patch.title.trim()
      if (patch.description !== undefined) set.description = patch.description
      if (patch.teamId !== undefined) set.teamId = patch.teamId
      if (patch.priority !== undefined) set.priority = patch.priority
      if (patch.labelIds !== undefined)
        set.labelIdsJson = JSON.stringify([...new Set(patch.labelIds)])
      const next = ctx.db
        .update(linearIssues)
        .set(set)
        .where(eq(linearIssues.id, row.id))
        .returning()
        .get()
      changed(row.runId)
      return toIssue(next)
    },

    discard(id: number) {
      const row = idleDraftRow(id)
      ctx.db.delete(linearIssues).where(eq(linearIssues.id, id)).run()
      changed(row.runId)
    },

    async create(id: number) {
      const row = draftRow(id)
      if (!row.teamId) throw new Error('Pick a Linear team first.')
      if (!row.title.trim()) throw new Error('Add a title.')
      if (creating.has(id)) throw new Error('This issue is already being created.')
      creating.add(id)
      try {
        const team = (await teams()).find((item) => item.id === row.teamId)
        if (!team) throw new Error('That Linear team is gone. Pick another one.')
        const labelIds = parseIds(row.labelIdsJson).filter((labelId) =>
          team.labels.some((label) => label.id === labelId),
        )
        const { issueCreate } = await api<{
          issueCreate: {
            success: boolean
            issue: { id: string; identifier: string; url: string } | null
          }
        }>(createMutation, {
          input: {
            teamId: team.id,
            title: row.title.trim(),
            description: withAiTag(row.description),
            priority: priorityValue[row.priority],
            labelIds,
          },
        })
        if (!issueCreate.success || !issueCreate.issue) {
          throw new Error('Linear did not create the issue.')
        }
        const created = ctx.db
          .update(linearIssues)
          .set({
            status: 'created',
            linearId: issueCreate.issue.id,
            identifier: issueCreate.issue.identifier,
            url: issueCreate.issue.url,
            issuedAt: Date.now(),
          })
          .where(eq(linearIssues.id, id))
          .returning()
          .get()
        if (!created) {
          throw new Error(
            `${issueCreate.issue.identifier} was created in Linear, but its draft is gone from PRism: ${issueCreate.issue.url}`,
          )
        }
        changed(row.runId)
        const { pr, repo } = contextOf(row.runId)
        await api(linkMutation, {
          issueId: issueCreate.issue.id,
          url: pr.url,
          title: `${repo.owner}/${repo.name}#${pr.number} ${pr.title}`,
        }).catch((error: unknown) => {
          console.warn(`Could not link ${issueCreate.issue!.identifier} to ${pr.url}:`, error)
        })
        return toIssue(created)
      } finally {
        creating.delete(id)
      }
    },
  }
}
