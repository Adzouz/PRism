import type { Ctx } from '../services/context'
import type { LinearService } from '../services/linear'
import { setRepoLinear } from '../services/repos'
import type { registerIpc } from './register'

type Handlers = Parameters<typeof registerIpc>[0]

export type LinearChannel =
  | 'linear:status'
  | 'linear:connect'
  | 'linear:disconnect'
  | 'linear:teams'
  | 'linear:draftFromFinding'
  | 'linear:updateIssue'
  | 'linear:createIssue'
  | 'linear:discardIssue'
  | 'repos:setLinear'

export function linearHandlers(ctx: Ctx, linear: LinearService): Pick<Handlers, LinearChannel> {
  return {
    'linear:status': () => linear.status(),
    'linear:connect': (key) => linear.connect(key),
    'linear:disconnect': () => linear.disconnect(),
    'linear:teams': () => linear.teams(),
    'linear:draftFromFinding': (findingId) => linear.draftFromFinding(findingId),
    'linear:updateIssue': (patch) => linear.update(patch),
    'linear:createIssue': (issueId) => linear.create(issueId),
    'linear:discardIssue': (issueId) => linear.discard(issueId),
    'repos:setLinear': ({ id, teamId, labelIds }) => setRepoLinear(ctx, id, { teamId, labelIds }),
  }
}
