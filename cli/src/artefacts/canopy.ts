import * as fs from 'node:fs';
import { createInterface } from 'node:readline/promises';
import type { CanopyFile } from '../types';
import type { ArtifactSummary } from '../types/summary';
import { getBaseUrl, getOtpHeaders } from '../utils/apiClient';
import {
  getSrcPath,
  isInArtefactDirectory,
  isInNamedDirectory,
  readJsonFile,
  type WalkDirOptions,
  walkDir,
} from '../utils/fileSystem';
import {
  chalk,
  createHeader,
  createLogger,
  warningColor,
} from '../utils/logger';
import {
  logPushApiFailure,
  logPushComparison,
  logPushDetail,
} from '../utils/pushDiagnostics';

type FindCanopyFileOptions = WalkDirOptions;

type ApplicationRecord = {
  id?: string;
  name?: string;
  subpath?: string;
  description?: string;
  visibility?: string;
};

type CanopySyncOptions = {
  dryRun?: boolean;
  force?: boolean;
  /**
   * Asks before a push turns on anonymous access. Defaults to a terminal
   * prompt; without a terminal the application is skipped.
   */
  confirmPublicAccess?: (appName: string) => Promise<boolean>;
};

const log = createLogger('canopy');

function normalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(item => normalizeJson(item));
  }

  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(
      ([left], [right]) => left.localeCompare(right)
    );
    return Object.fromEntries(
      entries.map(([key, item]) => [key, normalizeJson(item)])
    );
  }

  return value;
}

function payloadEquals(left: unknown, right: unknown): boolean {
  return (
    JSON.stringify(normalizeJson(left)) === JSON.stringify(normalizeJson(right))
  );
}

function projectRemoteToLocalShape(
  localValue: unknown,
  remoteValue: unknown
): unknown {
  if (Array.isArray(localValue)) {
    if (!Array.isArray(remoteValue)) {
      return remoteValue;
    }

    return localValue.map((localItem, index) =>
      projectRemoteToLocalShape(localItem, remoteValue[index])
    );
  }

  if (
    localValue &&
    typeof localValue === 'object' &&
    !Array.isArray(localValue)
  ) {
    if (!remoteValue || typeof remoteValue !== 'object') {
      return remoteValue;
    }

    const localRecord = localValue as Record<string, unknown>;
    const remoteRecord = remoteValue as Record<string, unknown>;
    const projected: Record<string, unknown> = {};

    for (const key of Object.keys(localRecord)) {
      projected[key] = projectRemoteToLocalShape(
        localRecord[key],
        remoteRecord[key]
      );
    }

    return projected;
  }

  return remoteValue;
}

/**
 * `publicAccess` (PolyAPI R35) lets anyone open a Canopy application without
 * signing in. PolyAPI honours it only for PUBLIC applications, so a local
 * `publicAccess: true` on any other visibility is a mistake worth stopping.
 * `remoteVisibility` is the existing application's visibility: Flow sets
 * visibility only when creating an application.
 */
export function getCanopyPublicAccessError(
  content: Record<string, unknown>,
  remoteVisibility?: string
): string | null {
  if (content.publicAccess !== true) {
    return null;
  }
  const visibility =
    remoteVisibility ??
    (typeof content.visibility === 'string' ? content.visibility : undefined);
  if (visibility === 'PUBLIC') {
    return null;
  }
  return `publicAccess: true requires a PUBLIC application, but this application is ${visibility ?? 'not PUBLIC (no visibility set)'}${
    remoteVisibility
      ? ' in the target environment (Flow sets visibility only on create)'
      : ''
  }.`;
}

/** True when this push would turn anonymous access on. */
export function enablesCanopyPublicAccess(
  localConfig: Record<string, unknown>,
  remoteConfig: unknown
): boolean {
  if (localConfig.publicAccess !== true) {
    return false;
  }
  return !(
    remoteConfig &&
    typeof remoteConfig === 'object' &&
    (remoteConfig as Record<string, unknown>).publicAccess === true
  );
}

