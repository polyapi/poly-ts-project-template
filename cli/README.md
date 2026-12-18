# Flow CLI

Flow is the workspace-local CLI used to validate and sync TypeScript PolyAPI
functions and JSON artefacts.

For the step-by-step upgrade paths, see [Upgrading Flow](../docs/UPGRADING_FLOW.md).
Check the installed version with `pnpm flow run version` (or `flow --version`).
The version comes from `cli/package.json` and is separate from the PolyAPI SDK.

For native libraries and custom runtimes, follow the
[custom container how-to](custom-containers.md): build and publish an image,
configure its mapping, then preview and deploy with Flow.

## Commands

Run commands from the repository root. For dependency setup and the full local
check/test command list, see [setup and development](../docs/SETUP.md).

```bash
pnpm --filter flow-cli run build
pnpm --filter flow-cli run generate
flow push
flow push --dry-run
flow push --paths exampleWorkflow
flow push --types canopy,functions,ai-functions,mcp-servers,webhooks,triggers,subscriptions
flow push --types tables,table-data --dry-run
flow push --delete-orphans
flow push --skip-validation "I know what am doing"
flow push-dynamic --dry-run
flow push-dynamic --dry-run src/utilities/common/client/log.ts
flow push-dynamic --hubs
flow train-openapi designs/ --context 'example.apis.{file}'
flow delete-content --type api --context example.apis --dry-run
flow logs <function-id> --keyword error
flow skills add typescript
flow skills update --dry-run
flow jobs run <job-name> --dry-run
```

When called through the workflows package, select the Flow file once for the
terminal session:

```bash
export ENVPATH=workflows/dev.env
pnpm workflows push --dry-run
pnpm workflows push
pnpm workflows push:dynamic:dry-run
pnpm workflows push:dynamic -- src/<workflow>/client/<file>.ts
```

Use `--verbose` with `push` or `push-dynamic`, including in dry runs, to
see why Flow plans or skips an action, which compared fields differ, and the
HTTP status and recognized validation rules for failed requests. With
`push-dynamic --json`, diagnostic lines go to stderr.

```bash
pnpm workflows push --dry-run --verbose --types canopy --paths src/myWorkflow
```

`push-dynamic` is `push` with a dependency-aware function step: the same
pipeline, options, scope prompt and safeguards, but functions are handled by
building the local `poly.*` call graph, seeding it with the functions named
on the command line (forced: deployed even when unchanged; the run then skips
the other artefact types unless `--paths`, `--types` or `--seed-from` is given,
and never touches orphans) or, when none
are named, with the files whose code or configured server image differs from the target environment,
expanding each seed through its client-function callers up to the first
server function on every path, and deploying the whole tree in dependency
order. `--dry-run` prints the seeds, the caller tree and the ordered plan
without touching the platform; `--json` exports the plan; `--hubs`, `--why` and
`--json` are report-only and imply `--dry-run`. See
`flow push-dynamic --help` and [push-dynamic.md](push-dynamic.md).

From the workspace root, the operational commands also have package shortcuts
that build Flow before running it:

```bash
pnpm flow train-openapi [spec-file-or-folder] --context 'example.apis.{file}'
pnpm flow delete-content --type api --context example.apis --dry-run
pnpm flow logs <function-id> --logs-page-size 100 --keyword error
pnpm flow jobs run <job-name>
```

The existing `pnpm workflows train:openapi` and `pnpm workflows delete:content`
shortcuts remain supported; `pnpm workflows logs` is also available. Use
`--help` on any of these commands for options. The old common shell scripts
are no longer needed.

### One-time upgrade for older projects

If your project has an older Flow CLI without `self-update`, run this one-line
command from your **existing project root**. It downloads a temporary template
checkout and runs the upgrade using your existing GitHub SSH access:

```bash
(flow_tmp=$(mktemp -d) && trap 'rm -rf -- "$flow_tmp"' EXIT && git clone --depth 1 git@github.com:polyapi/poly-ts-project-template.git "$flow_tmp" && bash "$flow_tmp/cli/upgrade.sh" --source "$flow_tmp" --project "$PWD")
```

Requires Git, Node.js, pnpm, and access to the template repository. The temporary
checkout is removed when the command finishes; GitHub CLI and HTTP tokens are
not required.

The upgrade backs up your existing CLI source and replaces `cli/` with the
selected template version. It also saves an AI compatibility prompt so your
coding agent can review extensions and reapply intended customizations.

Your root `package.json` and `workflows/package.json` keep their existing
settings, dependency versions, and custom script values. The upgrade adds only
missing Flow launcher scripts. If a script already exists with a different
value, it is preserved and reported for your coding agent to review. The
project's workspace configuration and lockfile are not replaced with template
copies.

For a preview, add `--check` to the `bash` invocation above. You can also run the
script from an existing template checkout:

```bash
bash /absolute/path/to/poly-ts-project-template/cli/upgrade.sh --project "$PWD" --check
bash /absolute/path/to/poly-ts-project-template/cli/upgrade.sh --project "$PWD"
```

If the incoming **CLI** dependency requirements differ, review the displayed
changes and rerun with `--approve-dependency-changes` to authorize replacing
`cli/package.json`. `--yes` authorizes source replacement without a prompt; it
does not approve dependency changes. Root and workflow dependency declarations
remain unchanged.

This initial upgrade replaces source only. It does not install dependencies,
build Flow, regenerate the SDK, or call PolyAPI. After reviewing the report and
reapplying customizations, install dependencies if needed using
`pnpm install --ignore-scripts`, then run:

```bash
pnpm --filter flow-cli run build
pnpm --filter flow-cli run test:self-update
```

Older projects may also need `TARGET_ENV_ID` in their selected Flow environment
file before remote commands, including deployment dry runs, can run. Retrieve
the ID using `ENVPATH=workflows/dev.env pnpm flow target-env`, confirm that it is
the intended environment, then add the returned setting to that file. The
upgrade does not change environment files or choose this pin automatically.

