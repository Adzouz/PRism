import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { ArrowUpRight, CircleCheck, Loader2, Send, Ticket, TicketPlus } from 'lucide-react'
import type { LinearIssue, LinearIssuePatch } from '@shared/domain'
import { ErrorText } from '@/components/page'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input, Textarea } from '@/components/ui/input'
import {
  errorMessage,
  useCreateIssue,
  useDiscardIssue,
  useDraftFromFinding,
  useLinearStatus,
  useLinearTeams,
  useUpdateIssue,
} from '@/lib/api'
import { cn } from '@/lib/utils'
import { LabelPicker, labelsOfTeam, PriorityPicker, TeamPicker } from './pickers'

function useSynced(value: string) {
  const [draft, setDraft] = useState(value)
  const [base, setBase] = useState(value)
  if (value !== base) {
    setBase(value)
    setDraft(value)
  }
  return [draft, setDraft] as const
}

type FieldProps = { value: string; disabled: boolean; onSave: (value: string) => void }

function TitleField({ value, disabled, onSave }: FieldProps) {
  const [draft, setDraft] = useSynced(value)
  return (
    <Input
      aria-label="Issue title"
      value={draft}
      disabled={disabled}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => {
        if (!draft.trim()) setDraft(value)
        else if (draft !== value) onSave(draft)
      }}
      className="font-medium"
    />
  )
}

function DescriptionField({ value, disabled, onSave }: FieldProps) {
  const [draft, setDraft] = useSynced(value)
  return (
    <Textarea
      aria-label="Issue description"
      value={draft}
      disabled={disabled}
      rows={5}
      placeholder="Description in Markdown"
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => draft !== value && onSave(draft)}
      className="min-h-0 resize-y font-sans"
    />
  )
}

function CreatedIssue({ issue }: { issue: LinearIssue }) {
  return (
    <div className="flex items-center gap-2 rounded-xl border border-success/40 bg-success/5 py-1.5 pr-1.5 pl-3 text-sm">
      <CircleCheck className="size-4 shrink-0 text-success" />
      <span className="font-mono text-xs select-text">{issue.identifier}</span>
      <span className="min-w-0 flex-1 truncate select-text">{issue.title}</span>
      {issue.url && (
        <Button size="sm" variant="ghost" className="h-7" asChild>
          <a href={issue.url} target="_blank" rel="noreferrer">
            <ArrowUpRight />
            Open in Linear
          </a>
        </Button>
      )}
    </div>
  )
}

export function LinearIssueCard({ issue }: { issue: LinearIssue }) {
  const { data: status } = useLinearStatus()
  const connected = status?.connected ?? false
  const teams = useLinearTeams(connected && issue.status === 'draft')
  const update = useUpdateIssue()
  const create = useCreateIssue()
  const discard = useDiscardIssue()
  if (issue.status === 'created') return <CreatedIssue issue={issue} />
  const list = teams.data ?? []
  const team = list.find((item) => item.id === issue.teamId)
  const busy = create.isPending || discard.isPending
  const save = (patch: Omit<LinearIssuePatch, 'id'>) => update.mutate({ id: issue.id, ...patch })
  return (
    <div className="space-y-2.5 rounded-xl border p-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant="accent">
          <Ticket />
          Linear draft
        </Badge>
        {connected && teams.data && (
          <>
            <TeamPicker
              teams={list}
              value={team ? issue.teamId : null}
              disabled={busy}
              onChange={(teamId) =>
                save({ teamId, labelIds: labelsOfTeam(list, teamId, issue.labelIds) })
              }
            />
            <PriorityPicker
              value={issue.priority}
              disabled={busy}
              onChange={(priority) => save({ priority })}
            />
            {team && (
              <LabelPicker
                labels={team.labels}
                value={issue.labelIds}
                disabled={busy}
                onChange={(labelIds) => save({ labelIds })}
              />
            )}
          </>
        )}
        {connected && teams.isLoading && (
          <Loader2 className="size-4 animate-spin text-muted-foreground" />
        )}
      </div>
      <TitleField value={issue.title} disabled={busy} onSave={(title) => save({ title })} />
      <DescriptionField
        value={issue.description}
        disabled={busy}
        onSave={(description) => save({ description })}
      />
      {status && !connected && (
        <p className="text-sm text-muted-foreground">
          Connect Linear in{' '}
          <Link to="/settings" className="text-primary hover:underline">
            Settings
          </Link>{' '}
          to create this issue.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          disabled={!connected || !team || busy}
          onClick={() => create.mutate(issue.id)}
        >
          {create.isPending ? <Loader2 className="animate-spin" /> : <Send />}
          Create in Linear
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => discard.mutate(issue.id)}>
          Discard
        </Button>
        {connected && teams.data && !team && (
          <span className="text-xs text-muted-foreground">Pick a team first.</span>
        )}
      </div>
      <ErrorText error={update.error ?? create.error ?? discard.error ?? teams.error} />
    </div>
  )
}

export function NewIssueButton({ findingId }: { findingId: number }) {
  const { data: status } = useLinearStatus()
  const draft = useDraftFromFinding()
  if (!status?.connected) return null
  return (
    <Button
      size="icon"
      variant="ghost"
      className={cn('size-7', draft.error && 'text-destructive')}
      aria-label="Draft a Linear issue from this finding"
      title={draft.error ? errorMessage(draft.error) : 'Draft a Linear issue'}
      disabled={draft.isPending}
      onClick={() => draft.mutate(findingId)}
    >
      {draft.isPending ? <Loader2 className="animate-spin" /> : <TicketPlus />}
    </Button>
  )
}
