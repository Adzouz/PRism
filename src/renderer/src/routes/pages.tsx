import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ArrowUpRight, BellRing, ChevronDown, RotateCcw } from 'lucide-react'
import { postModeLabels, type NotificationSettings, type PostMode, type Repo } from '@shared/domain'
import { GithubIcon } from '@/components/github-icon'
import { ErrorText, Page, Section } from '@/components/page'
import { Switch } from '@/components/ui/switch'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { ThemeSwitch } from '@/components/theme-switch'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ArchiveList } from '@/features/board/archive'
import { DashboardOverview } from '@/features/dashboard/dashboard'
import { LinearSettings, RepoLinear } from '@/features/linear/settings'
import { Board } from '@/features/board/board'
import { SyncIndicator } from '@/features/board/sync-indicator'
import { RunsList } from '@/features/runs/runs-list'
import { RepoSetup } from '@/features/onboarding/repo-setup'
import { ResetConfiguration } from '@/features/onboarding/reset'
import { StepAgent } from '@/features/onboarding/step-agent'
import { StepGithub } from '@/features/onboarding/step-github'
import { OpenNotificationSettings } from '@/features/onboarding/step-notifications'
import { StepRepos } from '@/features/onboarding/step-repos'
import {
  invoke,
  keys,
  useAction,
  useBoardSettings,
  useConfigStatus,
  useNotificationSettings,
  usePostMode,
  useRepos,
  useSetNotificationSettings,
  useSetPostMode,
  useSetRepoPostMode,
  useSkillsChanged,
  useTestNotification,
} from '@/lib/api'
import { useRepoFocus } from '@/lib/repo-focus'
import { cn } from '@/lib/utils'

function greeting() {
  const hour = new Date().getHours()
  if (hour < 12) return 'Good morning'
  if (hour < 18) return 'Good afternoon'
  return 'Good evening'
}

export function DashboardPage() {
  const { data: status } = useConfigStatus()
  return (
    <div className="pb-10">
      <div className="space-y-10">
        <section className="drag relative overflow-hidden rounded-2xl bg-surface px-10 py-14">
          <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top_right,var(--primary)_0%,transparent_60%)] opacity-35" />
          <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_bottom_left,var(--accent-foreground)_0%,transparent_55%)] opacity-15" />
          <div className="relative space-y-3">
            <p className="text-sm font-medium text-accent-foreground">Dashboard</p>
            <h1 className="text-5xl font-semibold tracking-tight">{greeting()}</h1>
            <p className="text-lg text-muted-foreground">
              Your reviews, your pull requests and your agents, in one place.
            </p>
          </div>
        </section>

        {status && !status.valid && (
          <Link
            to="/onboarding"
            className="flex items-center gap-4 rounded-2xl bg-primary p-5 text-primary-foreground outline-none transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          >
            <div className="flex size-12 items-center justify-center rounded-full bg-white/15">
              <GithubIcon className="size-5" />
            </div>
            <div className="flex-1">
              <p className="text-lg font-medium">Finish setting up PRism</p>
              <p className="text-sm text-primary-foreground/75">
                {status.issues[0]?.message ?? 'Some settings need your attention.'}
              </p>
            </div>
            <ArrowUpRight className="size-5" />
          </Link>
        )}

        <DashboardOverview />
      </div>
    </div>
  )
}

export function ReviewsPage() {
  return (
    <Page eyebrow="Pull requests" title="Reviews" actions={<SyncIndicator />} fill>
      <Board tab="reviews" />
    </Page>
  )
}

export function MyPrsPage() {
  return (
    <Page eyebrow="Pull requests" title="My PRs" actions={<SyncIndicator />} fill>
      <Board tab="mine" />
    </Page>
  )
}

export function ArchivePage() {
  return (
    <Page eyebrow="Pull requests" title="Archive" description="Kept out of the way, restorable.">
      <ArchiveList />
    </Page>
  )
}

export function RunsPage() {
  return (
    <Page eyebrow="Agents" title="Runs" description="Every agent run, live and past.">
      <RunsList />
    </Page>
  )
}