Review any resulting lockfile changes within your project. Future upgrades can
use the [self-update command](#self-update). If a custom root `flow` script was
preserved, use `pnpm --filter flow-cli run self-update` directly until your agent
has reconciled that launcher.

The recovery command printed by the upgrade can restore the previous CLI and
the original contents of package files it changed. If one of those files has
been edited since the upgrade, recovery stops rather than overwrite newer edits.
Keep the backup until the compatibility review and local checks are complete.

### Self-update

Update the CLI from `polyapi/poly-ts-project-template` using your existing
GitHub SSH access:

```bash
pnpm flow run self-update --check
pnpm flow run self-update
```

`--check` downloads and compares the template without changing your project.
The update command shows the replacement plan and asks for confirmation. Use
`--yes` to authorize it without an interactive prompt. Keep `run` in these
commands because `self-update` is also a pnpm command.

The updater records the exact template commit, saves your current CLI source
under `.flow/updates/<update-id>/`, replaces the source, and runs local build
and test checks. Added and uncommitted custom source is included in the backup.
Backups include checked-in schemas and type declarations; dependencies,
compiled output, and credentials are excluded. Unsupported files
or links stop the update before replacement.

Installed dependencies are preserved. If the old and incoming CLI dependency
declarations differ, the updater stops before replacement and reports the
required changes. Review them with your coding agent and approve dependency
changes before retrying. Flow does not run package installation, replace the
project's root package configuration or lockfile, or invoke Poly setup,
generation, or deployment during an update.

After a successful update, copy the printed compatibility prompt into your
coding agent. The prompt includes the backup and change-report paths so the
agent can inspect extensions inside and outside `cli/`, adapt intended
customizations, preserve upstream fixes and environment safeguards, and run
local checks. The updater does not automatically merge custom code. Without
an original template baseline, differences cannot all be classified as user
customizations; the agent should flag ambiguous changes for clarification.
Changes remain uncommitted for review.

#### Recovery

A failed build or local verification restores the previous source. To undo a
completed update, restore the latest backup or select its ID:

```bash
pnpm flow run self-update --rollback
pnpm flow run self-update --rollback UPDATE_ID
```

Rollback asks for confirmation; `--yes` also applies to rollback. Each backup
contains an independent `restore.cjs` script. Use the exact recovery command
printed by the updater if Flow itself can no longer run:

```bash
node .flow/updates/UPDATE_ID/restore.cjs
```

Replace `UPDATE_ID` with the printed backup ID. Keep the backup until you have
completed the compatibility review. Backups are local recovery files and
should remain ignored by Git.

Rollback restores source and preserves installed dependencies. Rebuild with
`pnpm --filter flow-cli run build` afterward. Source edited after an update is
saved in the recovery folder before rollback.

#### Existing projects and template revisions

The updater runs directly with Node.js, even when Flow has not been built.
Use the [one-time upgrade](#one-time-upgrade-for-older-projects) to bring an
older project onto this version and preserve its package customizations. For
projects already using the current package layout, the updater can also run
from a separate template checkout:

```bash
node /absolute/path/to/poly-ts-project-template/cli/bin/self-update.cjs --project /absolute/path/to/project
```

The default source is `git@github.com:polyapi/poly-ts-project-template.git`,
and the default revision is `main`. Select a branch, tag, or commit with
`--ref`. To test an unpublished template revision, use a local Git checkout:

```bash
pnpm flow run self-update --check --source /absolute/path/to/template --ref main
```

`--source` reads committed Git content; uncommitted template edits are not
included. The downloaded template is temporary, and `gh` is not required.

### Agent skills

Install and refresh the [poly-skills](https://github.com/polyapi/poly-skills)
guidance that coding agents load from `.agents/skills/`:

```bash
pnpm flow skills add
pnpm flow skills add typescript
pnpm flow skills update
pnpm flow skills update --dry-run
```

Without a setup name, `add` asks what the skills are needed for. Each setup
installs every skill in its poly-skills packs:

| Setup | Prompt answer | Packs |
| --- | --- | --- |
| `typescript` | Coding in TypeScript (default here) | `general`, `polyapi-common`, `polyapi-typescript` |
| `python` | Coding in Python | `general`, `polyapi-common`, `polyapi-python` |

Each skill folder is copied to `.agents/skills/<skill>/` under its own name.
The TypeScript and Python packs use the same skill names, so Flow refuses to
combine those two setups in one project. Flow records the selected setups, the
poly-skills commit, and a content digest for each installed skill in
`.agents/flow-skills.json`. Commit that file with `.agents/skills/` so
collaborators share the same skills.

`update` refreshes the recorded setups from poly-skills `main` and installs
skills that have since been added to their packs. It compares each folder with
the digest recorded when Flow installed it:

- Unmodified folders are refreshed.
- Folders with local edits are kept while poly-skills has no newer version.
- A folder with local edits that poly-skills has since changed, or a same-named
  folder that Flow did not install, is marked `!`. Flow asks before replacing
  it; answering no keeps it and updates the rest. Without an interactive
  terminal, such folders are kept unless `--yes` is supplied.
- Skills that are no longer part of a setup are reported and left in place.
- Skill folders with other names, such as your own skills, are not changed.

To reinstall a skill, delete its folder and run `update`. CRLF line endings and
file browser metadata such as `.DS_Store` do not count as local edits.
`--dry-run` prints the plan without changing files.

Every `add` and `update`, including a dry run, ends by listing the skills of
the recorded setups that the root `AGENTS.md` does not mention, each as a line
to paste into that file. A skill counts as mentioned when the file names its
folder, `.agents/skills/<skill>`, so naming a folder anywhere in the file also
silences the entry for a skill you chose not to use. Flow only reads
`AGENTS.md` and never changes it. Without a root `AGENTS.md`, Flow says the
check was skipped.

Projects whose skills were copied by an older kickstart or by hand can run
`pnpm flow skills add typescript`. Folders identical to poly-skills are adopted
without a prompt; differing folders are marked `!`.

Skills are downloaded over HTTPS as the public poly-skills archive, so Flow
needs neither Git nor GitHub sign-in. `--ref` selects a branch, tag, or commit.
`--source` selects another public GitHub repository
(`https://github.com/owner/repository`), a private one through Git over SSH
(`git@github.com:owner/repository.git`), a local Git checkout (committed files
only), or a `.tar.gz` archive downloaded from GitHub. Kickstart passes the
archive it has already checked. Both options apply to that run only; the lock
records a source only when it is another GitHub repository. Links, protected
files such as `.env` files or keys, and unsupported entries stop the command
before files change. Skills commands use no environment file, PolyAPI
connection, or target verification. The template's Biome configuration skips
`.agents/skills/` because that content is maintained in poly-skills.

### Workflow operations

The Flow CLI validates and synchronizes the artefact types documented in
[CONVENTIONS.md](../docs/CONVENTIONS.md#artefacts). It supports scoped `--paths` and
`--types` pushes, dry runs, production safeguards, and explicit orphan
deletion. See the command reference below for payload details.

Flow also provides OpenAPI training, scoped content deletion, and function logs:

```bash
pnpm flow train-openapi designs/ --context 'demo.apis.{file}'
pnpm flow delete-content --types api-functions,schemas --context demo.apis
pnpm flow logs <function-id> --keyword error
```

These commands use the same Flow environment configuration (`ENVPATH` when
specified). Training and deletion retain branch/environment and production
confirmations. Deletion previews matching resources and requires typing
`DELETE`; use `--dry-run` to preview without deleting. The existing
`pnpm workflows train:openapi` and `pnpm workflows delete:content` shortcuts
remain available and now invoke Flow.

### OpenAPI training

Keep upstream specifications under `designs/` or a workflow-local
`artefacts/specs/` folder. For an interactive spec/context prompt, run:

```bash
pnpm flow train-openapi
```

```bash
pnpm flow train-openapi designs/crm.json --context example.crm --operation-id validatePhone --operation-id getProfile
pnpm flow train-openapi designs/crm.json --context example.crm --generate-only
pnpm flow train-model designs/crm.poly.json
```

Before saving or training a translated model, Flow restores required header API
keys omitted by translation, using operation security overrides and one security
alternative. Existing Authorization prefixes and native authentication are kept;
missing keys receive separate required string arguments. Ambiguous operation
mappings or invalid security references stop training. The API-key endpoint
validator accepts both native `key` and `value` entries, including after schema
refresh. Already trained functions must be retrained to receive these headers.

Training accepts OpenAPI 3 and Swagger 2 JSON/YAML, a file or recursively searched
folder, and `{file}` in the target context. Omit source/context to be prompted.
Repeat `--operation-id ID` to select original specification operation IDs before
translation and AI enrichment. Each ID must match exactly once in each input
specification; only selected operations and their referenced schemas are retained.
Selection requires bundled local references; bundle external `$ref` files first.
Omitting the option trains all operations. `hostUrl` remains a function argument.

Descriptions become readable plain text, including argument and schema metadata,
after AI enrichment. Source specifications, request payloads, examples and defaults
stay unchanged. Invalid schema identifiers such as `200` become `Schema200` in a
temporary copy with references updated. `--disable-ai` keeps translated names and
metadata; repeat `--rename FROM TO` to explicitly rename generated identifiers.

`--generate-only` writes `*.poly.json` models without training resources. Existing
models require `--overwrite-model`; saved models can be retried with `train-model`,
including legacy `*.poly-model.json` files. `--dry-run` previews inputs without
provider calls or writes; for `train-model` it validates and previews resources.
Flow validates all models and cross-file identities before writing resources,
orders schemas by dependency, preserves valid recursive references, and verifies resource existence
after training. Writes run in bounded batches; an error prevents later batches.
Saved models remain available for retry after partial failure. SDK generation runs
after successful training unless `--skip-generate` is supplied.

The `train:openapi` command and workflows shortcut remain aliases. New models use
`*.poly.json`; both model suffixes are excluded from specification discovery.

### Function logs

`flow logs <function-id>` uses the selected Flow environment to fetch server
function logs. It supports `--logs-page` (default 1), `--logs-page-size`
(default 100), `--keyword`, and `--limit` (defaults to the page size). Output
includes log entries and pagination metadata. `--raw` prints the original
response. Omitting the ID prompts for it. Reading logs does not trigger write
or production confirmations.

### Running a job now

```bash
pnpm flow jobs run motdSchedulerJob --dry-run
pnpm flow jobs run motdSchedulerJob
```

`flow jobs run <job-name>` runs a deployed job once, immediately, through
`POST /jobs/{id}/trigger` (PolyAPI R35 or later). The job's schedule and
`enabled` flag are unchanged, so a disabled job can be run on demand. The job is
found by its exact name in the target environment (a job ID is also accepted);
duplicate names stop the command. Flow prints the queued `runId`. `--dry-run`
resolves the job without running it. Because a run executes the job's
functions, the command uses the same target pin, branch/environment and
production checks as `push`, and OTP when enabled.

### Content deletion

```bash
pnpm flow delete-content --types api-functions,schemas --context example.crm
pnpm flow delete-content --types api-functions,schemas --context example.crm --include-children --apply
```

Deletion previews only by default and selects the exact context. Add
`--include-children` to include dot-separated descendant contexts, and `--apply`
to request deletion with the separate exact `DELETE` confirmation. `--dry-run`
also previews only. Types may be combined: `api-functions`, `client-functions`,
`server-functions`, `ai-functions`, `schemas`, `variables`, `webhooks`, `triggers`,
`tables`, `jobs`, and `subscriptions`. Singular names and `--type` remain aliases.
The `delete:content` alias uses these same safer defaults.

Every delete must be followed by a 404 readback; uncertainty stops the command.
Jobs and triggers qualify only when every referenced server function is known
and inside the selected scope. Dependents are deleted before functions/schemas.
Scope is namespace-owned and context-based, without an inferred cross-context
cascade. Previews show metadata only, never resource values.

Training and deletion use Flow's branch/environment and production safeguards.
Resource writes, readbacks and deletion use its shared authenticated API client
and OTP handling. Model translation/enrichment and TypeScript SDK generation use
the workflow's installed Poly CLI with Flow's resolved connection.

`--skip-validation` bypasses interactive scope, branch-environment, and
production confirmation prompts only when its value exactly matches
`I know what am doing`. It does not bypass target identity, the production
execution key,
schema validation, artefact validation, or unresolved environment-value checks.

After a push selecting variables, functions or AI functions, Flow regenerates the workflow SDK with
`pnpm workflows exec poly generate` unless `--skip-generate` is set. It removes
the inherited `npm_config_recursive` setting, including case variants, from
that child process's environment. This prevents npm's unknown-config warning
when the Poly CLI checks its version. Other environment settings are preserved.
Direct SDK-generation commands outside Flow do not use this filtering.

If Poly reports a client-version mismatch, follow
[SDK instance alignment](../docs/SETUP.md#align-the-sdk-with-your-polyapi-instance).
Use pnpm to update the workflow SDK; decline the SDK's npm-based update prompt.
Flow's self-updater does not change that dependency.

## Custom server images and post-deploy scripts

Start with the [custom container how-to](custom-containers.md) for the complete
build, configuration, deployment and verification sequence. This section is
the configuration reference.

Flow 1.3.0 supports the same per-function image and script settings as Python
Flow. Build, smoke-test, and publish your compatible PolyAPI runtime image
before deploying a function that uses it. Flow selects an existing image; it
does not build or push container images.

Configure exact, case-sensitive `<context>.<name>` identities in the selected
Flow environment file or shell:

```env
POLY_DEPLOY_SERVER_FUNCTION_IMAGES=example.database.adapter:polyapi-db2-v1
POLY_DEPLOY_SERVER_FUNCTION_SCRIPT=example.database.adapter:bash workflows/src/utilities/dbAdapter/deployment/postDeploy.sh
```

The image value is the platform's slash-free image name, passed to the
installed workflow SDK's `poly function add --image`. It is distinct from the
full registry reference used by Docker. Confirm the image name and compatible
runtime with your PolyAPI instance. No workflow SDK upgrade is performed.

Both settings accept comma-separated mappings and split each mapping on its
first colon. Colons inside values are preserved. Commands containing commas
must be moved into a script file. Empty values, malformed identities, duplicate
identities, and registry URLs used as image names are rejected before sync.
Mappings affect server functions only and do not add functions to the selected
scope. With no matching mapping, existing deployment behavior is preserved.

Both `push` and `push-dynamic` use the selected image. Normal push includes it
in its local/remote comparison; dynamic remote detection also seeds an image
change when the function source is unchanged. The generated SDK specs cache
does not establish the deployed image, so `push-dynamic --seed-from specs`
conservatively redeploys functions with configured images. Use remote detection
to skip matching images. Removing a mapping stops managing that image field;
it does not independently reset the deployed image.

After a successful server-function add/update, Flow runs the configured
command once through Bash with:

- The repository workspace root as its working directory. Script paths in
  this setting are relative to that root, including `workflows/` when needed.
- `FUNCTION_ID` from the successful SDK response and
  `SERVICE_NAME=function-<FUNCTION_ID>`.
- Every `<id>` in the command replaced by that function ID.
- The loaded Flow environment and pinned SDK connection, with `ENVPATH`
  resolved to an absolute path. Scripts can use the inherited settings without
  loading a different environment file.
- Inherited terminal input/output, allowing progress output and interactive
  prompts. Bash must be installed (Git Bash on Windows). Login profiles are
  not loaded.

For example, shell-style environment overrides and an ID argument are valid:

```env
POLY_DEPLOY_SERVER_FUNCTION_SCRIPT=example.database.adapter:SCALE_MIN=1 bash scripts/postDeploy.sh <id>
```

The script must wait for platform/Knative readiness if required: successful
function submission alone does not prove that the runtime is ready. Keep
scripts safe to rerun. A failed hook marks the function operation as failed;
dynamic push stops subsequent functions. The function may already be deployed,
and Flow does not roll back either the function or script side effects.

Dry runs and JSON plans show the selected image and whether a hook is configured
but never execute it. Skipped unchanged functions do not run hooks. A hook-only
change does not itself trigger deployment: use scoped `push --force` or name
the function as a forced `push-dynamic` seed to rerun it, including after a
failed hook. Function IDs must be present and unambiguous or the hook fails
without executing.

`--show-config` lists image mappings and script function identities, omitting
command bodies. Plans also omit command bodies. Do not embed credentials in
commands or print credentials from scripts; hook output is streamed to the
terminal. Existing namespace, environment-pin, production and deployment
confirmation checks remain in force.

## Environment

Required project settings in `workflows/dev.env` (or the file selected by
`ENVPATH`):

```env
POLYAPI_NAMESPACE=example
TARGET_ENV_ID=replace-with-environment-id
```

`TARGET_ENV_ID` is the intended environment's ID, not a namespace or tenant ID.
It verifies the connection described below; changing it does not switch
credentials. See [pin the target environment](../docs/SETUP.md#pin-the-target-environment)
for the setup walkthrough.

Flow reuses the connection saved by `pnpm workflows exec poly setup` for the
workflow's installed SDK. You do not need to duplicate its base URL or API key
in `dev.env`. To override that connection for a specific environment, set:

```env
BASE_URL=https://eu1.polyapi.io
API_KEY=replace-with-your-api-key
```

Connection settings are resolved in this order: the selected environment file
(or the default `workflows/dev.env`), shell environment, saved workflow Poly
setup, then legacy root environment settings. Flow supports the SDK names
`POLY_API_BASE_URL` and `POLY_API_KEY` and the older `POLYAPI_*` aliases as well.
It resolves the workflow SDK's own configuration rather than another installed
SDK version's setup.

Kickstart obtains the environment ID from authenticated `GET /whoami` and saves
the pin automatically. For existing projects, run `pnpm flow target-env` and
copy the printed `TARGET_ENV_ID=<id>` into the selected file after verifying the
target. The lookup is read-only and does not change files.

Flow verifies the file's pin against `/whoami` before push (including dry runs),
training/model generation, deletion previews or application, and logs. Missing
or mismatched pins stop the command before resource requests. The pin must be
declared in the selected file; shell exports, saved SDK setup, and legacy root
fallback cannot supply it. Production exemptions and `--skip-validation` do
not bypass this check. Offline `train-openapi --dry-run`, `train-model --dry-run`,
help, and `--show-config` do not require target verification.

To omit bundled samples from deployment scanning, set this in the selected
environment file, adding to any existing exclusions:

```env
POLY_DEPLOY_SKIP_PATHS=src/sampleWorkflow
```

These comma-separated paths are relative to `workflows/`; folder entries include
their descendants. Both deployment previews and pushes honor them, even with
`--paths`. Remove a covering entry before deploying that tutorial. Shared
utilities remain available with the example above. Skipping keeps local files
and existing deployments; skipped local resources still count in orphan
detection. It does not block explicit API training, `delete-content`, or SDK
calls. See [skip sample deployments](../docs/SETUP.md#skip-sample-deployments).

Optional values:

```env
POLYAPI_OPENAPI_SPEC_URL=https://eu1.polyapi.io/swagger-json
OTP_ENABLED=true
# Optional but recommended for server functions deployed with push-dynamic.
# FLOW_EXECUTION_API_KEY=replace-with-your-execution-key
# The table data folder of this environment; see Table data below.
# POLY_DEPLOY_TABLE_DATA_ENV=dev
```

Export `ENVPATH` once to select the local target file for the terminal session.
Flow defaults to `workflows/dev.env` when it is unset. A bare filename such as
`export ENVPATH=dev.env` searches `workflows/` first; the explicit
`export ENVPATH=workflows/dev.env` form is unambiguous. This selects Flow
configuration without loading that file into the parent shell or direct SDK
calls. See [environment selection](../docs/SETUP.md#select-a-flow-environment).

When `OTP_ENABLED=true`, Flow prompts for an OTP at the first write request
and sends it as `x-otp` on its POST, PUT, PATCH, and DELETE requests, including
Canopy updates and table data writes. Input is hidden and the code is reused
for that Flow run. Read requests, including the POST that selects Tabi rows,
and dry runs do not prompt. OTP-enabled writes require an
interactive terminal; Flow does not read the OTP code from the environment.
Function deployment through the Poly CLI retains that CLI's authentication
handling.

`build` compiles TypeScript. `generate` and `postinstall` refresh
`src/sdk/schema.d.ts` and the request-body schemas in `schemas/openapi/` from
`POLYAPI_OPENAPI_SPEC_URL` (or the default URL above). The value can also be a
local OpenAPI JSON file, for example a server checkout's `swagger.json`:
`POLYAPI_OPENAPI_SPEC_URL=../poly-alpha/swagger.json pnpm flow generate`.

## Updating Vari Values

`push` and `push-dynamic` use the same variable-update rules as Python Flow.
Artefacts declared `OBSCURED` require `--force` to update existing variables,
including metadata changes. By default, a forced update preserves the value
and reports a metadata-only update. To also replace a non-empty value,
explicitly enable this setting in the selected Flow environment file:

```env
POLY_DEPLOY_UPDATE_EXISTING_SECRET_VARIABLES=true
```

The setting defaults to `false`. Use `{{UPPERCASE_ENV_NAME}}` placeholders in
the variable's JSON `value`; keep actual credentials out of source control.
Scope the operation to the intended workflow and preview it first:

```bash
pnpm workflows push --paths src/myWorkflow --types variables --force --dry-run
```

Both local and remote secrecy determine value protection. Existing `SECRET`,
`OBSCURED`, and `PARTIAL` values are preserved without the opt-in, even with
`--force`. The opt-in also gates recreation of a protected remote variable
when the API rejects a secrecy-level change. Flow stops that variable's update
if it cannot read its remote details.

Artefacts declared `SECRET` are skipped for existing variables unless the
setting is enabled; even then, their source values remain excluded and only
metadata is sent. Set `SECRET` values in Canopy. Existing `PARTIAL` variables
can receive metadata updates without the opt-in, but replacing their value
requires it.

Missing, null, empty-string, empty-object, and empty-array update values are
omitted, preserving the current value even with the opt-in. `false` and `0`
are valid replacement values. New `OBSCURED` variables with a non-empty value
can be initialized without `--force` or the setting. Dry runs report the action
without writing values. Target verification and OTP still apply normally.

## What Flow Scans

- `src/**/server/*.ts`
- `src/**/client/*.ts`
- `src/**/artefacts/schemas/*.json`
- `src/**/artefacts/webhooks/*.json`
- `src/**/artefacts/triggers/*.json`
- `src/**/artefacts/subscriptions/*.json`
- `src/**/artefacts/vari/**/*.json`
- `src/**/artefacts/tabi/*.json`
- `src/**/artefacts/tabi/data/*.json` and `data/<environment>/*.json` (table
  rows; see [table data](#table-data))
- `src/**/artefacts/jobs/*.json`
- `src/**/artefacts/ai-functions/*.json`
- `src/**/artefacts/mcp-servers/*.json`
- `src/**/artefacts/canopy/*.json`

The legacy `artifacts/` spelling is also supported for the same artefact folders.

Function metadata is read from inline `polyConfig` objects.

### Server function settings

Server functions also accept two runtime settings in `polyConfig`:

```ts
export const polyConfig = {
  name: 'processOrders',
  context: 'example.orders',
  description: 'Processes queued orders.',
  serverSideAsync: true, // "Run in Background"
  containerConcurrency: 4, // requests per replica; null removes the override
};
```

With `serverSideAsync: true`, an execution returns `202` with an execution ID
and can run for longer than 30 minutes. `containerConcurrency` is a whole number
(or a `{{ENV_NAME}}` placeholder for one); `null` returns to the platform
default. Neither is a `poly function add` option, so Flow applies them with
`PATCH /functions/server/{id}`: after a deployment, or on its own when only
these settings differ from the target. After a code deployment Flow re-applies
every declared setting, even ones PolyAPI already stores, because a code
deployment currently drops the `containerConcurrency` override at the runtime
level. A settings-only change is reported as
`[PLAN] Update settings without redeploy` and does not rebuild the function.
`push-dynamic` applies the declared settings after each server function it
deploys. Omitted settings are left as they are on the platform. Autoscaling
settings (`minScale`, `maxScale`, autoscaling metric and target) are
super-admin only and are not managed by Flow.

Canopy JSON can include an application `description`. Flow synchronizes it as
application metadata; `id`, `description`, and `visibility` are kept outside
the rendered application config. Omitting `description` preserves the remote
application's description. `visibility` is applied when creating an application.

AI functions are JSON artefacts. References are portable and are resolved to
remote IDs during sync:

Function and webhook references are resolved by exact `name` and `context`
across accessible environment, tenant, and public resources. Their contexts do
not need to start with `POLYAPI_NAMESPACE`; namespace filtering still applies
to locally managed artefacts and orphan detection/deletion.

See the [weather AI artefact](../workflows/src/sampleWorkflow/artefacts/ai-functions/upliftingWeather.json)
for a complete example. Its two Open-Meteo tools are trained from the sample's
bundled specifications and need no weather account or API key for evaluation.
Follow [the weather setup](../workflows/src/sampleWorkflow/OVERVIEW.md#weather-ai)
to train those tools in the project namespace before deploying the AI function.
The target still needs the selected AI model and provider.

Each tool argument comes from the model (`ai`), a fixed value (`hardcoded`), a
caller argument (`argument`), or a Vari (`variable`). The sample fixes provider
hosts and units with `hardcoded` bindings; a Vari-backed credential looks like
this:

```json
{
  "functionName": "lookup",
  "functionContext": "example.tools",
  "argumentConfig": [
    { "key": "query", "source": "ai" },
    {
      "key": "token",
      "source": "variable",
      "variableName": "providerToken",
      "variableContext": "example.configuration"
    }
  ]
}
```

Voice AI Functions (`"type": "VOICE"`) accept two more fields:

```json
{
  "voiceInitialMessage": null,
  "twilioAuthTokenVariable": {
    "variableName": "twilioAuthToken",
    "variableContext": "example.voice"
  }
}
```

`voiceInitialMessage` is the greeting played before the assistant speaks;
`null` skips it. `twilioAuthTokenVariable` names a `SECRET` vari holding your own
Twilio auth token, used to verify Twilio's webhook signatures. Flow resolves it
to `twilioAuthTokenVariableId` and stops if the variable is not `SECRET`; `null`
reverts to the platform's Twilio credentials.

`outputSchema` and `errorSchema` must describe an object at the root (`type`
`object`, or `properties` without a `type`). Flow rejects root primitives,
arrays, `anyOf`/`oneOf`/`allOf`, `enum` and `const` before sync, as PolyAPI R35
does. An `errorSchema` also needs an `outputSchema`, a required `status` fixed
to `"failed"`, and a required string `message`.

Use `--types ai-functions` to sync only these artefacts. Flow creates them with
`POST /functions/ai`, sends changed mutable fields only with `PATCH
/functions/ai/{id}`, and supports safe orphan reporting/deletion.

When comparing AI Function and MCP server tools, Flow ignores fields the
platform adds, but compares each `hardcoded` value whole: removing a property
from a JSON value, or an entry from an array, updates the deployed binding.

### Always Active server functions

Flow 1.8.0 supports three execution modes in a server function's inline
`polyConfig`. Both `push` and `push-dynamic` pass declared settings to
`poly function add`. A change to either execution setting can trigger a code
deployment even when the source matches.

On a gateway with subprocess support, **omit `executionMode` to preserve the
saved mode on update**. New standard Node functions default to `'request'`,
which reuses the handler and module resources such as connection pools in the
same process. Keep request-specific state local to each call. Explicit
`'request'` asks the gateway to use that shared process even for a function
previously isolated by the migration.

For one process per invocation, use `'subprocess'`. This requires a JavaScript
server function without Perch and needs no continuous lifecycle hooks.

```ts
export const polyConfig = {
  name: 'processOrder',
  context: 'example.orders',
  executionMode: 'subprocess',
};
```

Only `'continuous'` supports `continuousInvocation: true`. For an Always Active
listener, use the following settings.

```ts
export const polyConfig = {
  name: 'watchOrders',
  context: 'example.orders',
  description: 'Watches for incoming orders.',
  executionMode: 'continuous',
  continuousInvocation: false,
};
```

Attach `continuous.start` and `continuous.stop` to the named handler. For a
listener (`false`), the runtime calls the handler without arguments after
`start` resolves. The handler stays pending while listening. A callable worker
(`true`) has `ENVIRONMENT` visibility and receives calls after `start` resolves.
Both return `{ outcome: 'drained' | 'uncertain' }` from `stop`. Continuous
execution requires the Node/Knative runtime and cannot use `serverSideAsync: true`.
Omit `containerConcurrency` from a continuous function's `polyConfig`.
Flow rejects both numeric overrides and `null` before deploying.

Omitting `continuousInvocation` preserves the saved value on update and
defaults to `false` on creation. If you set it to `true` without a mode, Flow
must verify that the existing function is continuous. With explicit `false`
and either `serverSideAsync: true` or any `containerConcurrency` value
(including `null`), Flow pins the verified request or subprocess mode in the
plan and deployment to guard against concurrent changes. If Flow cannot
verify the inherited mode, restore listing access or declare the intended mode.

Before using subprocess, verify the target gateway and its migration. The
migration moves existing request-mode JavaScript server functions without
Perch, including disabled ones, to subprocess to preserve isolation. Review
explicit `'request'` declarations before pushing. Changing either setting
from its saved or default value requires SuperAdmin. On this gateway an
existing function must also be disabled for a change. The initial Always
Active gateway rejected in-place request-to-continuous conversions. Flow
never disables or recreates a function to change modes.

Select a compatible workflow SDK separately. Check
`pnpm workflows exec poly function add --help` for `--continuous-invocation`
and `--execution-mode`. For subprocess, its choices must include
`subprocess`. Older SDKs can recognize the flag but reject the choice.
Flow does not retry with different settings.

The first continuous deployment requires an execution API key for the
target environment. For `push`, use an
environment reference such as `executionApiKey: '{{SFX_EXECUTION_API_KEY}}'` in
`polyConfig`. `push-dynamic` can also use `--execution-api-key` or
`FLOW_EXECUTION_API_KEY`. Existing production overrides still take precedence.
After the SDK reports success for declared execution settings, Flow reads the
deployed function by ID and checks its persisted settings. Missing or mismatched
readback stops synchronization before post-deploy hooks or further deployments.
The remote function may already have changed; verify gateway compatibility and
reconcile it before retrying. Flow does not automatically roll back the write.
After deployment, verify the compiled JavaScript, current revision readiness,
pod and restart state, and fresh revision-scoped startup logs. Check that the
log window covers startup and read the continuous function status to confirm
business readiness. [Gateway lifecycle contract](https://github.com/polyapi/poly-alpha/blob/bd98b7ad3591b7fc008c12480121586459bfdc46/src/function/continuous/README.md#L8-L76)

## MCP servers

An MCP server exposes selected PolyAPI functions as tools to MCP clients such as
coding agents and chat assistants. Keep each server in
`artefacts/mcp-servers/<name>.json`:

```json
{
  "name": "example-weather-tools",
  "description": "Current weather lookup for MCP clients.",
  "enabled": true,
  "isPublic": false,
  "toolFunctions": [
    {
      "functionName": "searchLocations",
      "functionContext": "example.sampleWorkflow",
      "argumentConfig": [
        { "key": "name", "source": "ai" },
        {
          "key": "hostUrl",
          "source": "hardcoded",
          "value": "https://geocoding-api.open-meteo.com"
        }
      ]
    }
  ]
}
```

A tool can also enable its MCP widget and bind the widget's settings to vari
values. Each setting's `variable` resolves to a `variableId`:

```json
{
  "functionName": "getCurrentWeather",
  "functionContext": "example.sampleWorkflow",
  "widget": {
    "enabled": true,
    "settings": [
      {
        "key": "mapsApiKey",
        "variable": {
          "variableName": "mapsApiKey",
          "variableContext": "example.sampleWorkflow"
        }
      }
    ]
  }
}
```

Tool references use `functionName` and `functionContext` and resolve against
API and server functions in the target environment, the only tools the MCP
endpoint can call. Client functions run in the caller's process, and functions
shared from other environments or tenants are out of the endpoint's reach;
Flow rejects either kind, with the reason, before writing the server. Each
`argumentConfig` entry uses the AI Function sources: `ai` (the MCP client
supplies it), `hardcoded`, `argument`, or a namespace-owned `variable`.
For OAuth, set `oauthClientId`, `oauthRedirectUris`, and
`oauthClientSecretVariable` with `variableName` and `variableContext`; use
`null` to clear the client ID or secret. Never commit remote IDs such as
`toolFunctionIds`, `oauthClientSecretVariableId`, `environmentId`, or `mcpUrl`.

MCP servers have no namespace context. Flow therefore identifies each one by
its exact `name` in the environment verified by `TARGET_ENV_ID`: it creates the
server when that name is absent and PATCHes only changed fields when it exists.
An artefact's `toolFunctions` list is the server's complete tool list: removing
an entry removes that tool, and Flow also clears the legacy `toolFunctionIds`
of servers created with it, which would otherwise stay callable.
Choose a name that is unique in the target environment; duplicate local or
remote names stop the sync instead of updating an arbitrary server. Because Flow
cannot tell which remote servers belong to this project, it never reports or
deletes MCP servers as orphans, and `delete-content` does not cover them.
Remove retired servers deliberately in PolyAPI.

Flow prints each server's MCP URL, `https://<instance>/mcp-servers/<id>/mcp`,
after it is created, updated, or found unchanged; only `GET /mcp-servers/{id}`
returns it. Use `--types mcp-servers` to sync only these artefacts; deploy the
tool functions first, because unresolved tools stop the server's sync.

MCP clients see each tool as its context and name joined with underscores, for
example `example_sampleWorkflow_searchLocations`, with the function's own
description. Only `ai` arguments become tool inputs: PolyAPI applies
`hardcoded`, `argument`, and `variable` bindings without showing them to the
client, and hardcoded values keep their JSON type.

Access depends on `isPublic`:

- `isPublic: true`: any client with the URL can list and call the tools without
  signing in. Flow warns about it on every push.
- `isPublic: false`: PolyAPI rejects anonymous requests and PolyAPI keys and
  expects an OAuth access token. Without OAuth settings, the server's OAuth
  metadata names no authorization server, so MCP clients cannot sign in.
  Configure `oauthClientId` and `oauthClientSecretVariable` before sharing a
  private server; a complete OAuth sign-in has not yet been verified with Flow.
  When `oauthRedirectUris` is omitted, PolyAPI adds the claude.ai and ChatGPT
  connector callbacks.

## Table data

Keep reference rows, such as hotel metadata or message templates, in Git and
sync them into their Tabi table by key with the `table-data` type. It runs
right after `tables` in `push` and `push-dynamic`. One file lists rows of one
table:

```json
{
  "context": "example.configurations",
  "name": "hotelMetadata",
  "description": "Hotels the integrations serve.",
  "key": "hotelId",
  "rows": [
    { "hotelId": "PRG1", "name": "Hotel Prague", "enabled": true },
    { "hotelId": "BER1", "name": "Hotel Berlin", "settings": { "floor": 2 } }
  ]
}
```

- Put it in the table's workflow at `artefacts/tabi/data/<file>.json`. The file
  name does not matter: `context` and `name` say which table it fills, and a
  table may have several files. Files in `data/` sync to every environment.
  Files in `data/<environment>/` sync only where the selected environment file
  sets `POLY_DEPLOY_TABLE_DATA_ENV` to that folder's name, such as `dev` or
  `prod`. Like `TARGET_ENV_ID`, only the selected file counts: a shell export,
  CI variable or other env layer is ignored with a warning, so one
  environment's rows never reach another environment's target. A run warns
  when the setting is missing but environment folders exist, or names a folder
  that does not exist. When both folders hold a row with the same key, the
  environment row overlays the shared one, column by column. A key listed
  twice at one level is an error, and so is a file nested deeper than
  `data/<environment>/`.
- Data files are plain JSON, read as written: no comments and no
  `{{ENV_NAME}}` substitution, so content such as templates keeps its own
  placeholders. Use an environment folder for values that differ between
  environments, and never put secrets in data files.
- `key` is the column, or list of columns, that identifies a row. It cannot be
  `id`, `createdAt` or `updatedAt`, which Tabi generates; rows cannot set them
  either. Write whole numbers beyond 2^53, such as large `bigint` IDs, as
  strings: JSON numbers cannot carry them exactly, so validation rejects them.
- A row the table lacks is inserted. It must set every required column without
  a default, and the columns it omits get their defaults. A row whose listed
  columns differ is updated in those columns only, plus `updatedAt`, so columns
  the file omits keep their values, such as settings edited in an app. A row
  may therefore list just its key and the columns it changes.
- A row changed in its table (`updatedAt`) at or after the last Git commit of
  its file is blocked unless `--force-table-data`, so pushing an older checkout
  does not overwrite what someone saved in an app. Plain `--force` leaves table
  rows alone. A file with uncommitted changes counts by its modification time,
  and the time is when the change was committed, not merged. The check dates
  the whole file: once any change to a file is committed, its rows no longer
  block for app edits made before that commit. Keep rows that people edit in
  apps one per file. A shallow clone, such as a CI checkout with
  `fetch-depth: 1`, may not hold a file's last change; its changed rows are
  then blocked until the full history is fetched (`fetch-depth: 0`). Blocked
  rows are reported and counted in the summary; `--force-table-data`
  overwrites them, but does not rewrite unchanged rows.
- Rows that no file lists are reported and kept; `--prune-table-data` deletes
  them. Rows that another environment folder lists are never pruned, whatever
  this run's `POLY_DEPLOY_TABLE_DATA_ENV` is, and a run prunes nothing while a
  data file it cannot read could list the rows. Table rows without key values,
  such as rows a workflow wrote, count as rows no file lists. A scoped run
  (`--paths`) selects whole tables: every file of a table with a file in
  scope, so the rows of its other files are never pruned.
- Values and keys compare as the column stores them: numbers by exact value,
  timestamps and dates as instants (UTC without an offset), UUIDs ignoring
  case, and JSON ignoring key order. A second sync of the same files changes
  nothing. A key that several table rows hold stops the table when a file
  lists it.
- Local validation runs before any write and covers every environment folder
  of the selected tables, so a broken prod file fails a dev push. It checks the
  document, the key, duplicate keys and, when the table's definition is in the
  project, unknown columns and nulls in required columns. Messages name files,
  rows (by key) and columns, not other values. With `--skip-invalid`, a table
  is skipped only where the run would read the invalid file. At sync time the
  rows are checked against the deployed table, and a new row missing a
  required value stops that table before anything is written to it.
- The table must exist; a dry run plans the rows of a table the same push would
  create. The plan names up to 10 keys per change. Inserts are sent up to 100
  rows and 768 KB per request, updates one row per request, and deletions 100
  rows per request. Tabi sends equal values in one request as one query
  parameter, so Flow writes a row in several requests when one value appears in
  columns of two types, such as `0` in an integer and a numeric column.

```bash
ENVPATH=workflows/dev.env pnpm workflows push --dry-run --types table-data --paths hotels
```

## Webhooks

A webhook can run a server function directly, without a trigger artefact:

```json
{
  "name": "orderCreated",
  "context": "example.orders",
  "description": "Order created events.",
  "serverFunction": {
    "functionName": "handleOrder",
    "functionContext": "example.orders"
  }
}
```

Flow resolves `serverFunction` to the server function's `serverFunctionId`
(deploy the function first) and includes it in the change comparison. Set it to
`null` to disconnect the function; omit it to leave the connection unmanaged.
When the binding is set, PolyAPI runs the bound function for calls in the
webhook's own environment and skips that webhook's triggers; listeners are still
notified. The function receives the same `(eventPayload, headers, params)`
arguments as a trigger-invoked function, and its result is the webhook's
response. A trigger that uses a bound webhook as its source would therefore
never run, so Flow fails validation, before any remote write, when any local
trigger artefact names a bound webhook in `source`, whatever its destination.
The error names the webhook and the trigger files: remove the trigger, or
remove the binding to keep routing through triggers. The check covers every
webhook and trigger in the project whenever `webhooks` or `triggers` is
selected, including scoped pushes and `--skip-invalid`.

Keep a trigger instead of a binding when the call must be fire-and-forget
(`waitForResponse: false`) or one event must reach several functions.

## Jobs

Interval schedules take a whole number of minutes or a duration string:

```json
{ "schedule": { "type": "interval", "value": "30s" } }
```

- A number or numeric string means minutes: `5` and `"5"` are five minutes.
- `"<number><s|m|h>"` is a duration: `"30s"`, `"15m"`, `"2h"`.
- The minimum is 10 seconds; shorter values fail validation before sync.

PolyAPI returns whole minutes as a number and other values as a duration string
(for example `"90s"`). Flow compares intervals in seconds, so `"60s"`, `"1m"`,
`"1"` and `1` are the same schedule and do not show as a change. Use
`flow jobs run <job-name>` to run a job immediately.

## GraphQL subscriptions

Existing subscriptions are updated in place with `PATCH
/subscriptions/graphql/{id}` when only non-structural fields change:
`description`, `visibility`, `ownerUserId`, `enabled`, `functionParams`,
`paramsVariableId`, `paramsSfxId`, `ohipMaintainOffset` and
`eventInactivityThresholdMs`. Since PolyAPI R35, enabling, disabling and
inactivity settings change without restarting the stream; PolyAPI restarts it
itself when another patched field needs it. Dry runs show `[PLAN] Update` with
the fields that would change, and unchanged subscriptions are skipped.

Changes to `type`, `transportProtocol`, `websocketUrl`, `query` or the
`destination` function are structural. They are skipped with a warning unless
`--force` is passed; with `--force`, Flow asks you to type `YES` and then deletes
and re-creates the subscription (`[PLAN] Delete and recreate` in dry runs).
Without an interactive terminal the re-create is skipped.

`ohipOffsetSelection` and `ohipOffset` set the starting position when a
subscription is created; PolyAPI does not return them, so they are not compared
or patched. `paramsObject` is stored encrypted and returned redacted, so its
changes cannot be detected: `--force` without structural changes patches every
field, including `paramsObject`, instead of re-creating the subscription.

## Canopy public access

Canopy application config can set `publicAccess: true` to let anyone open a
PUBLIC application without signing in. PolyAPI ignores it for other
visibilities, so Flow stops the application's sync when the application is not
PUBLIC (the deployed visibility counts for existing applications, because Flow
sets `visibility` only on create). A push that newly turns public access on asks
you to type `YES`; without an interactive terminal the application is skipped
with a warning. Dry runs show the change as needing confirmation.

All artefact payloads also support `{{ENV_VAR_NAME}}` placeholders. During sync,
placeholders are substituted from the selected env file values. When an entire
boolean attribute is a placeholder, case-insensitive `true` and `false`, plus `1`
and `0`, are converted to booleans before validation and deployment. Lowercase
`true` and `false` are the preferred standard. Missing values are left unchanged
and reported before sync. Literal strings in artefacts are not converted.
[Table data](#table-data) files are the exception: they are plain JSON, read as
written.

## Safe Deletion

Flow reports remote resources that exist under the namespace but are not present
locally. It does not delete them unless `--delete-orphans` is explicitly passed.
A resource is under the namespace when its context is the namespace or starts
with the namespace and a dot: `example` covers `example` and `example.orders`,
not `exampleOther`.
Table rows are not orphans; see `--prune-table-data` under
[table data](#table-data).

Use `--dry-run` before pushing changes to a shared environment.
