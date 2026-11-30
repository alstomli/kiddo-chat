---
status: accepted
---

# Keep Kiddo Chat in one repository

Kiddo Chat's four parts lived in four repositories, with one acting as the hub for issues, the glossary and ADRs. A feature that spanned the Chat app and Inference needed paired branches and pull requests. Prometheus and Grafana had been split out on 1 November 2026 with no recorded reason. We keep everything in one repository with the folders `inference/`, `chat/`, `prometheus/` and `grafana/`. CI runs per folder, limited by path filters. Release and deploy stay manual.

## Considered Options

- **Separate repositories.** They give each part an independent history and CI isolation, and they matched how Vercel was connected to the chat repository. Rejected: every cross-part feature needed paired branches and pull requests, and the glossary, the ADR series and the issue tracker lived in one repository while describing all four.
- **One repository.** One branch and one pull request per feature, one glossary, one ADR series and one tracker, and versioned root documents. Chosen.

## Consequences

- The Chat app, Prometheus and Grafana were imported as snapshots, so their earlier history lives in the archived repositories `qwen-chat`, `llm-prometheus` and `llm-grafana`.
- Hosted services and published image names were not renamed.
