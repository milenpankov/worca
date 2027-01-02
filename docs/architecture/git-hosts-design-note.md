# Git hosts and connections — design note

Status: Proposal, for maintainer decision. Describes checkout `62835007b`.
Issues: 1737 (provider contract), 1986 (GitHub Enterprise Server), 1727 (PR status rate limit, closed), 1577
(Bitbucket Server, closed, implemented), 1753 (other single-provider areas). Open PR 2065 (GitLab, not merged).

## 1. Summary

The decision asked of the maintainers:

- Accept one provider contract (plain data, one result envelope, declared capabilities) that every built-in host meets.
- Accept a connection registry in core: a remote or PR link reaches a host only through a configured connection. Today's
  env vars and `gh` logins become connections automatically.
- Accept removing the implicit `gh` fallback once GitHub Enterprise Server hosts are connections.
- Accept stored PR status per run and connection (several PRs per run), one sync owner, one gate per connection and account.
- Accept the PR order in section 10 (GitLab first, plugins last).

## 2. Terms

| Term | Meaning |
|---|---|
| provider | Code that speaks one API: github, azure, bitbucket, bitbucket-server, gitea, forgejo, codeberg (gitlab: PR 2065, not merged) |
| connection | One configured server: provider + address + credentials (+ account, limits) |
| remote | A git remote URL of a project |
| PR link | The URL of a pull request |
| account | The identity a token acts as |
| capability | A named thing a provider can do (`pr.create`, `pr.watch`, ...) |

Naming clash: `src/shared/connections.mjs` (`connectionOf`, `connectionKey`) already means *model* connections.
Recommendation: call the new thing "host connection" in code (`hostConnections`).

## 3. What exists today

| Done | Where |
|---|---|
| GitHub is an adapter on `gh` | `src/core/pr/github.mjs` `createGithubPr` |
| Table of hosts, REST hosts wrapped | `src/core/git-info.mjs` `FORGES`, `restForge` |
| Azure, Bitbucket Cloud, Bitbucket Server, Gitea, Forgejo, Codeberg | `src/core/pr/azure.mjs`, `bitbucket.mjs`, `bitbucket-server.mjs`, `gitea-family.mjs` `makeFamilyPr`, `family.mjs` `FAMILY_PR` |
| Bitbucket Server (1577) | `bitbucket-server.mjs`, git `http.extraheader` in `bitbucket-server-credentials.mjs`, REST Bearer header in `bitbucket-server.mjs` |
| Shared REST client with error kinds | `src/core/pr/rest.mjs` `createRestClient` |
| Persisted rate-limit gate with reset time | `src/core/host-rate-limit.mjs` |
| Some of the 1727 fixes (two done, one partly, three not done) | section 8 |

| Missing |
|---|
| No declared contract or capabilities. GitHub keeps its own names (`lookup`, `prChecks`) and its own error reasons. |
| Detection is an `if` chain: `src/core/forge.mjs` `forgeOf`, `forgeOfPrUrl`, `prIdentity`, `linkTargetOf`. |
| `adapterFor` in `git-info.mjs` still falls back to `FORGES.github`. |
| GitHub Enterprise Server is not recognised. |
| No settings for hosts. The gate is not per account. Stale status is not shown. No host plugin kind. |

The issue's "18 files with host checks" is now about 90 consumer files by plain grep (method in section 6).

## 4. The provider contract

### 4.1 Today: operations by adapter

