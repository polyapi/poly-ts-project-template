# AGENTS.md

**Generic PolyAPI TypeScript workspace** with workflow code under
`workflows/` and sync tooling under `cli/`.

Docs: <https://docs.polyapi.io/platform_overview.html>

## Scope

- Applies to all work started from this repo.
- Covers repo-wide source-of-truth order, runtime model, environment, and task
  routing.
- Optional local implementation guidance can live under `./.agents/skills/`.

## Source Of Truth

1. This `AGENTS.md` for repo-wide rules
2. Checked-in executable code and JSON artefacts under `workflows/src/`, plus
   checked-in tooling under `cli/`
3. `docs/CONVENTIONS.md`
4. Relevant installed skills under `./.agents/skills/`
5. `README.md`
6. Same-folder `OVERVIEW.md` files and maintained project docs

If docs or skills conflict with checked-in code or artefacts, follow the
checked-in implementation and call out the drift clearly.

## Runtime Model

- PolyAPI runtime flow is: schemas -> webhooks -> functions, with a webhook
  bound to its server function through `serverFunction` or routed by triggers
  (never both for the same webhook).
- Keep TypeScript, JSON artefacts, and tests aligned in the same change.
- `workflows/src/` holds workflows and shared utilities.
- `cli/` holds Flow CLI validation, generation, and sync tooling.
- `designs/` holds upstream specs and schema source material.
- This repo uses the checked-in `artefacts/` folder spelling.
- `POLYAPI_NAMESPACE` is mandatory. All deployed artefacts must keep a
  `context` starting with that namespace, for example `example.workflow`.

## Environment And Tooling

- Package manager: `pnpm` workspaces.
- Formatter and linter: Biome.
- SDK dependency lives in `workflows/package.json`. Do not upgrade casually.
- The default workflow SDK uses the `na1` package tag, with its resolved release
  recorded in `pnpm-lock.yaml`. Kickstart installs the tag for the user's chosen
  instance instead; SDK selection does not select credentials or the target pin.
- Never commit secrets or log them.
- Required settings in the selected Flow environment file:

```env
POLYAPI_NAMESPACE=example
TARGET_ENV_ID=replace-with-environment-id
```

- Flow uses the connection saved by the workflow SDK's `poly setup` by default.
  `BASE_URL` and `API_KEY` (or SDK aliases) are optional per-field overrides.
- Kickstart saves the authenticated `/whoami` environment ID automatically.
  `pnpm flow target-env` prints it for manual setup without editing files.
- Preserve the selected file's target pin and live identity check for all remote
  Flow commands, including deployment dry runs, deletion previews, and logs.
  Shell exports, production exemptions, and confirmation bypasses must not
  bypass target verification. Offline training previews need no live identity.

- Common command path:

```bash
pnpm install
pnpm workflows exec poly setup
pnpm workflows exec poly generate
pnpm check
pnpm workflows test
ENVPATH=workflows/dev.env pnpm workflows test:integration
ENVPATH=workflows/dev.env RUN_MUTATING_INTEGRATION=true pnpm workflows test:integration:mutating
ENVPATH=workflows/dev.env pnpm workflows push --dry-run
ENVPATH=workflows/dev.env pnpm workflows push
```

## Skill Entry Points

This template does not include skills by default. Install them from
<https://github.com/polyapi/poly-skills> with `pnpm flow skills add`, choosing
Coding in TypeScript, and refresh them with `pnpm flow skills update`. Flow
records the selection in `.agents/flow-skills.json`.

Once the skills are installed, load a skill before the work it covers:

- `.agents/skills/coding-conventions/SKILL.md`: naming functions, contexts,
  files, or workflow folders, and using `poly.*`, `vari.*`, and `schemas.*`.
- `.agents/skills/coding-standards/SKILL.md`: typed, contract-driven code,
  logging, and error handling.
- `.agents/skills/artefacts-usage/SKILL.md`: creating or changing workflow
  layout, JSON artefacts, or webhook-to-function and trigger wiring.
- `.agents/skills/polyapi-sdk/SKILL.md`: SDK calls, generated types, function
  deployment, Flow resource cleanup, or server-function logs.
