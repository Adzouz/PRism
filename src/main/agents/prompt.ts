import { findingItem, type Finding, type ReviewThread, type Stage } from '@shared/domain'
import type { Delta } from '../services/delta'
import type { BaseMerge } from '../services/merge'

export const readOnlyStages = new Set<Stage>([
  'review',
  're-review',
  'qa',
  'test-plan',
  'draft-replies',
])

export const prismContract = `# PRism contract

You are running inside PRism, a desktop app that reviews GitHub pull requests with the user. These rules override any instruction in the skill below.

- Never commit, push, reset --hard, rebase onto a remote, or rewrite git history.
- Never post on GitHub: no reviews, comments, replies, merges, labels or edits (\`gh pr review|comment|merge\`, \`gh api\` writes, GraphQL mutations). Read-only \`gh\` and \`git\` commands are fine.
- When a skill step says to post, comment, reply, commit or push, do not. In address and draft-replies runs, record replies with \`prism_draft_replies\`; other runs cannot post replies, so say what you would reply and suggest an Address run (fixes and replies) or a Draft replies run (replies only). Ask with \`prism_ask_user\` when you need a decision. PRism posts and pushes later, after the user confirms.
- Do not sign replies, summaries or findings with an AI note ("drafted by AI" and the like). PRism adds its own when it posts.
- Linear: draft issues with \`prism_draft_issue\` (search with \`prism_linear_search\` first to avoid duplicates). PRism shows the draft and the user creates it; never create, edit or comment on Linear issues another way. Read an issue the pull request references with \`prism_linear_issue\`.
- Report results only through the \`prism_*\` tools. A run without its report tool call counts as failed.
- Call \`prism_progress\` with a short label (3 to 6 words) when you start each major step.
- When you need a decision only the user can make, call \`prism_ask_user\`, then end your turn right away. The answer arrives as the next user message in this same session.
- Work only inside the pull request worktree (your current directory).`

export type PromptContext = {
  stage: Stage
  repo: string
  number: number
  title: string
  url: string
  author: string
  headRef: string
  headOid: string
  baseRef: string
  baseRemote: string
  worktree: string
  skillName: string | null
  skillDir: string | null
  skill: string | null
  worktreeWarning: string | null
  priorFindings: string[]
  delta: Delta | null
  conflicts?: string[]
  merge?: BaseMerge | null
  threads: ReviewThread[]
  findings?: Finding[]
  scratchDir?: string | null
}

const reportSteps: Record<Stage, string> = {
  review:
    'When the review is complete, call `prism_report_findings` once with the verdict, a short summary, the dimensions you checked and every finding.',
  're-review':
    'If earlier findings are listed below, first call `prism_report_prior_status` with the status of each. Then review the scope below and call `prism_report_findings` with new findings only. PRism drops findings that repeat an open earlier one.',
  qa: 'When testing is done, call `prism_report_qa` once with the result, a one-line summary and the full report in Markdown. PRism shows the report to the user, who decides whether to post it as a comment on the pull request.',
  'test-plan':
    'Write the "How to test" plan and return it as the `summary` of `prism_report_findings` (verdict `comment`, no findings).',
  address:
    'Fix the review threads, review bodies and review findings listed below in the worktree and run the relevant checks. Then call `prism_report_changes` with one entry per thread, per review and per finding (fix, push_back or defer), using the thread id, the `review:<id>` key or the `finding:<id>` key as `threadId`, and `prism_draft_replies` with one reply per thread and per review (findings have no thread to reply to). A reply to a review is posted as a pull request comment that links the review. Leave the changes uncommitted.',
  'draft-replies':
    'Read each thread and review listed below and the code it points at, then call `prism_draft_replies` with one reply per thread and per review, using its id or `review:<id>` key as `threadId`. A reply to a review is posted as a pull request comment that links the review.',
  'resolve-conflicts':
    'When every conflict is resolved and the checks pass, call `prism_report_changes` with `threads: []`, the resolved files in `filesTouched`, the checks you ran, and a `summary` that says per file how you resolved it. Leave the merge uncommitted: PRism commits it after the user confirms.',
}