| Operation | Today's name, input → output | GitHub | Azure | BB Cloud | BB Server | Gitea family |
|---|---|---|---|---|---|---|
| available | `available({env,host})` (only the Gitea family uses `host`) → `{ok}` or `{ok:false,reason}` | `hasGh` | yes | yes | yes | per host |
| create | `createPr({base,head,title,body,baseRepo,pushRepo,draft,env})` → `{ok,url,number,existed}`; GitHub takes `{projectDir,base,head,title,body,repo,headOwner,draft}` | no `number`, no `kind` | plus `workItemId` | yes | yes | yes |
| view, find for branch | `viewPr`, `findPrForBranch({head,baseRepo,includeClosed,strict})` → record or `null` | inside `lookup` | yes | yes | yes | yes |
| checks | `prCheckFacts`; GitHub `prChecks` | yes | yes | yes | statuses only | yes |
| merge state | in the record, `prMergeable` | yes | yes | memo `/conflicts` | memo `/merge` | yes |
| watch snapshot | `prWatchSnapshot({prUrl})` → `{ok,pr:{contexts,threads,reviews}}` | github.com URLs only | yes | yes | no threads, no reviews | yes |
| failed log, reply, comment | `failedBuildLog`, `replyToThread`, `prComment` | yes | yes | yes | stubs | yes |
| list for metrics | `src/core/metrics/prs.mjs` calls adapters directly | own `gh api graphql` | `listPullRequests` | `listPullRequestsForBranches` | none | yes |
| mark ready, close | none | none | none | none | none | `markReady`, `closePr`, no caller |
| PR body, issues, releases, chips | `git-info.mjs` `readPrBody`, `editPrBody`, `createIssue`, `createDraftRelease`, `ghItemSummaries` | yes | partly (`prSummary`, `workItemSummaries`) | none | none | none |
| link recognition | central in `forge.mjs`, not in adapters | | | | no `linkTargetOf` branch | |

PR record today (every `toPr`, GitHub `normalizePr`): `{state: OPEN|MERGED|CLOSED|null, url, number, isDraft,
mergeable: MERGEABLE|CONFLICTING|UNKNOWN}`. GitHub `normalizePr` passes any upper-cased state through and gives `''`, not
`null`, for a missing one (`github.mjs:248-254`). The verdict comes from `prVerdictOf` and `openPrVerdict`; `withVerdict`
is only the flag.

### 4.2 Where adapters differ today

- The same failure is spelled three ways: `createPr` returns `kind`; `lookupFailure` returns `null` or rethrows;
  `watchFailure` returns `class` without `retryAt`. `restFailure` in `git-info.mjs` maps to `reason`. GitHub parses `gh`
  stderr.
- A 429 on create becomes `failed` and loses the reset time.
- Non-strict reads (`prLifecycleState`, `prMergeable`, `prChecks`, `prCheckFacts`) turn a 429 into `null` or `UNKNOWN`.
- A 404 is `failed` with a status; there is no `not-found` kind.
- Core itself spells it both ways: `rate-limited` in `restFailure` (`git-info.mjs:740`) and GitHub `lookup` and `prBaseOf`
  (`github.mjs:384,440`); `rate-limit` in `watchFailure` (`pr/rest.mjs:12`), `github.mjs:260` and `pr-watch.mjs:435,565`.
  Plugins say `rate-limit` (`src/core/plugin-shim.mjs`).
- "Cannot" is expressed four ways: `kind:'unsupported'`, stubs returning `{ok:false,error}`, `forkRefusal: null`, missing
  exports.
- Adapters hold module state: `bitbucket.mjs` `mergeMemo` and privacy, `bitbucket-server.mjs` `mergeMemo`, `github.mjs`
  `provenanceCache`.
- Gate keys are inconsistent: `host-rate-limit.mjs` `readLimitKey` gives `<host>:graphql` for Bitbucket Server and the Gitea family, `dev.azure.com:api` for Azure and
  `api.bitbucket.org:api` for Bitbucket Cloud (`host-rate-limit.mjs:28-33`).
- Correction to 1737: `restLookup` passes `strict: true` (`git-info.mjs:745,748`; `lookupPrForBranch` at `:872-878`
  does not itself), so a 429 there is `rate-limited` with `retryAt`, not "no PR". A 404 still returns `null` even in strict
  mode (`lookupFailure` in `pr/rest.mjs`). The other reads above still swallow a 429.
- The gate applies to GETs only (`pr/rest.mjs`). Create-time lookups pass `gate:false`. `metrics/prs.mjs:155` runs
  `gh api graphql` without `ghRead`, so it skips the persisted gate.

### 4.3 Proposed contract (shape only)

- Adapter = `{ provider, label, capabilities: Set, matches(connection, parsedUrl), ...operations }`. Stateless apart from
  caches keyed by connection. Every operation takes `{ connection, credentials, ... }` and plain data.
