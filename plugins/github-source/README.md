# github-source (worca-cc plugin)

Pull tasks from GitHub Issues into worca-cc's New Pipeline, and write results
back as an issue comment (optionally closing the issue).

## Install

    worca plugin install github-source

## Connections

Each connection (profile) reads one server: github.com, a `<name>.ghe.com` tenant, or a GitHub Enterprise Server. Add one
per server in Marketplace › Installed › GitHub Issues › Profiles. A connection has its own server, token and
**Close issue on completion**, and keeps its own cache and login. It needs a Worca with plugin API 6.

Worca creates a **github.com** connection (id `github-com`) from the values you saved before, once, when this version is
installed or updated, or at the next start. Runs, schedules and chat cards saved earlier use it. If you delete it, it is not
brought back, and something saved for it says so instead of using another connection: add a connection with the id `github-com`
or start it again with another one.

## Server

Type the server only: `github.com`, `example.ghe.com` or `github.example.com`. `https://` and a trailing `/` are accepted and
dropped; `www.github.com` and `api.github.com` mean `github.com`; a port is kept. Refused, with the reason under the field:
`http://`, a user name, a path such as `/api/v3`, a query and a fragment. The API address follows from it:

| Server | API |
|---|---|
| `github.com` | `https://api.github.com` |
| `<name>.ghe.com` | `https://api.<name>.ghe.com` |
| anything else (GitHub Enterprise Server) | `https://<server>/api/v3` |

An issue link pasted into the search box must be on the connection's server; a link on another server is refused with the
name of that server. Change the token when you change the server: the old token would go to the new address.

If a server cannot be found or does not answer, the message names it and suggests the VPN or a proxy (`HTTPS_PROXY`). For a
certificate your computer does not trust, point `NODE_EXTRA_CA_CERTS` at your company's CA file.

## Auth

The `token` config field is **optional** (stored in
`~/.worca-cc/plugins/github-source/data/secrets.json`, mode 0600, never in the
DB). Any of:

1. A fine-grained PAT with **Issues: Read and write** + **Metadata: Read-only**
   on the repos you want to pull from (github.com/settings/personal-access-tokens).
2. Environment indirection for a hand-edited `secrets.json` — set the value to `{"$env":"GH_TOKEN"}` and
   export `GH_TOKEN` in the worca server's environment; the token never touches disk.
3. Leave it blank. The connector then runs `gh auth token --hostname <this connection's server>` and uses the account the
   GitHub CLI is logged in as for that server. It works under the connector's scrubbed env because
   `PATH` finds the binary and `HOME` finds `~/.config/gh` (and the OS keyring).

A token is sent only to its own connection's API. A redirect inside that API (a renamed or transferred repository) is
followed; a redirect to any other address is refused and the token stays where it is.

Blank is the least setup and the **most** privilege: a `gh auth login` token
typically carries `repo`, `workflow`, `read:org` and `gist` across every repo
your account can reach, where option 1 grants Issues on named repos only. Prefer
a PAT wherever the extra scope matters. Log in with `gh auth login --hostname <server>` for each server you use.

If the CLI is missing or has no login for the server, ops fail with an `auth` error naming the server; nothing silently
falls through to an anonymous request or to another server's login.

Verify with "Test connection" in the settings UI, or:

    worca plugin exec github-source github validateConfig --profile github-com

## Config

| key | type | default | meaning |
|---|---|---|---|
| server | text | github.com | the server this connection reads (see Server) |
| token | secret text | — | GitHub token; blank falls back to `gh auth token --hostname <server>` (see Auth) |
| closeOnComplete | select yes/no | no | the old setting: once **Ticket updates** is saved (Labs flag `ticketUpdates`), Worca no longer uses it. Until then: close the issue (`state_reason: completed`) when a run finishes successfully |

## Ticket updates

With the Labs flag **Ticket updates** on, Worca decides what a finished run does to its issue (Marketplace › Installed ›
GitHub Issues › Settings › **Ticket updates**). A repository is a project (`owner/repo`): **Projects you work on** picks
repositories, and New run's **Repository** list shows only those. The plugin answers `capabilities()` with
`ticketUpdates: true` and:

- **listProjects** — the Repository input's list (the 100 repositories updated last), each with its name for the chips.
  `listRepos`, its old name, still answers.
- **listStatuses** — the same three for every repository: Open (to do), Closed (done) and Closed as not planned
  (cancelled). An issue closed as a duplicate counts as cancelled. Projects (v2) status fields are not used.
- **legacyMove** — what **Close issue on completion** means (Yes: Any Done status), so the section starts from it.
- **reportResult with a move** — the issue changes first, then one comment: the run summary, its links, and a last line
  saying what happened. **Any Done status** closes an open issue as completed; a closed issue stays as it is (one closed as
  not planned is never turned into completed). A rule may also pick Closed as not planned, or Open to reopen. Last lines:
  - `Moved to Closed.` / `Moved to Closed as not planned.` / `Moved to Open.` / `Already in Closed as not planned.`
  - `Not moved: GitHub refused the move to Closed: <GitHub's message>.` — a 4xx other than 401, 429 and a rate limit;
    `GitHub gave no reason` when GitHub sends no message.

  In every case above the comment is still posted. A refused token, a rate limit, a server error (5xx), a network error or a
  timeout fails the write-back, so it can be tried again.

Until Ticket updates is saved, write-back works as before: a comment, and with `closeOnComplete: yes` the issue is closed.

## Filter micro-syntax

`assignee:@me state:open label:bug label:api` — `@me` resolves to the token's
login (cached after Test connection); unknown tokens are ignored; free text in
the task browser searches titles client-side.

Pasting an issue reference into the search box skips the Filter and fetches
that one issue, whatever its state or assignee: a full URL
(`https://github.com/owner/repo/issues/123`, on the connection's server), `owner/repo#123`, or `#123` /
`123` against the selected repo. A pull request or a missing issue shows no
results.

## Publishing

This directory (`plugins/github-source` in the worca-cc repo) is the source of
truth AND the distribution point: the worca-cc repo is itself a plugin
marketplace (see the root `worca-cc-marketplace.json`), registered by default
in every worca-cc install. Users get this plugin from Marketplace → Browse, or:

    worca plugin install github-source