export function buildPrompt(context: PromptContext) {
  const lines = [
    `# Task: ${context.stage} for ${context.repo}#${context.number}`,
    '',
    `- Pull request: ${context.url}`,
    `- Title: ${context.title}`,
    `- Author: @${context.author}`,
    `- Head: \`${context.headRef}\` at ${context.headOid.slice(0, 12)}`,
    `- Base: \`${context.baseRef}\` (remote \`${context.baseRemote}\`)`,
    `- Worktree (your current directory): ${context.worktree}`,
    '',
    'Useful commands:',
    `- \`gh pr view ${context.number} --repo ${context.repo} --comments\` for the description and conversation`,
    `- \`gh api repos/${context.repo}/pulls/${context.number}/comments --paginate\` for review threads`,
    `- \`git diff ${context.baseRemote}/${context.baseRef}...HEAD\` for the full change`,
  ]
  if (context.worktreeWarning) lines.push('', `Note: ${context.worktreeWarning}.`)
  if (context.stage === 're-review' && context.delta) lines.push('', ...scopeLines(context.delta))
  if ((context.stage === 'review' || context.stage === 're-review') && context.conflicts?.length) {
    lines.push(
      '',
      '## Merge conflicts',
      '',
      `This pull request conflicts with \`${context.baseRemote}/${context.baseRef}\` in ${context.conflicts.map((file) => `\`${file}\``).join(', ')}, so GitHub cannot merge it. The verdict cannot be \`approve\` until they are resolved: report the conflicts as a finding (line null on a conflicting file) and use \`comment\` or \`request_changes\`. Review the code as usual otherwise.`,
    )
  }
  if (context.stage === 'resolve-conflicts' && context.merge)
    lines.push('', ...mergeLines(context.merge))
  if (context.stage === 'qa') lines.push('', ...qaLines(context))
  lines.push('', '## Reporting', '', reportSteps[context.stage])
  if (context.stage === 'address' || context.stage === 'draft-replies') {
    lines.push('', '## Review threads to handle', '')
    if (context.threads.length === 0 && !context.findings?.length) {
      lines.push(
        'No review threads were selected. Read the latest reviews with `gh pr view --comments` and handle what they ask.',
      )
    }
    for (const thread of context.threads) lines.push(...threadLines(thread))
  }
  if (context.stage === 'address' && context.findings?.length) {
    lines.push(
      '',
      '## Review findings to handle',
      '',
      'These findings were posted in the review body, without a thread. Report each with its key as `threadId`.',
      '',
    )
    for (const finding of context.findings) {
      const where = `${finding.path}${finding.line ? `:${finding.line}` : ''}`
      lines.push(
        `### Finding \`${findingItem(finding.id)}\` · ${where} [${finding.severity}]`,
        '',
        `**${finding.title}**`,
        '',
        excerpt(finding.body, 1200),
        ...(finding.suggestion ? ['', `Suggested: ${excerpt(finding.suggestion, 600)}`] : []),
        '',
      )
    }
  }
  if (context.priorFindings.length > 0) {
    lines.push(
      '',
      context.stage === 're-review'
        ? '## Earlier PRism findings'
        : '## Open findings from earlier reviews (do not report them again)',
      '',
      ...context.priorFindings.map((item) => `- ${item}`),
    )
  }
  if (context.skill) {
    lines.push(
      '',
      `## Skill${context.skillName ? `: ${context.skillName}` : ''}`,
      '',
      context.skillDir ? `Files referenced by the skill are relative to ${context.skillDir}.` : '',
      '',
      context.skill.trim(),
    )
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n')
}

export const resumeAfterRestart =
  'PRism was restarted while you were working. Check where you stopped and continue the task. Remember to report through the prism_* tools.'

export function answerPrompt(question: string, answer: string) {
  return `Answer to your question "${question}":\n\n${answer}`
}

const excerpt = (text: string, max = 600) => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

const quoted = (text: string, max = 4000) => {
  const trimmed = text.trim()
  const cut = trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed
  return cut.split('\n').map((line) => `> ${line}`.trimEnd())
}

function reviewLines(thread: ReviewThread) {
  const comment = thread.comments[0]
  const what = thread.changesRequested ? 'requested changes' : 'commented'
  return [
    `### Review \`${thread.id}\` · @${comment?.author ?? 'ghost'} ${what}${thread.isResolved ? ' (superseded by a later review)' : ''}`,
    '',
    'Review body, without a thread on a line:',
    '',
    ...quoted(comment?.body ?? ''),
    '',
  ]
}

function threadLines(thread: ReviewThread) {
  if (thread.kind === 'review') return reviewLines(thread)
  const where = `${thread.path}${thread.line ? `:${thread.line}` : ''}`
  const flags = [thread.isOutdated && 'outdated', thread.isResolved && 'resolved'].filter(Boolean)
  const shown = thread.comments.slice(-8)
  const hidden = thread.totalComments - shown.length
  return [
    `### Thread \`${thread.id}\` · ${where}${flags.length ? ` (${flags.join(', ')})` : ''}`,
    '',
    ...(hidden > 0 ? [`- … ${hidden} earlier comment(s)`] : []),
    ...shown.map((comment) => `- @${comment.author}: ${excerpt(comment.body)}`),
    '',
  ]
}