- One result envelope: `{ ok: true, ...data }` or `{ ok: false, kind, message, retryAt?, status? }`.
  Kinds: `auth`, `rate-limit`, `network`, `timeout`, `not-found`, `unsupported`, `conflict`, `failed`
  (spelling aligned with the plugin kinds). "No PR" is `{ ok: true, pr: null }`, never a failure.
- Capabilities: `pr.create`, `pr.read`, `pr.list`, `pr.checks`, `pr.watch`, `pr.comment`, `pr.reply`, `pr.ready`,
  `pr.close`, `pr.body`, `release.draft`, `issue.create`, `links`, `forks`. The dispatcher refuses a missing capability
  with `kind:'unsupported'` before any push or request. The UI reads capabilities to hide or explain.
- Operations: one per row of the matrix in 4.1, plus link recognition (`parsePrUrl`, `parseRemote`) moving from
  `forge.mjs` into the adapter.

## 5. The connection registry

**Shape** (fields):

- `id`, `provider`, `address` (https origin plus optional path for sub-path installs), `apiBase?`
- `sshHosts?` (ssh names and aliases that mean this server), `scope?` (owner or org path prefixes, for two accounts on one host)
- `credentials` (references only: env var name, secret id, `gh` login, App, person broker; never a token value in settings)
- `account?`, `limits?` (poll interval, request budget, reserved share), `source` (`settings` | `env` | `gh`)

**Where it lives:**

- User-added connections go in `~/.worca-cc/settings.json` (`src/core/settings.mjs` `readSettings`, `src/core/home.mjs`)
  under one new key. Derived connections are built in memory at start from env and `gh` and never written back.
- Today there is no settings key for Git hosts. The secrets vault accepts model and provider fields, no Git-host field
  (`src/core/secrets/settings-resolver.mjs:4-17`). The persisted host state is `~/.worca-cc/gitea-hosts.json`
  (`src/core/gitea-hosts.mjs`) and `~/.worca-cc/pr/host-limits.json` (`host-rate-limit.mjs:20`).

**Today's env vars become connections:**

| Today | Becomes |
|---|---|
| GitHub: `GH_TOKEN`/`GITHUB_TOKEN`, `WORCA_GH_READ_TOKEN`, `WORCA_GH_WRITE_TOKEN`, `WORCA_GH_APP_*`, `WORCA_GH_AS_PERSON` with `WORCA_BROKER_URL`, `GH_HOST` (`github-credentials.mjs` `readGithubCredentials`, `asPersonMode`, `github-app.mjs`, `git-info.mjs:81`) | one `github.com` connection |
| Azure: `WORCA_ADO_*`, `AZURE_DEVOPS_EXT_PAT` | `dev.azure.com` |
| Bitbucket Cloud: `WORCA_BB_*`, `WORCA_BB_EMAIL` | `bitbucket.org` |
| Bitbucket Server: `WORCA_BB_SERVER_HOSTS` + one `WORCA_BB_SERVER_TOKEN`, `WORCA_BB_SERVER_READ_TOKEN`, `WORCA_BB_SERVER_WRITE_TOKEN` | one per host, sharing the token reference |
| Gitea, Forgejo: `WORCA_GITEA_HOSTS`, `WORCA_GITEA_TOKEN_<SUFFIX>`, `WORCA_GITEA_READ_TOKEN_<SUFFIX>`, `WORCA_GITEA_WRITE_TOKEN_<SUFFIX>`, flavour probed by `gitea-hosts.mjs` `probeHost` | one per host |
| Codeberg: `WORCA_CODEBERG_*` | `codeberg.org` |
| GitLab: `WORCA_GITLAB_HOSTS`, `WORCA_GITLAB_TOKEN`, `WORCA_GITLAB_READ_TOKEN`, `WORCA_GITLAB_WRITE_TOKEN`, `WORCA_GITLAB_API_BASE` (PR 2065, not merged; also covers `gitlab.com` without a host list) | one per host |