async function promptForPublicAccess(appName: string): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    log.warn(
      warningColor(
        `    [WARN] ${appName} would become publicly accessible without sign-in; this needs confirmation in an interactive terminal. Skipping it.`
      )
    );
    return false;
  }
  const readline = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  try {
    const answer = (
      await readline.question(
        warningColor(
          `${appName} will be open to anyone with its URL, without sign-in (publicAccess: true). Type YES to continue, or press Enter to skip: `
        )
      )
    ).trim();
    return answer === 'YES';
  } finally {
    readline.close();
  }
}

function buildAuthHeaders(): Record<string, string> {
  const apiKey = process.env.API_KEY;
  if (!apiKey?.trim()) {
    throw new Error('API_KEY is required to synchronize Canopy artifacts.');
  }

  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`,
  };
}

function getCanopyOverrideMap(): Map<string, string> {
  const raw = process.env.CANOPY_APP_IDS?.trim();
  const map = new Map<string, string>();

  if (!raw) {
    return map;
  }

  if (raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      for (const [key, value] of Object.entries(parsed)) {
        if (typeof key === 'string' && typeof value === 'string') {
          map.set(key.trim(), value.trim());
        }
      }
      return map;
    } catch (error) {
      throw new Error(
        `Invalid CANOPY_APP_IDS JSON value: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  for (const pair of raw.split(',')) {
    const [subpath, id] = pair.split('=').map(item => item?.trim());
    if (subpath && id) {
      map.set(subpath, id);
    }
  }
  return map;
}

async function fetchJson(
  path: string,
  init: RequestInit = {}
): Promise<{ status: number; data: unknown }> {
  const url = `${getBaseUrl().replace(/\/+$/, '')}${path}`;
  const response = await fetch(url, {
    ...init,
    headers: {
      ...buildAuthHeaders(),
      ...(init.headers || {}),
      ...(await getOtpHeaders(init.method || 'GET')),
    },
  });

  const text = await response.text();
  let data: unknown = null;
  try {
    data = text ? (JSON.parse(text) as unknown) : null;
  } catch {
    data = text;
  }

  return {
    status: response.status,
    data,
  };
}

async function listApplications(): Promise<ApplicationRecord[]> {
  const primary = await fetchJson('/applications', { method: 'GET' });
  if (
    primary.status >= 200 &&
    primary.status < 300 &&
    Array.isArray(primary.data)
  ) {
    return primary.data as ApplicationRecord[];
  }

  const fallback = await fetchJson('/applications?limit=1000', {
    method: 'GET',
  });
  if (
    fallback.status >= 200 &&
    fallback.status < 300 &&
    Array.isArray(fallback.data)
  ) {
    return fallback.data as ApplicationRecord[];
  }

  throw new Error(
    `Failed to fetch applications. Status ${primary.status}${fallback.status !== primary.status ? `/${fallback.status}` : ''}.`
  );
}

function selectApplicationId(
  canopy: CanopyFile,
  applications: ApplicationRecord[],
  overrides: Map<string, string>
): string | null {
  const subpath = canopy.content.subpath?.trim();
  const name = canopy.content.name?.trim();
  const inlineId = canopy.content.id?.trim();

  if (subpath && overrides.has(subpath)) {
    const overrideId = overrides.get(subpath);
    if (overrideId) {
      return overrideId;
    }
  }

  if (inlineId) {
    const byInlineId = applications.find(app => app.id === inlineId);
    if (byInlineId?.id) {
      return byInlineId.id;
    }
  }

  if (subpath) {
    const bySubpath = applications.find(
      app => app.subpath?.trim() === subpath && typeof app.id === 'string'
    );
    if (bySubpath?.id) {
      return bySubpath.id;
    }
  }

  if (name) {
    const byName = applications.find(
      app => app.name?.trim() === name && typeof app.id === 'string'
    );
    if (byName?.id) {
      return byName.id;
    }
  }

  return null;
}

