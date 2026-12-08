import { describe, expect, it } from 'vitest'
import { answerPrompt, buildPrompt, prismContract, type PromptContext } from './prompt'

const context: PromptContext = {
  stage: 're-review',
  repo: 'acme/app',
  number: 12,
  title: 'Add cache',
  url: 'https://github.com/acme/app/pull/12',
  author: 'octocat',
  headRef: 'feature/cache',
  headOid: '0123456789abcdef',
  baseRef: 'main',
  baseRemote: 'upstream',
  worktree: '/code/app-worktrees/pr-12',
  skillName: 'pr-re-review',
  skillDir: '/skills/pr-re-review',
  skill: '# Re-review\n\nCheck the delta.',
  worktreeWarning: null,
  priorFindings: ['#4 [blocking] src/a.ts:3 Null check (open)'],
  delta: {
    kind: 'commits',
    since: 'fedcba9876543210',
    rebased: false,
    commits: [{ sha: 'abcdef1234567890', subject: 'fix null check' }],
    dropped: [],
    files: ['src/a.ts'],
  },
  threads: [],
}

describe('prompt', () => {
  it('includes the pull request, skill, prior findings and reporting step', () => {
    const prompt = buildPrompt(context)
    expect(prompt).toContain('acme/app#12')
    expect(prompt).toContain('git diff upstream/main...HEAD')
    expect(prompt).toContain('prism_report_prior_status')
    expect(prompt).toContain('- #4 [blocking] src/a.ts:3 Null check (open)')
    expect(prompt).toContain('Check the delta.')
    expect(prompt).toContain('relative to /skills/pr-re-review')
    expect(prompt).toContain('The code up to fedcba987654 was already reviewed')
    expect(prompt).toContain('- abcdef123456 fix null check')
    expect(prompt).toContain('Files they touch: `src/a.ts`.')
    expect(prompt).not.toMatch(/\n{3,}/)
  })

  it('pins the head, names the scratch folder and asks for the QA report', () => {
    const prompt = buildPrompt({
      ...context,
      stage: 'qa',
      priorFindings: [],
      delta: null,
      scratchDir: '/data/qa/run-3',
    })
    expect(prompt).toContain('prism_report_qa')
    expect(prompt).toContain('Test the code at 0123456789ab')
    expect(prompt).toContain('scratch folder /data/qa/run-3')
    expect(prompt).toContain('The worktree is read-only')
    expect(prompt).not.toContain('## Scope')
  })

  it('works without a skill or prior findings', () => {
    const prompt = buildPrompt({ ...context, stage: 'review', skill: null, priorFindings: [] })
    expect(prompt).toContain('prism_report_findings')
    expect(prompt).not.toContain('## Skill')
    expect(prompt).not.toContain('Earlier PRism findings')
    expect(prompt).not.toContain('## Scope')
  })

  it('tells a full review not to repeat open findings', () => {
    const prompt = buildPrompt({ ...context, stage: 'review' })
    expect(prompt).toContain('## Open findings from earlier reviews (do not report them again)')
    expect(prompt).not.toContain('## Scope')
  })

  it('narrows a re-review with nothing new to the earlier findings', () => {
    const rebased = buildPrompt({
      ...context,
      delta: { kind: 'base-only', since: 'fedcba9876543210', rebased: true },
    })
    expect(rebased).toContain('the branch was only rebased')
    expect(rebased).not.toContain('--remerge-diff')
    const merged = buildPrompt({
      ...context,
      delta: { kind: 'base-only', since: 'fedcba9876543210', rebased: false },
    })
    expect(merged).toContain('git show --remerge-diff <merge>')
    const full = buildPrompt({ ...context, delta: { kind: 'full', reason: 'no earlier review' } })
    expect(full).toContain('Review the whole pull request: no earlier review.')
  })

  it('lists commits a force-push removed', () => {
    const prompt = buildPrompt({
      ...context,
      delta: {
        kind: 'commits',
        since: 'fedcba9876543210',
        rebased: true,
        commits: [],
        dropped: [{ sha: '1234567890abcdef', subject: 'add input validation' }],
        files: ['src/check.ts'],
      },
    })
    expect(prompt).toContain('force-pushed with no new commits')
    expect(prompt).toContain('These reviewed commits were removed from the branch')
    expect(prompt).toContain('- 1234567890ab add input validation')
    expect(prompt).not.toContain('Review only these commits')
    expect(prompt).not.toMatch(/\n{3,}/)
  })

  it('keeps the contract strict and answers readable', () => {
    expect(prismContract).toMatch(/Never commit, push/)
    expect(prismContract).toContain('prism_ask_user')
    expect(answerPrompt('Which base?', 'main')).toBe(
      'Answer to your question "Which base?":\n\nmain',
    )
  })

  it('lists the threads to handle for address runs', () => {
    const comment = (author: string, body: string) => ({
      id: author,
      author,
      avatar: null,
      body,
      createdAt: 0,
      url: '',
    })
    const prompt = buildPrompt({
      ...context,
      stage: 'address',
      priorFindings: [],
      threads: [
        {
          id: 'review:PRR_1',
          kind: 'review',
          changesRequested: true,
          path: '',
          line: null,
          isResolved: false,
          isOutdated: false,
          answered: false,
          totalComments: 1,
          comments: [comment('hubot', 'Two things:\n\n- move the tests\n- rename foo')],
        },
        {
          id: 'PRRT_1',
          kind: 'thread',
          changesRequested: false,
          path: 'src/a.ts',
          line: 7,
          isResolved: false,
          isOutdated: true,
          answered: false,
          totalComments: 10,
          comments: Array.from({ length: 8 }, (_, index) => comment(`u${index}`, `note ${index}`)),
        },
      ],
    })
    expect(prompt).toContain('### Thread `PRRT_1` · src/a.ts:7 (outdated)')
    expect(prompt).toContain('- … 2 earlier comment(s)')
    expect(prompt).toContain('- @u7: note 7')
    expect(prompt).toContain('threadId')
    expect(prompt).toContain('### Review `review:PRR_1` · @hubot requested changes')
    expect(prompt).toContain('> Two things:\n>\n> - move the tests\n> - rename foo')
    expect(buildPrompt({ ...context, stage: 'draft-replies', threads: [] })).toContain(
      'No review threads were selected',
    )
  })
})
