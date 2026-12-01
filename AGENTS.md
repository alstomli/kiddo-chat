## Working agreements

- When creating a GitHub repository, always ask me whether it should be private or public.
- Save all pictures generated during chats for this project in the `images-in-chat` folder at the project root. Create the folder if it does not exist.
- code change should be in separate branch from main branch, and make a PR to main branch after changes are done

## Agent skills

Kiddo Chat is one repository with four folders: `inference/` (vLLM launcher, Go chat gateway, deploy scripts, CI), `chat/` (Next.js frontend), `prometheus/` (scrape config) and `grafana/` (dashboards).

### Issue tracker

GitHub Issues in `alstomli/kiddo-chat`; each ticket carries one `area:*` label. See `docs/agents/issue-tracker.md`.

### Triage labels

Default labels (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`) plus one `area:*` label per ticket. See `docs/agents/triage-labels.md`.

### Pod migration

Moving a profile to another Pod, or finding where a Pod ID is configured: follow `inference/docs/POD-MIGRATION.md`. Three of its settings live in hosted services, outside the repository.

### Hosting

Before changing or deploying anything hosted, or when assuming what a merge to `main` deploys: read `docs/hosting.md`. It maps each hosted service to how it gets its code and the names of its settings.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the root are the shared language for all four folders. See `docs/agents/domain.md`.