**`gh` logins become connections.** Today Worca only asks `gh auth token --hostname <host>` (`git-info.mjs` `ghHasLogin`,
used by `projectHasPrHost`; `metrics/prs.mjs:127` also runs `gh auth status --hostname github.com`; `src/core/setup/detect.mjs` with `GH_HOST`). It never reads `hosts.yml`, never reads
`GH_ENTERPRISE_TOKEN` (`github-credentials.mjs` only strips it), and handles only the active account. Proposal: a remote
whose host has a `gh` login becomes a derived `github` connection with credential `gh:<host>`. This keeps GitHub
Enterprise Server users working (section 7).

**Matching a remote or PR link** (ordered rules):

1. Normalise the host (`forge.mjs` `parseRemoteUrl`, `HOST_ALIASES`).
2. Resolve ssh aliases as today (`git-info.mjs` `resolveSshAlias`, uses `ssh -G`, only in `listRemotes` and
   `resolveRemoteUrl`; `gitEnvFor` does not resolve aliases), plus `sshHosts`.
3. Several servers of one type are simply several connections.
4. Two accounts on one host: longest `scope` prefix wins, then a per-project pin.
5. Still ambiguous or no match: no PR host, and the UI offers "add a connection".

`git config url.*.insteadOf` is never read by Worca, but `git remote -v` shows the rewritten URL, so `listRemotes` already sees rewrites (checked with git 2.56).

**Token rule.** A token is sent only to its connection's address (origin and path prefix). A remote URL alone never
creates a connection or causes a send. Cross-origin redirects drop credentials: `gitea-family.mjs` uses
`redirect:'error'`, `bitbucket.mjs` `send` drops auth on foreign redirects. Azure and Bitbucket Server use default fetch
redirects; on Node 22 (`package.json` requires `>=22.19`) undici drops `Authorization` on a cross-origin redirect (checked
with a probe), so they are not exposed. Today this holds per host type
(`host-credentials.mjs` `gitEnvFor` + `stripAllForgesExcept`, URL-scoped credential helpers, REST `check` guards),
except that one Bitbucket Server token goes to every listed host and Gitea hosts with colliding suffixes share a token.
With `gh`, which host gets `GH_TOKEN` is decided by `gh` (not verified).

**Plugin connections.** Work is under way to give `github-source` several `multiProfile` connections, each with its own
config, secrets and state (`src/core/plugin-config.mjs`), bound per project or workspace (`source-bindings.mjs`). For now
they are not host connections: a task source needs Issues read/write, a PR host contents and PR write (see section 11).

## 6. Inventory of host-tied places

Method (repeatable): grep `src`, `ui/server`, `ui/routes`, `ui/public` for `github.com`, `dev.azure.com`, `bitbucket`,
`gitea`, `forgejo`, `codeberg`, `forgeOf`, `FORGES`, `'github'`, `'azure'`, `ghAvailable`, `adoAvailable`; exclude the
Copilot model provider and the files that define hosts: `.mjs` files only, path names dropped when they match
`copilot|forge\.mjs|-credentials|github-app|/pr/|bitbucket|gitea|-remote\.mjs`. Result: 90 files. Other single-provider
areas are out of this note (1753).

**Removed** (the default goes away):

| Where | What |
|---|---|
| `git-info.mjs` `adapterFor` | default to `FORGES.github` |
| `git-info.mjs` `projectHasPrHost` | counts any host with a `gh` login |
| `git-info.mjs` `ghUsable` | `!restCredential() \|\| hasGh()` |
| `git-info.mjs` `restBaseRemote` | returning null sends work to GitHub |
| `src/core/automations.mjs` `forgeOfRepo` | "not dev.azure.com means github" |
| `pr-description.mjs`, `pr-template.mjs` | default `forge = 'github'` |
| `ui/routes/history/pull-requests.mjs`, `ui/public/chat/change-cards.mjs` | label defaults |
| `clone-project.mjs` `classify`, `ask/clone-proposal.mjs` | `host = 'github.com'` default |
| history and runs routes (`history.mjs:17,20`, `runs.mjs:58,76` send `ghAvailable` plus `prHosts`), `ui/public/history/history-cache.mjs:143` (derives `adoAvailable`), `pr-eligible.mjs`, `runs/run-items.mjs`, `ui/public/app.js:38-39` | `ghAvailable`/`adoAvailable` pair |
| `git-info.mjs:494` `issueClosingLine` | github.com only |
| `pr-status-read.mjs:44` | branches on `gh-unavailable` and `projectHasPrHost` |
| `ui/server/pull-requests.mjs:36` | `NO_PR_HOST` says "install the GitHub CLI" |
| `ui/routes/history/pull-requests.mjs:354`, `:263` | `/api/pr/crosslink` needs `hasGh()`; the issue reference is GitHub only |
| `pr-auto-finish.mjs:24` | `forgeOf(...) === 'github'` gate |
| `ui/public/run-head.mjs:285` | `parseGithubPrUrl` for the PR label, so GitHub Enterprise Server links get none |
| `ui/public/app.js:6003` | github.com-only link |