async function createApplication(
  name: string,
  config: Record<string, unknown>,
  visibility?: string,
  description?: string
): Promise<string | null> {
  const body: Record<string, unknown> = { name, config };
  if (description !== undefined) {
    body.description = description;
  }
  if (visibility) {
    body.visibility = visibility;
  }

  const response = await fetchJson('/applications', {
    method: 'POST',
    body: JSON.stringify(body),
  });

  if (
    response.status === 201 &&
    response.data &&
    typeof response.data === 'object' &&
    !Array.isArray(response.data)
  ) {
    const record = response.data as Record<string, unknown>;
    if (typeof record.id === 'string') {
      return record.id;
    }
  }

  logPushApiFailure(log, 'POST /applications', response.status, response.data);
  if (response.status >= 200 && response.status < 300) {
    logPushDetail(log, 'Expected HTTP 201 with an application ID.');
  }
  return null;
}

function writeBackId(filePath: string, appId: string): void {
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    parsed.id = appId;
    fs.writeFileSync(filePath, `${JSON.stringify(parsed, null, 2)}\n`, 'utf-8');
  } catch {
    // non-fatal: the sync succeeded, the user can add the id manually
  }
}

export function findCanopyFiles(
  options: FindCanopyFileOptions = {}
): CanopyFile[] {
  const canopyFiles: CanopyFile[] = [];
  const srcPath = getSrcPath();

  walkDir(
    srcPath,
    (fullPath, file) => {
      if (
        file.endsWith('.json') &&
        !file.endsWith('.test.json') &&
        isInArtefactDirectory(fullPath) &&
        isInNamedDirectory(fullPath, 'canopy')
      ) {
        const content = readJsonFile<CanopyFile['content']>(fullPath);
        if (!content) {
          return;
        }
        canopyFiles.push({
          filePath: fullPath,
          fileName: file,
          content,
        });
      }
    },
    options
  );

  return canopyFiles;
}

