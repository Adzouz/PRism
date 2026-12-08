import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import type { Repo } from '@shared/domain'
import { ErrorText } from '@/components/page'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  useConnectLinear,
  useDisconnectLinear,
  useLinearStatus,
  useLinearTeams,
  useSetRepoLinear,
} from '@/lib/api'
import { LabelPicker, labelsOfTeam, TeamPicker } from './pickers'

export function LinearSettings() {
  const { data: status } = useLinearStatus()
  const connect = useConnectLinear()
  const disconnect = useDisconnectLinear()
  const [key, setKey] = useState('')
  if (!status) return null
  if (status.connected) {
    return (
      <div className="max-w-2xl space-y-2 rounded-2xl bg-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-base font-medium">Connected as {status.user}</p>
            <p className="text-sm text-muted-foreground">
              {status.workspace} workspace. Agents read issues and draft new ones; you create them
              from the run. Pick each repository's team under Repositories.
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={disconnect.isPending}
            onClick={() => disconnect.mutate()}
          >
            Disconnect
          </Button>
        </div>
        <ErrorText error={disconnect.error} />
      </div>
    )
  }
  return (
    <form
      className="max-w-2xl space-y-3 rounded-2xl bg-surface p-5"
      onSubmit={(event) => {
        event.preventDefault()
        if (key.trim()) connect.mutate(key.trim(), { onSuccess: () => setKey('') })
      }}
    >
      <div>
        <p className="text-base font-medium">Connect Linear</p>
        <p className="text-sm text-muted-foreground">
          Agents can then read the issues a pull request references and draft new ones, which you
          create from the run. Create a personal API key in{' '}
          <a
            href="https://linear.app/settings/account/security"
            target="_blank"
            rel="noreferrer"
            className="text-primary hover:underline"
          >
            Linear → Settings → Security & access
          </a>
          . PRism stores it encrypted with a key from your macOS keychain.
        </p>
      </div>
      <div className="flex gap-2">
        <Input
          type="password"
          aria-label="Linear API key"
          placeholder="lin_api_…"
          autoComplete="off"
          value={key}
          onChange={(event) => setKey(event.target.value)}
        />
        <Button type="submit" disabled={!key.trim() || connect.isPending || !status.canStoreKey}>
          {connect.isPending && <Loader2 className="animate-spin" />}
          Connect
        </Button>
      </div>
      {!status.canStoreKey && (
        <p className="text-sm text-warning">
          This Mac cannot encrypt the key for PRism, so Linear cannot be connected.
        </p>
      )}
      <ErrorText error={connect.error} />
    </form>
  )
}

export function RepoLinear({ repo }: { repo: Repo }) {
  const { data: status } = useLinearStatus()
  const connected = status?.connected ?? false
  const teams = useLinearTeams(connected)
  const save = useSetRepoLinear()
  if (!connected) return null
  const list = teams.data ?? []
  const team = list.find((item) => item.id === repo.linearTeamId)
  return (
    <div className="space-y-2 rounded-xl bg-surface px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-medium">Linear issues</p>
          <p className="text-xs text-muted-foreground">
            The team and labels new drafts start with.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {teams.isLoading && <Loader2 className="size-4 animate-spin text-muted-foreground" />}
          {teams.data && (
            <>
              <TeamPicker
                teams={list}
                value={team ? repo.linearTeamId : null}
                none="No default team"
                disabled={save.isPending}
                onChange={(teamId) =>
                  save.mutate({
                    id: repo.id,
                    teamId,
                    labelIds: labelsOfTeam(list, teamId, repo.linearLabelIds),
                  })
                }
              />
              {team && (
                <LabelPicker
                  labels={team.labels}
                  value={repo.linearLabelIds}
                  disabled={save.isPending}
                  onChange={(labelIds) => save.mutate({ id: repo.id, teamId: team.id, labelIds })}
                />
              )}
            </>
          )}
        </div>
      </div>
      <ErrorText error={save.error ?? teams.error} />
    </div>
  )
}