function PostModePicker({
  value,
  onChange,
  inherit,
  label,
}: {
  value: PostMode | null
  onChange: (value: PostMode | null) => void
  inherit?: string
  label: string
}) {
  return (
    <ToggleGroup
      type="single"
      value={value ?? 'default'}
      onValueChange={(next) => next && onChange(next === 'default' ? null : (next as PostMode))}
      aria-label={label}
    >
      {inherit && <ToggleGroupItem value="default">Default ({inherit})</ToggleGroupItem>}
      {(['draft', 'submit'] as const).map((mode) => (
        <ToggleGroupItem key={mode} value={mode}>
          {postModeLabels[mode]}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}

function PostingOptions() {
  const { data: mode } = usePostMode()
  const save = useSetPostMode()
  return (
    <div className="flex max-w-2xl items-center justify-between gap-4 rounded-2xl bg-surface p-5">
      <div>
        <p className="text-base font-medium">Post reviews</p>
        <p className="text-sm text-muted-foreground">Each repository can override it.</p>
      </div>
      {mode && (
        <PostModePicker
          label="Default post mode"
          value={mode}
          onChange={(next) => next && save.mutate(next)}
        />
      )}
    </div>
  )
}

function RepoPostMode({ repo }: { repo: Repo }) {
  const { data: mode } = usePostMode()
  const save = useSetRepoPostMode()
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-surface px-4 py-3">
      <p className="text-sm font-medium">Post reviews</p>
      <PostModePicker
        label={`Post mode for ${repo.owner}/${repo.name}`}
        value={repo.postMode}
        inherit={mode ? postModeLabels[mode].toLowerCase() : 'global'}
        onChange={(postMode) => save.mutate({ id: repo.id, postMode })}
      />
    </div>
  )
}

function BoardOptions() {
  const { data: settings } = useBoardSettings()
  const save = useAction(
    (value: { autoArchiveDone: boolean }) => invoke('board:setSettings', value),
    [keys.boardSettings],
  )
  return (
    <label className="flex max-w-2xl items-center justify-between gap-4 rounded-2xl bg-surface p-5">
      <div>
        <p className="text-base font-medium">Archive done pull requests</p>
        <p className="text-sm text-muted-foreground">
          Merged or closed PRs move to the Archive 24 hours after they finish.
        </p>
      </div>
      <Switch
        checked={settings?.autoArchiveDone ?? true}
        onCheckedChange={(autoArchiveDone) => save.mutate({ autoArchiveDone })}
      />
    </label>
  )
}

const notificationRows: {
  key: keyof NotificationSettings
  title: string
  description: string
}[][] = [
  [
    {
      key: 'needsYou',
      title: 'Agent questions',
      description: 'An agent waits for your answer. Reply right from the notification.',
    },
    {
      key: 'runFinished',
      title: 'Finished runs',
      description: 'A run is done and ready to post, or it failed.',
    },
    {
      key: 'reviewRequested',
      title: 'Review requests',
      description: 'Someone asks for your review.',
    },
    {
      key: 'ciFailed',
      title: 'Failing checks',
      description: 'A check fails on one of your pull requests.',
    },
  ],
  [
    {
      key: 'dockBadge',
      title: 'Dock badge',
      description: 'Counts agent questions and runs ready to post.',
    },
    {
      key: 'menuBar',
      title: 'Menu bar',
      description: 'What needs you and the agents running, one click away.',
    },
  ],
]

function NotificationOptions() {
  const { data: settings } = useNotificationSettings()
  const save = useSetNotificationSettings()
  const test = useTestNotification()
  return (
    <div className="max-w-2xl space-y-3">
      {notificationRows.map((rows) => (
        <div key={rows[0]!.key} className="divide-y rounded-2xl bg-surface">
          {rows.map((row) => (
            <label key={row.key} className="flex items-center justify-between gap-4 px-5 py-4">
              <div>
                <p className="text-base font-medium">{row.title}</p>
                <p className="text-sm text-muted-foreground">{row.description}</p>
              </div>
              <Switch
                checked={settings?.[row.key] ?? true}
                disabled={!settings}
                onCheckedChange={(checked) => save.mutate({ [row.key]: checked })}
              />
            </label>
          ))}
        </div>
      ))}
      <div className="flex flex-wrap items-center justify-between gap-3 px-1">
        <p className="max-w-md text-sm text-muted-foreground">
          Banners show while PRism is in the background. Hidden pull requests stay quiet. Nothing
          shows up? Turn PRism on in System Settings → Notifications.
        </p>
        <div className="flex items-center gap-2">
          <OpenNotificationSettings />
          <Button
            size="sm"
            variant="outline"
            disabled={test.isPending}
            onClick={() => test.mutate()}
          >
            <BellRing />
            Send a test
          </Button>
        </div>
      </div>
      <ErrorText error={save.error ?? test.error} />
      {test.data === false && (
        <p role="alert" className="text-sm text-destructive">
          This Mac does not support notifications from PRism.
        </p>
      )}
    </div>
  )
}

export function SettingsPage() {
  const { data: info } = useQuery({
    queryKey: ['app', 'info'],
    queryFn: () => window.prism.invoke('app:info'),
  })

  useSkillsChanged()
  const { data: repos = [], isSuccess: reposLoaded } = useRepos()
  const { data: status } = useConfigStatus()
  const open = useRepoFocus((state) => state.openRepoId)
  const setOpen = useRepoFocus((state) => state.setOpen)
  const reveal = useRepoFocus((state) => state.reveal)
  const scrollTo = useRepoFocus((state) => state.scrollTo)
  const scrolled = useRepoFocus((state) => state.scrolled)

  useEffect(() => {
    if (scrollTo === null || !reposLoaded) return
    const frame = requestAnimationFrame(() => {
      document
        .getElementById(`repo-${scrollTo}`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      scrolled()
    })
    return () => cancelAnimationFrame(frame)
  }, [scrollTo, reposLoaded, scrolled])

  return (
    <Page eyebrow="Preferences" title="Settings">
      <Section title="GitHub">
        <div className="max-w-3xl">
          <StepGithub />
        </div>
      </Section>
      <Section title="Agent">
        <div className="max-w-3xl">
          <StepAgent />
        </div>
      </Section>
      <Section title="Repositories">
        <div className="max-w-3xl space-y-3">
          <StepRepos onAdded={reveal} />
          {repos.map((repo) => {
            const issues = status?.issues.filter((issue) => issue.repoId === repo.id) ?? []
            const expanded = open === repo.id
            return (
              <div key={repo.id} id={`repo-${repo.id}`} className="scroll-mt-6 rounded-2xl border">
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => setOpen(expanded ? null : repo.id)}
                  className="flex w-full items-center justify-between gap-3 rounded-2xl px-5 py-4 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="font-mono text-sm">
                    {repo.owner}/{repo.name}
                  </span>
                  <span className="flex items-center gap-2">
                    {issues.length > 0 ? (
                      <Badge variant="warning">{issues.length} to fix</Badge>
                    ) : (
                      <Badge variant="success">Ready</Badge>
                    )}
                    <ChevronDown
                      className={cn('size-4 transition-transform', expanded && 'rotate-180')}
                    />
                  </span>
                </button>
                {expanded && (
                  <div className="space-y-4 border-t p-4">
                    <RepoPostMode repo={repo} />
                    <RepoLinear repo={repo} />
                    <RepoSetup repo={repo} />
                  </div>
                )}
              </div>
            )
          })}
          <Button variant="outline" asChild>
            <Link to="/onboarding">
              <RotateCcw />
              Run onboarding again
            </Link>
          </Button>
        </div>
      </Section>
      <Section title="Board">
        <BoardOptions />
      </Section>
      <Section title="Posting">
        <PostingOptions />
      </Section>
      <Section title="Linear">
        <LinearSettings />
      </Section>
      <Section title="Notifications">
        <NotificationOptions />
      </Section>
      <Section title="Appearance">
        <div className="flex max-w-2xl items-center justify-between gap-4 rounded-2xl bg-surface p-5">
          <div>
            <p className="text-base font-medium">Theme</p>
            <p className="text-sm text-muted-foreground">Follow macOS or pick one.</p>
          </div>
          <ThemeSwitch showLabels />
        </div>
      </Section>
      <Section title="Danger zone">
        <ResetConfiguration />
      </Section>
      {info && (
        <p className="font-mono text-xs text-muted-foreground">
          PRism {info.version} · {info.platform}
        </p>
      )}
    </Page>
  )
}
