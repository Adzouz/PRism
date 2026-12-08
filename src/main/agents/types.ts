import type {
  ChangesReport,
  DraftedIssue,
  DraftReply,
  Finding,
  QaReport,
  ReviewReport,
  Stage,
} from '@shared/domain'
import type { LinearSearch } from '../services/linear'
import type { NewFinding } from '../services/runs'
import type { ShellContext } from './guard'

export type PrismTools = {
  reportFindings: (report: ReviewReport, findings: NewFinding[]) => string | Promise<string>
  reportPriorStatus: (items: { findingId: number; status: Finding['status'] }[]) => string
  reportChanges: (changes: ChangesReport) => string
  reportQa: (report: QaReport) => string
  draftReplies: (replies: DraftReply[]) => string
  draftIssue: (issue: DraftedIssue) => Promise<string>
  readLinearIssue: (id: string) => Promise<string>
  searchLinear: (input: LinearSearch) => Promise<string>
  askUser: (input: { question: string; options?: string[]; placeholder?: string }) => string
  progress: (label: string) => string
  isWaiting: () => boolean
}

export type AgentEvent =
  | { kind: 'text'; text: string }
  | { kind: 'tool'; id: string; name: string; input: unknown }
  | { kind: 'tool_result'; id: string; ok: boolean; text: string }
  | { kind: 'denied'; tool: string; reason: string }
  | { kind: 'note'; text: string }

export type SegmentInput = {
  prompt: string
  resume: string | null
  cwd: string
  projectRoot: string | null
  shell: ShellContext | null
  model: string
  stage: Stage
  readOnly: boolean
  scratchDir: string | null
  systemAppend: string
  extraDirs: string[]
  env: Record<string, string>
  executable: string | null
  tools: PrismTools
  signal: AbortSignal
  onEvent: (event: AgentEvent) => void
  onSession: (sessionId: string) => void
}

export type SegmentResult = {
  sessionId: string | null
  tokensIn: number
  tokensOut: number
  costUsd: number
  error: string | null
}

export type SessionTotals = Pick<SegmentResult, 'tokensIn' | 'tokensOut' | 'costUsd'>

export interface AgentAdapter {
  run(input: SegmentInput): Promise<SegmentResult>
}
