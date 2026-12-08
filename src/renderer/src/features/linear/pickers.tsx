import { Check, ChevronDown } from 'lucide-react'
import {
  linearPriorities,
  linearPriorityLabels,
  type LinearLabel,
  type LinearPriority,
  type LinearTeam,
} from '@shared/domain'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'

const trigger = 'h-7 max-w-56 font-normal'

export function TeamPicker({
  teams,
  value,
  onChange,
  none,
  disabled,
}: {
  teams: LinearTeam[]
  value: string | null
  onChange: (teamId: string | null) => void
  none?: string
  disabled?: boolean
}) {
  const current = teams.find((team) => team.id === value)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="outline" className={trigger} disabled={disabled}>
          <span className={cn('truncate', !current && 'text-muted-foreground')}>
            {current?.name ?? none ?? 'Pick a team'}
          </span>
          <ChevronDown />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-72 overflow-y-auto">
        {none && (
          <DropdownMenuItem onSelect={() => onChange(null)}>
            <Check className={cn(current && 'invisible')} />
            {none}
          </DropdownMenuItem>
        )}
        {teams.map((team) => (
          <DropdownMenuItem key={team.id} onSelect={() => onChange(team.id)}>
            <Check className={cn(team.id !== value && 'invisible')} />
            {team.name}
            <span className="ml-auto pl-3 font-mono text-xs text-muted-foreground">{team.key}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function PriorityPicker({
  value,
  onChange,
  disabled,
}: {
  value: LinearPriority
  onChange: (priority: LinearPriority) => void
  disabled?: boolean
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="outline" className={trigger} disabled={disabled}>
          <span className={cn(value === 'none' && 'text-muted-foreground')}>
            {linearPriorityLabels[value]}
          </span>
          <ChevronDown />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {linearPriorities.map((priority) => (
          <DropdownMenuItem key={priority} onSelect={() => onChange(priority)}>
            <Check className={cn(priority !== value && 'invisible')} />
            {linearPriorityLabels[priority]}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function LabelPicker({
  labels,
  value,
  onChange,
  disabled,
}: {
  labels: LinearLabel[]
  value: string[]
  onChange: (labelIds: string[]) => void
  disabled?: boolean
}) {
  const chosen = labels.filter((label) => value.includes(label.id))
  const known = new Set(labels.map((label) => label.id))
  const toggle = (id: string) =>
    onChange(
      value.includes(id)
        ? value.filter((item) => item !== id && known.has(item))
        : [...value.filter((item) => known.has(item)), id],
    )
  if (labels.length === 0) return null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" variant="outline" className={trigger} disabled={disabled}>
          <span className={cn('truncate', chosen.length === 0 && 'text-muted-foreground')}>
            {chosen.length ? chosen.map((label) => label.name).join(', ') : 'Labels'}
          </span>
          <ChevronDown />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-72 overflow-y-auto">
        {labels.map((label) => (
          <DropdownMenuItem
            key={label.id}
            onSelect={(event) => {
              event.preventDefault()
              toggle(label.id)
            }}
          >
            <Check className={cn(!value.includes(label.id) && 'invisible')} />
            <span className="size-2 shrink-0 rounded-full" style={{ background: label.color }} />
            {label.name}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export const labelsOfTeam = (teams: LinearTeam[], teamId: string | null, labelIds: string[]) => {
  const team = teams.find((item) => item.id === teamId)
  return team ? labelIds.filter((id) => team.labels.some((label) => label.id === id)) : []
}