export async function syncCanopy(
  summary: ArtifactSummary,
  options: CanopySyncOptions = {},
  files?: CanopyFile[]
): Promise<void> {
  log.info(chalk.cyan(createHeader('CANOPY')));

  const canopyFiles = files ?? findCanopyFiles();
  if (canopyFiles.length === 0) {
    log.warn(
      warningColor(
        'No canopy JSON files found in src/**/artefacts/canopy/ (legacy src/**/artifacts/canopy/ is also supported)'
      )
    );
    return;
  }

  log.info(chalk.gray(`Found ${canopyFiles.length} local canopy file(s)`));

  const applications = await listApplications();
  const appOverrides = getCanopyOverrideMap();
  log.info(
    chalk.gray(`Fetched ${applications.length} application(s) from API`)
  );

  for (const canopy of canopyFiles) {
    const name = canopy.content.name || canopy.fileName;
    const subpath = canopy.content.subpath || '(no subpath)';
    const { id: _id, description, visibility, ...config } = canopy.content;
    const confirmPublicAccess =
      options.confirmPublicAccess ?? promptForPublicAccess;

    try {
      const resolvedId = selectApplicationId(
        canopy,
        applications,
        appOverrides
      );
      let appId: string;

      const remoteVisibility = resolvedId
        ? applications.find(app => app.id === resolvedId)?.visibility
        : undefined;
      const publicAccessError = getCanopyPublicAccessError(
        canopy.content,
        typeof remoteVisibility === 'string' ? remoteVisibility : undefined
      );
      if (publicAccessError) {
        summary.failed++;
        log.error({ filePath: canopy.filePath }, publicAccessError);
        log.info(
          chalk.red(`  → ${name} (${subpath}) [FAIL] ${publicAccessError}`)
        );
        continue;
      }

      if (!resolvedId) {
        log.info(`  → ${name} (${subpath}) — not found remotely`);
        logPushDetail(
          log,
          'No existing application matched the local identity.'
        );

        if (options.dryRun) {
          summary.planned++;
          log.info(chalk.blue('    [PLAN] Would create'));
          if (config.publicAccess === true) {
            log.info(
              warningColor(
                '    [PLAN] Public access without sign-in (confirmation required)'
              )
            );
          }
          continue;
        }

        if (
          config.publicAccess === true &&
          !(await confirmPublicAccess(name))
        ) {
          summary.skipped++;
          log.info(chalk.gray('    [SKIP] Public access not confirmed'));
          continue;
        }

        const newId = await createApplication(
          canopy.content.name ?? canopy.fileName,
          config,
          typeof visibility === 'string' ? visibility : undefined,
          description
        );

        if (!newId) {
          summary.failed++;
          log.info(chalk.red('    [FAIL] Failed to create application'));
          continue;
        }

        appId = newId;
        applications.push({
          id: appId,
          name: canopy.content.name,
          subpath: canopy.content.subpath,
          description,
        });
        writeBackId(canopy.filePath, appId);
        summary.updated++;
        log.info(chalk.green(`    [OK] Created (id: ${appId})`));
        continue;
      } else {
        appId = resolvedId;
      }

      log.info(`  → ${name} (${subpath})`);

      const remoteConfigResponse = await fetchJson(
        `/applications/${encodeURIComponent(appId)}/config`,
        { method: 'GET' }
      );

      // 404 means the app exists but has no config yet — treat as empty.
      const remoteConfigMissing = remoteConfigResponse.status === 404;
      const remoteDescription = applications.find(
        app => app.id === appId
      )?.description;
      const descriptionUnchanged =
        description === undefined || remoteDescription === description;

      if (
        !remoteConfigMissing &&
        (remoteConfigResponse.status < 200 ||
          remoteConfigResponse.status >= 300)
      ) {
        logPushApiFailure(
          log,
          'GET /applications/{id}/config',
          remoteConfigResponse.status,
          remoteConfigResponse.data
        );
        summary.failed++;
        log.info(
          chalk.red(
            `    [FAIL] Failed to fetch remote config (status ${remoteConfigResponse.status})`
          )
        );
        continue;
      }

      if (remoteConfigMissing) {
        logPushDetail(log, 'The application exists and has no remote config.');
      } else {
        const comparableRemoteConfig = projectRemoteToLocalShape(
          config,
          remoteConfigResponse.data
        );
        logPushComparison(log, config, comparableRemoteConfig, !!options.force);
        if (!descriptionUnchanged) {
          logPushDetail(log, 'Application description differs.');
        }

        if (
          !options.force &&
          descriptionUnchanged &&
          payloadEquals(comparableRemoteConfig, config)
        ) {
          summary.skipped++;
          log.info(chalk.gray('    [SKIP] Unchanged'));
          continue;
        }
      }

      const enablesPublicAccess = enablesCanopyPublicAccess(
        config,
        remoteConfigMissing ? null : remoteConfigResponse.data
      );

      if (options.dryRun) {
        summary.planned++;
        log.info(chalk.blue('    [PLAN] Would update'));
        if (enablesPublicAccess) {
          log.info(
            warningColor(
              '    [PLAN] Turns on public access without sign-in (confirmation required)'
            )
          );
        }
        continue;
      }

      if (enablesPublicAccess && !(await confirmPublicAccess(name))) {
        summary.skipped++;
        log.info(chalk.gray('    [SKIP] Public access not confirmed'));
        continue;
      }

      // Application descriptions belong on the metadata endpoint, outside config.
      // PATCH also handles applications that do not have a config yet.
      const updateResponse =
        remoteConfigMissing || !descriptionUnchanged
          ? await fetchJson(`/applications/${encodeURIComponent(appId)}`, {
              method: 'PATCH',
              body: JSON.stringify({ config, description }),
            })
          : await fetchJson(
              `/applications/${encodeURIComponent(appId)}/config`,
              {
                method: 'PUT',
                body: JSON.stringify(config),
              }
            );

      if (updateResponse.status >= 200 && updateResponse.status < 300) {
        summary.updated++;
        log.info(chalk.green('    [OK] Updated'));
      } else {
        logPushApiFailure(
          log,
          remoteConfigMissing || !descriptionUnchanged
            ? 'PATCH /applications/{id}'
            : 'PUT /applications/{id}/config',
          updateResponse.status,
          updateResponse.data
        );
        summary.failed++;
        log.info(
          chalk.red(
            `    [FAIL] Failed to update (status ${updateResponse.status})`
          )
        );
      }
    } catch (error) {
      summary.failed++;
      log.error(
        { error, filePath: canopy.filePath },
        `Failed to sync canopy app "${name}"`
      );
      log.info(chalk.red('    [FAIL] Error'));
    }
  }
}