**Moves behind the contract:**

| Where | What |
|---|---|
| `forge.mjs` | detection and URL parsers |
| `git-info.mjs` | GitHub-only ops: `readPrBody`, `editPrBody`, `createIssue`, `createDraftRelease`, `ghItemSummaries`, `ghRepoAccess`, `ghForkRepo`, `ghApi` for automations |
| `host-credentials.mjs` | `gitEnvFor` switch |
| `git-sync.mjs` | `remoteInfo` |
| `metrics/prs.mjs`, `metrics/sync.mjs` | `forgeOfSlug`, direct adapter calls, own `gh` GraphQL, slugs |
| `pr-watch.mjs` | global `hostPauseUntil` |
| `automations.mjs`, `automation-reviews.mjs` | host-tied through `forgeOfRepo` |
| `ui/server/automations.mjs` | `projectAutomationRepo` (github and azure only; defined only here) |
| `automation-github.mjs`, `automation-azure.mjs`, `automation-identity.mjs` | per-host automation code |
| `ui/server/pull-requests.mjs:320-360` | Azure-only work-item logic |
| `ui/server/sequence-pr.mjs:33`, `workspace-prs.mjs:98` | gate Watch PR on `forgeOfPrUrl` |
| `ui/server/ask-threads.mjs:160-162` | calls `ghItemSummaries` and Azure `prSummary` |
| `sources.mjs:99-106`, `src/shared/chat-run-start.mjs:79` | `github`/`azure` source types |
| `ask/scope-links.mjs:47-48`, `ask/tool-deps.mjs:110` | host-tied links and tools |
| `src/shared/run-model.mjs:88-90` | "open on GitHub" and other wording chosen by URL |
| `ui/public/ask-ref-chips.mjs:21-24` | chip host grammar |
| `ui/public/automations-view.mjs:173,239` | only github.com and dev.azure.com event links are clickable |
| `pr-post.mjs` | `reviewHostFor` |
| `marketplace-publish.mjs:46-50` | publishing to GitHub and Azure |
| `clone-project.mjs` `planClone`, `project-create.mjs` `checkRemoteUrl` | host checks |
| `ask/tools.mjs` | `PR_HOSTS` |
| `ui/server/run-start-body.mjs` | `normalizeRunSource` |
| `src/shared/chip-refs.mjs` | chip host grammar |
| ship-it, automations view, team-metrics UI | wording branches per host |
| `host-rate-limit.mjs` | `readLimitKey` |
| `src/cli/container-hardened.mjs` `GIT_HOSTS`, `egress-proxy.mjs` `DEFAULT_ALLOW` | a listed host gets egress through `--git-host` (`container-hardened.mjs:263`); connection hosts outside these lists get none |

**Stays:**

- Per-host credential modules (`*-credentials.mjs`, `github-app.mjs`, the broker GitHub slot).
- Per-host URL grammar in `src/shared/*-remote.mjs`, reached through adapters.
- Setup and `gh` sign-in checks, credential screens, docs links.
- Command-safety lists (`ask/command-policy.mjs`, `workflow-tests/try-guard-env.mjs`).
- Single-host plugins (`github-source`, `azure-boards-source`, `pr-review`). Work is under way to give `github-source`
  several `multiProfile` connections (github.com and GitHub Enterprise Servers); that stays inside the plugin (section 5).

## 7. Removing the `gh` fallback

**Who depends on it today:**