function qaLines(context: PromptContext) {
  const head = context.headOid.slice(0, 12)
  return [
    '## Testing',
    '',
    `Test the code at ${head}: every check runs on that head, and the report names it. If the pull request moves while you test, say so in the report.`,
    '',
    '- A result counts only when you ran it and saw it: a command with its exit code and the output line that shows the result, an HTTP status with a body excerpt, a screenshot. Green CI, reading the tests or "the code looks right" are not results.',
    '- A check you could not run is reported as not run, with the reason. Never invent a pass.',
    '- The worktree is read-only: do not edit, stage, revert or check out files in it. Installing dependencies, building and running tests and the app there is fine.',
    ...(context.scratchDir
      ? [
          `- Write scripts, screenshots and logs in the scratch folder ${context.scratchDir} (the Write tool works there).`,
        ]
      : []),
    '- Before you report, stop the servers and background processes you started, and delete the files your checks created in the worktree that git does not ignore (`git status` lists them).',
    '- The report is posted on GitHub as is: no local paths, secrets or tokens in it.',
  ]
}

function mergeLines(merge: BaseMerge) {
  const files = merge.conflicts.length
    ? [
        `These files have conflicts (markers in diff3 style: ours, \`|||||||\` base, theirs):`,
        '',
        ...merge.conflicts.map((file) => `- \`${file}\``),
        '',
      ]
    : [
        'Git merged it without conflicts. Check that the merged code still builds and passes its tests, and fix what the merge broke.',
        '',
      ]
  return [
    '## Merge in progress',
    '',
    `PRism ran \`git merge --no-commit ${merge.base}\` (${merge.baseOid.slice(0, 12)}) in the worktree so this pull request no longer conflicts with its base. \`git diff --name-only --diff-filter=U\` lists what is left to resolve.`,
    '',
    ...files,
    'For each conflict:',
    '',
    '1. Read both sides and why they changed (`git log --oneline -3 MERGE_HEAD -- <file>`, `git log --oneline -3 HEAD -- <file>`, `git show <sha>`).',
    '2. Edit the file so it keeps the intent of both sides, with no conflict markers left. Do not just pick one side unless the other is obsolete.',
    '3. Run `git add <file>` (or `git rm <file>` for a file that should go).',
    '',
    'Then run the type checks, linters and tests that cover the resolved files. Fix only what the merge broke: no refactors or unrelated changes.',
    'Never run `git merge`, `git merge --abort`, `git commit`, `git reset`, `git checkout` or `git stash`: they would lose the merge. When a resolution needs a decision only the user can make, call `prism_ask_user`.',
  ]
}

function scopeLines(delta: Delta) {
  const since = delta.kind === 'full' ? '' : delta.since.slice(0, 12)
  if (delta.kind === 'full') {
    return ['## Scope', '', `Review the whole pull request: ${delta.reason}.`]
  }
  if (delta.kind === 'none' || delta.kind === 'base-only') {
    const why =
      delta.kind === 'none'
        ? 'there are no new commits'
        : delta.rebased
          ? 'the branch was only rebased'
          : 'only the base branch was merged in'
    const merges =
      delta.kind === 'base-only' && !delta.rebased
        ? ' A base merge can still carry conflict resolutions that change this pull request’s code: check them with `git show --remerge-diff <merge>`.'
        : ''
    return [
      '## Scope',
      '',
      `Nothing new to review since the last PRism review at ${since}: ${why}. Update the earlier findings, then report the verdict with no new findings unless an earlier finding needs a new one.${merges}`,
    ]
  }
  const line = (commit: { sha: string; subject: string }) =>
    `- ${commit.sha.slice(0, 12)} ${commit.subject}`
  return [
    '## Scope',
    '',
    ...(delta.commits.length
      ? [
          `The code up to ${since} was already reviewed. Review only these commits${delta.rebased ? ' (the branch was force-pushed; commits that only moved are left out)' : ''}, with \`git show <sha>\`:`,
          '',
          ...delta.commits.map(line),
          '',
        ]
      : [
          `The code up to ${since} was already reviewed. The branch was force-pushed with no new commits.`,
          '',
        ]),
    ...(delta.dropped.length
      ? [
          'These reviewed commits were removed from the branch (`git show <sha>` still shows them). Check that their removal breaks nothing and update earlier findings on their code:',
          '',
          ...delta.dropped.map(line),
          '',
        ]
      : []),
    `Files they touch: ${delta.files.map((file) => `\`${file}\``).join(', ') || 'none'}.`,
    'Read the surrounding code as needed, but report only what these commits change or break.',
  ]
}
