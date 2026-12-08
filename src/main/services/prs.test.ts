import { describe, expect, it } from 'vitest'
import { reviewItems, type ConversationComment, type ReviewNode } from './prs'

const review = (
  patch: Partial<ReviewNode> & { id: string; submittedAt: string | null },
): ReviewNode => ({
  state: 'CHANGES_REQUESTED',
  body: 'Please move the legacy tests.',
  url: `https://github.com/acme/app/pull/1#pullrequestreview-${patch.id}`,
  viewerDidAuthor: false,
  author: { __typename: 'User', login: 'octocat', avatarUrl: '' },
  comments: { totalCount: 0 },
  ...patch,
})

const mine = (body: string, createdAt: string): ConversationComment => ({
  body,
  createdAt,
  viewerDidAuthor: true,
})

describe('reviewItems', () => {
  it('lists a review body that requests changes as an item waiting for an answer', () => {
    const [item] = reviewItems([review({ id: 'R1', submittedAt: '2026-12-08T10:00:00Z' })], [])
    expect(item).toMatchObject({
      id: 'review:R1',
      kind: 'review',
      changesRequested: true,
      isResolved: false,
      answered: false,
      comments: [{ id: 'R1', author: 'octocat', body: 'Please move the legacy tests.' }],
    })
  })

  it('skips my reviews, empty bodies, approvals, summaries of inline comments and bot comments', () => {
    const at = '2026-12-08T10:00:00Z'
    const items = reviewItems(
      [
        review({ id: 'R1', submittedAt: at, viewerDidAuthor: true }),
        review({ id: 'R2', submittedAt: at, body: '  ' }),
        review({ id: 'R3', submittedAt: at, state: 'APPROVED' }),
        review({ id: 'R4', submittedAt: at, state: 'COMMENTED', comments: { totalCount: 2 } }),
        review({
          id: 'R5',
          submittedAt: at,
          state: 'COMMENTED',
          author: { __typename: 'Bot', login: 'copilot', avatarUrl: '' },
        }),
        review({ id: 'R6', submittedAt: at, state: 'COMMENTED' }),
        review({ id: 'R7', submittedAt: null, state: 'PENDING' }),
      ],
      [],
    )
    expect(items.map((item) => [item.id, item.changesRequested])).toEqual([['review:R6', false]])
  })

  it('marks a review superseded by a later review of the same author', () => {
    const items = reviewItems(
      [
        review({ id: 'R1', submittedAt: '2026-12-08T10:00:00Z' }),
        review({
          id: 'R2',
          submittedAt: '2026-12-08T11:00:00Z',
          state: 'COMMENTED',
          body: '',
          comments: { totalCount: 1 },
        }),
        review({
          id: 'R3',
          submittedAt: '2026-12-08T12:00:00Z',
          state: 'APPROVED',
          author: { login: 'hubot', avatarUrl: '' },
        }),
      ],
      [],
    )
    expect(items.map((item) => [item.id, item.isResolved])).toEqual([['review:R1', false]])
    const approved = reviewItems(
      [
        review({ id: 'R1', submittedAt: '2026-12-08T10:00:00Z' }),
        review({ id: 'R2', submittedAt: '2026-12-08T11:00:00Z', state: 'APPROVED', body: '' }),
      ],
      [],
    )
    expect(approved.map((item) => [item.id, item.isResolved])).toEqual([['review:R1', true]])
  })

  it('counts a later comment of mine that links the review or mentions its author as an answer', () => {
    const reviews = [review({ id: 'R1', submittedAt: '2026-12-08T10:00:00Z' })]
    const answered = (comments: ConversationComment[]) =>
      reviewItems(reviews, comments)[0]!.answered
    expect(answered([mine('Rebased on main.', '2026-12-08T11:00:00Z')])).toBe(false)
    expect(answered([mine('@octocat done', '2026-12-08T09:00:00Z')])).toBe(false)
    expect(answered([mine('@octocatx done', '2026-12-08T11:00:00Z')])).toBe(false)
    expect(
      answered([{ ...mine('@octocat done', '2026-12-08T11:00:00Z'), viewerDidAuthor: false }]),
    ).toBe(false)
    expect(answered([mine('@OctoCat, done', '2026-12-08T11:00:00Z')])).toBe(true)
    expect(
      answered([
        mine(
          'Replying to https://github.com/acme/app/pull/1#pullrequestreview-R1',
          '2026-12-08T11:00:00Z',
        ),
      ]),
    ).toBe(true)
  })
})