- GitHub Enterprise Server and `*.ghe.com` users with `gh auth login --hostname`. Create PR, find PR and the Runs list
  status work through `gh`. The checks panel, Watch PR, Resolve and the draft release do not, because `forgeOfPrUrl` and `parseGithubPrUrl` accept
  only github.com (`ui/routes/history/pull-requests.mjs:205-242`, `git-info.mjs:898`). The issue closing line uses
  `parseGithubIssueUrl` (`git-info.mjs:483`), automations use `forgeOf` in `projectAutomationRepo`, chips use `GH_URL_RE`
  (`chip-refs.mjs:11`).
- REST-host projects with no REST credential: `restBaseRemote` returns null only when no REST host has a credential anywhere (`git-info.mjs:830-834`), not per project, and then work goes to `gh pr list`.
- Unknown hosts: Create PR is offered because `available` checks only `hasGh()` (`github.mjs:553`);
  then `gh pr create` fails (not verified end to end).
- `github-source` falls back to `gh auth token` without a host (`plugins/github-source/connector/gh-cli.mjs`).
  With the connections under way (section 5), one for another host needs `--hostname` there (1986) or its own token.

**How they keep working:**

- Derived `gh:<host>` connections first (same behaviour), then proper GitHub Enterprise Server connections (1986) with
  API base `https://github.example.com/api/v3`.
- Unknown hosts get "no PR host" plus the add-connection offer instead of a failing push.
- `gh` stays as a credential source and as GitHub's transport until a later PR decides otherwise.

**Risk:** App mode on an enterprise host mints against `api.github.com` (`github-app.mjs` `API`); not verified that it fails.

## 8. Stored PR status, sync owner, rate-limit gate

**Today:**

- Columns `pipelines.pr_url`, `pr_number`, `pr_state`, `pr_checked_at`, `pr_verdict`, `pr_base`, `pr_auto`
  (`src/core/db.mjs`) and table `pipeline_member_prs` per workspace member.
- Writers: `runs/run-record.mjs` `persistPrState`, `persistMemberPrState`, `persistPrBase` (`:385`), and the `pr_auto` writer in `pr-auto.mjs`.
- Caches: `~/.worca-cc/pr/status.json` (`pr-status-cache.mjs`, TTLs in `entryFresh`, `singleFlight`), metrics `pr-cache.json`.
- No provider, host, account or last failure is stored. A single-project run has one PR.

**1727 fixes:**

| Fix | State |
|---|---|
| Merged PRs not re-queried | done (`pr-status-read.mjs` `readPrStatusFor`) |
| Shared refresh | partly: per PR key, not per pass; `runs/run-history.mjs` `enrichPipelinesPr` runs per POST |
| Batching | not done (rare re-check done through TTLs) |
| Stop at limit | done |
| Limit shown to the person | not done (`stale: true` unread; `rateLimitedUntil` from `/api/pr/checks` unread) |
| `/api/runs` skips PR reads | not done (`ui/routes/runs/runs.mjs` `withPr:true`) |

**Proposal:**

- One stored record per (run, connection, repository, number): provider, link, state, checked at, last failure (kind,
  retryAt). Workspace member PRs become rows of the same store.
- Views read only the store.
- One sync owner on the server groups due PRs per connection and repository (batched where the adapter can list),
  shared by all tabs.
- Gate key = connection id + account + resource, replacing `host:resource`. Watch PR pauses per connection. The gate must cover GETs, create-time lookups and the metrics GraphQL call.

**Constraints kept (from 1737):**

- Kept checkouts until close (`checkout.mjs` `releaseKeptCheckouts`) and the draft release on merge
  (`draft-release.mjs` `draftReleasesOnMerge`) need state with nobody looking. Today they use live `prLifecycleState` at
  boot and hourly, not written back.
- The PR card follows running checks every 20 s (`ui/public/run-page/pr-status.mjs` `PR_STATUS_POLL_MS`) and stops on a
  failed read. The owner keeps a fast lane for open cards.
- No PR host or never pushed stays "Ready to ship". Unknown is not "no PR" (`pr-status-read.mjs`,
  `src/shared/run-model.mjs` `prUnknown`).