- `.agents/skills/polyapi-performance/SKILL.md`: choosing the function layout
  for new or changed server functions, jobs, webhooks, triggers, or
  subscriptions, and again after each change, before reporting the work
  complete. It checks the workflow that changed, end to end, and gives its
  findings in the reply. It writes
  `docs/reports/<timestamp>-performance-review.md` only when the user asks
  for it.
- `.agents/skills/polyapi-runtime-testing/SKILL.md`: tests that invoke deployed
  functions, verify server-function logs, or may mutate external systems.
- `.agents/skills/api-function-training/SKILL.md`: training API Functions from
  OpenAPI or Swagger, or diagnosing missing trained SDK paths.
- `.agents/skills/polyapi-constructs/SKILL.md`: choosing between schemas,
  webhooks, triggers, functions, jobs, vari, tabi, and Canopy.
- `.agents/skills/polyapi-implementation-principles/SKILL.md`: planning or
  reviewing changes to workflow architecture, SDK wiring, security boundaries,
  or deployment readiness.
- `.agents/skills/tabi/SKILL.md`: designing, querying, or maintaining Tabi
  tables and their retention.
- `.agents/skills/canopy-ui/SKILL.md`: writing or reviewing Canopy Application
  JSON, or debugging its validation errors.
- `.agents/skills/ai-functions/SKILL.md`: designing or changing AI Functions
  and their Flow artefacts.
- `.agents/skills/mcp-servers/SKILL.md`: exposing functions as MCP tools, or
  changing Flow MCP server artefacts.
- `.agents/skills/design-analysis/SKILL.md`: the user provides an architecture
  image, screenshot, or design diagram.
- `.agents/skills/generate-overview/SKILL.md`: a behaviour change needs a new or
  refreshed same-folder `OVERVIEW.md`.
- `.agents/skills/markdownlint-compliance/SKILL.md`: writing or editing
  Markdown.
- `.agents/skills/clean-code/SKILL.md`: general readability, naming, function
  structure, and refactoring.

`pnpm flow skills add` and `pnpm flow skills update` end by listing installed
skills that this file does not mention, each as a line to paste here.

## Change Workflow

1. Inspect a comparable maintained workflow or utility before inventing new
   patterns.
2. Edit code, artefacts, and tests together.
3. Run the relevant checked-in verification path.
   - Use local unit tests for branch logic.
   - Use deployed integration tests for platform runtime behavior.
   - Gate integration tests that mutate external systems behind an explicit
     environment flag.
4. Update same-folder `OVERVIEW.md` when runtime behaviour changes.
5. Keep changes deterministic, reviewable, and easy to verify.

## Repo Guardrails

- Flow's version lives in `cli/package.json`, independently of the workflow SDK.
  Starting with the versioned 1.1.0 baseline, bump the patch for fixes, the minor
  version for backward-compatible features, and the major version for breaking
  changes when preparing the next release. Group related unreleased changes in
  one release; do not bump again for every edit to that release. Keep version
  commands and upgrade reports reading that single source of truth. Creating
  release commits, tags, or pushes still requires the user's instruction.
- Do not loosen schemas or webhook contracts just to make a change pass.
- Version breaking contract changes instead of silently mutating existing
  behaviour.
- Do not add a new workflow without the aligned artefact set and tests.
- Do not create ad hoc documentation files unless they are useful to maintain.
  Same-folder `OVERVIEW.md` files are the default workflow documentation. A
  performance review file from `polyapi-performance` is written only when the
  user asks for it.
- Call out documentation drift when skills or prose no longer match the
  checked-in implementation.

## Security Constraints

- Never read, copy, commit, or summarize `.env`, `.env.*`, `*.env`, or files
  containing secrets or credentials.
- Never access files with extensions such as `.key`, `.pem`, `.p12`, `.pfx`,
  or `.crt`.
- Do not log secrets, tokens, API keys, connection strings, or raw credentials.
- Use placeholder values only in example environment files.
- Require human approval before changing dependency versions, CI/CD, or
  production deployment safeguards.