- At the limit the person sees it and when it resumes.
- A project that moves provider keeps its merged PRs as recorded.

## 9. Migration and compatibility

| Surface | What changes | What the user does |
|---|---|---|
| Settings | New key, optional. Absent key = derived connections only. | nothing |
| Env vars | All current names keep working as derived connections. New per-connection overrides are additive. | nothing |
| Containers | `docker/compose.yml` pass-through list, `forges.env` written by `src/cli/container.mjs`, `docker/entrypoint.sh` credential log, `GIT_HOSTS`, egress lists keep their names. Connection hosts may later feed egress. | nothing |
| Recorded PRs | Existing `pipelines.pr_*` rows, `pipeline_member_prs`, `pr_watches` (keyed by URL) and `automation_events.pr_url`/`prs` map to a connection by URL at read time; connection id filled lazily or in one idempotent pass. Unmatched rows keep their last state, read-only. | nothing |
| Plugin API | No change until the last PR. Plugin error kinds (`plugin-shim.mjs`) stay. A new contribution kind (`plugin-manifest.mjs` `KNOWN_TOP`) is added, not changed. | nothing |
| GitLab (PR 2065, not merged) | Its env vars become derived connections like the others. | nothing |

## 10. Order of work

Each PR is usable alone. The `github-source` part of 1986 (several connections in the plugin) is independent of this
order and can land at any time.

| # | PR | Must prove |
|---|---|---|
| 1 | This design note | Maintainers decide |
| 2 | GitLab (PR 2065) on today's structure | GitLab end to end; no registry dependency |
| 3 | Align adapters on the contract, no behaviour change (one envelope, capabilities, GitHub op names, `retryAt` kept on create and watch) | Identical results for every built-in host, plus a table of refusals |
| 4 | Connection registry, read-only and derived (env + `gh` logins), matching and token rule | Every existing env setup resolves each remote to the same provider as today; no token leaves its address (table of remotes × setups) |
| 5 | GitHub Enterprise Server as connections (1986) | Create, watch, checks, clone, automations on a configured host; github.com unchanged |
| 6 | Remove the `gh` fallback | Unknown hosts get "no PR host" before any push; users with `gh` logins still work |
| 7 | Connections in Settings; "add a connection" from an unknown remote | Add, edit, remove without restart; tokens never stored in settings in plain text |
| 8 | Stored PR status per connection, sync owner, gate per connection and account, several PRs per run | Fewer requests than today on a large History; limit shown with resume time; the 1737 constraints hold |
| 9 | Remaining inventory moves (automations, metrics, marketplace, chips); may split per area | Same behaviour per area |
| 9b | Core names no provider, proved by a guard (1737) | A guard fails when core names a provider outside adapters and credential modules |
| 10 | Hosts from plugins: a new contribution kind on the proven contract | Last |

## 11. Open questions

| Question | Recommendation | Rejected, and why |
|---|---|---|
| Where connections live | `settings.json` plus derived in memory | Separate file: second source of truth. Env only: no UI, no per-host tokens |
| Where tokens live | Env or secrets store, by reference | Tokens in settings: plain text on disk |
| Keep `gh` | As a connection credential, not as a provider fallback | Drop `gh`: breaks GitHub Enterprise Server and native users. Keep the fallback: sends work to hosts nobody configured |
| Two accounts on one host | Scope prefix, then per-project pin | Ask every time: noisy. First match wins: silent wrong account |
| Bitbucket Server shared token | Keep as derived default, add per-host override | Break existing setups |
| PR status storage | New per-PR table; old columns kept as mirror during migration | JSON in `pipelines`: no per-connection queries. Cache file only: not authoritative |
| Naming | "host connection" in code | Reuse `connections`: clashes with model connections |
| Per provider or per connection (1737 asked per provider) | Per connection, with provider defaults | Per provider only: fails for two servers of one type |
| Plugins earlier | No | Freezes a public interface before three built-ins prove the contract (1737's own reasoning) |
| One connection for a task source and a PR host | Separate for now; later a plugin connection may reuse a host connection's address, with its own token | Share now: the task source gets a token that can write code and PRs, and depends on a registry not built yet |
