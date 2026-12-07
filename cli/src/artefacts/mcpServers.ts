import type createClient from 'openapi-fetch';
import type { paths } from '../sdk/schema';
import type {
  AiFunctionReference,
  AiVariableReference,
  McpServerFile,
} from '../types';
import type { ArtifactSummary } from '../types/summary';
import { sleep } from '../utils/apiClient';
import { validateEndpointPayload } from '../utils/apiSchemaValidation';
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
  getRequiredNamespaces,
  matchesAnyRequiredNamespace,
} from '../utils/namespace';
import { buildChangedFieldsPayload } from '../utils/payloadComparison';
import { logChangedFields, logPushDetail } from '../utils/pushDiagnostics';
import { validateMcpServerArtifact } from '../utils/validation';
import {
  getReferenceableFunctions,
  type ReferenceableFunction,
} from './references';
import { getExistingVariables } from './variables';

type PolyApiClient = ReturnType<typeof createClient<paths>>;
type ApiResult = {
  data?: unknown;
  error?: unknown;
  response?: Response;
};
type McpApiClient = {
  GET(path: string, options?: Record<string, unknown>): Promise<ApiResult>;
  POST(path: string, options: Record<string, unknown>): Promise<ApiResult>;
  PATCH(path: string, options: Record<string, unknown>): Promise<ApiResult>;
};
export type McpServerRecord = Record<string, unknown> & {
  id?: string;
  name?: string;
  environmentId?: string;
  mcpUrl?: string;
  toolFunctionIds?: unknown;
};
type ResolvableFunction = AiFunctionReference & {
  id: string;
  functionType?: ReferenceableFunction['functionType'];
  referenceScope?: ReferenceableFunction['referenceScope'];
};
type ResolvableVariable = AiVariableReference & { id: string };
export type McpServerPlan =
  | { action: 'create'; payload: Record<string, unknown> }
  | {
      action: 'update';
      id: string;
      payload: Record<string, unknown>;
      remote: McpServerRecord;
    }
  | { action: 'noop'; remote: McpServerRecord }
  | { action: 'failed'; reason: string };

const log = createLogger('mcp-servers');

function getMcpClient(client: PolyApiClient): McpApiClient {
  return client as unknown as McpApiClient;
}

export function findMcpServerFiles(
  options: WalkDirOptions = {}
): McpServerFile[] {
  const files: McpServerFile[] = [];

  walkDir(
    getSrcPath(),
    (fullPath, fileName) => {
      if (
        fileName.endsWith('.json') &&
        !fileName.endsWith('.test.json') &&
        isInNamedDirectory(fullPath, 'mcp-servers') &&
        isInArtefactDirectory(fullPath)
      ) {
        const content = readJsonFile(fullPath);
        if (content) {
          files.push({ filePath: fullPath, fileName, content });
        }
      }
    },
    options
  );

  return files;
}

function normalizeListResponse(data: unknown): McpServerRecord[] {
  if (Array.isArray(data)) {
    return data as McpServerRecord[];
  }
  if (!data || typeof data !== 'object') {
    return [];
  }
  const record = data as Record<string, unknown>;
  for (const key of ['results', 'items', 'data']) {
    if (Array.isArray(record[key])) {
      return record[key] as McpServerRecord[];
    }
  }
  return [];
}

/** Fetch MCP servers, keeping only those in the verified target environment. */
export async function getExistingMcpServers(
  client: PolyApiClient,
  environmentId?: string
): Promise<McpServerRecord[] | null> {
  try {
    const { data, error, response } = await getMcpClient(client).GET(
      '/mcp-servers',
      {}
    );
    if (error || !data) {
      log.error(
        { error, status: response?.status },
        'Failed to fetch MCP servers from API'
      );
      return null;
    }
    return normalizeListResponse(data).filter(
      item =>
        !environmentId ||
        typeof item.environmentId !== 'string' ||
        item.environmentId === environmentId
    );
  } catch (error) {
    log.error({ error }, 'Failed to fetch MCP servers from API');
    return null;
  }
}

/**
 * Resolve a tool reference to an API or server function in the target
 * environment. The MCP endpoint runs tools there, so it leaves out client
 * functions, which run in the caller's process, and functions shared from other
 * environments or tenants. Referencing one fails here, with the reason, rather
 * than deploying a server whose tool silently disappears.
 */
function findFunction(
  reference: AiFunctionReference,
  functions: ResolvableFunction[]
): ResolvableFunction | string {
  const name = `${reference.functionContext}.${reference.functionName}`;
  const matches = functions.filter(
    item =>
      item.functionName === reference.functionName &&
      item.functionContext === reference.functionContext
  );
  const callable = matches.filter(item => item.functionType !== 'client');
  const usable = callable.filter(
    item => (item.referenceScope ?? 'environment') === 'environment'
  );
  if (usable.length === 1) {
    return usable[0];
  }
  if (usable.length > 1) {
    return `Tool function ${name} is ambiguous across API and server functions in this environment`;
  }
  if (callable.length > 0) {
    return `Tool function ${name} is shared from another environment or tenant; MCP servers can only call API or server functions in their own environment`;
  }
  return matches.length > 0
    ? `Tool function ${name} is a client function, which MCP servers cannot call; use an API or server function in this environment`
    : `Tool function ${name} was not found among API or server functions in this environment`;
}

function findVariable(
  reference: AiVariableReference,
  variables: ResolvableVariable[]
): ResolvableVariable | string {
  const variable = variables.find(
    item =>
      item.variableName === reference.variableName &&
      item.variableContext === reference.variableContext
  );
  return (
    variable ??
    `Variable ${reference.variableContext}.${reference.variableName} was not found in the project namespace`
  );
}

/**
 * Replace portable tool and OAuth-secret references with the IDs the API
 * expects. Returns a reason string when any reference cannot be resolved.
 */
export function resolveMcpServerPayload(
  server: McpServerFile,
  functions: ResolvableFunction[],
  variables: ResolvableVariable[]
): Record<string, unknown> | string {
  const { toolFunctions, oauthClientSecretVariable, ...content } =
    server.content;
  const payload: Record<string, unknown> = { ...content };

  if (oauthClientSecretVariable === null) {
    payload.oauthClientSecretVariableId = null;
  } else if (oauthClientSecretVariable) {
    const variable = findVariable(oauthClientSecretVariable, variables);
    if (typeof variable === 'string') {
      return variable;
    }
    payload.oauthClientSecretVariableId = variable.id;
  }

  if (toolFunctions !== undefined) {
    const resolvedTools: Record<string, unknown>[] = [];
    for (const tool of toolFunctions) {
      const func = findFunction(tool, functions);
      if (typeof func === 'string') {
        return func;
      }
      const resolvedTool: Record<string, unknown> = { id: func.id };
      if (tool.argumentConfig !== undefined) {
        const resolvedArguments: Record<string, unknown>[] = [];
        for (const config of tool.argumentConfig) {
          if (config.source !== 'variable') {
            resolvedArguments.push({ ...config });
            continue;
          }
          const { variableName, variableContext, ...argument } = config;
          if (!variableName || !variableContext) {
            return `Variable argument ${config.key} requires variableName and variableContext`;
          }
          const variable = findVariable(
            { variableName, variableContext },
            variables
          );
          if (typeof variable === 'string') {
            return variable;
          }
          resolvedArguments.push({ ...argument, variableId: variable.id });
        }
        resolvedTool.argumentConfig = resolvedArguments;
      }
      if (tool.widget !== undefined) {
        // Widget settings bind a key the tool's widget reads to a Vari.
        const widget: Record<string, unknown> = {
          enabled: tool.widget.enabled,
        };
        if (tool.widget.settings !== undefined) {
          const settings: Record<string, unknown>[] = [];
          for (const setting of tool.widget.settings) {
            const variable = findVariable(setting.variable, variables);
            if (typeof variable === 'string') {
              return `Widget setting ${setting.key}: ${variable}`;
            }
            settings.push({ key: setting.key, variableId: variable.id });
          }
          widget.settings = settings;
        }
        resolvedTool.widget = widget;
      }
      resolvedTools.push(resolvedTool);
    }
    payload.toolFunctions = resolvedTools;
  }

  return payload;
}

/** Decide how one local MCP server artefact maps onto the target environment. */
export function planMcpServer(
  server: McpServerFile,
  existing: McpServerRecord[],
  functions: ResolvableFunction[],
  variables: ResolvableVariable[]
): McpServerPlan {
  const payload = resolveMcpServerPayload(server, functions, variables);
  if (typeof payload === 'string') {
    return { action: 'failed', reason: payload };
  }

  const matches = existing.filter(item => item.name === server.content.name);
  if (matches.length === 0) {
    return { action: 'create', payload };
  }
  if (matches.length > 1) {
    return {
      action: 'failed',
      reason: `${matches.length} MCP servers named "${server.content.name}" exist in the target environment; rename or remove the duplicates before syncing`,
    };
  }

  const remote = matches[0];
  if (typeof remote.id !== 'string' || !remote.id) {
    return { action: 'failed', reason: 'Existing MCP server has no ID' };
  }
  const changes = { ...buildChangedFieldsPayload(payload, remote).payload };
  // Servers created with the legacy toolFunctionIds field keep those tools
  // callable alongside toolFunctions, so syncing the tool list clears them.
  if (
    'toolFunctions' in payload &&
    Array.isArray(remote.toolFunctionIds) &&
    remote.toolFunctionIds.length > 0
  ) {
    changes.toolFunctionIds = [];
  }
  if (Object.keys(changes).length === 0) {
    return { action: 'noop', remote };
  }
  return { action: 'update', id: remote.id, payload: changes, remote };
}

function toResolvableFunctions(items: any[]): ResolvableFunction[] {
  return items.flatMap(item =>
    typeof item.id === 'string' &&
    typeof item.name === 'string' &&
    typeof item.context === 'string'
      ? [
          {
            id: item.id,
            functionName: item.name,
            functionContext: item.context,
            ...(typeof item.functionType === 'string'
              ? { functionType: item.functionType }
              : {}),
            ...(typeof item.referenceScope === 'string'
              ? { referenceScope: item.referenceScope }
              : {}),
          },
        ]
      : []
  );
}

function toResolvableVariables(items: any[]): ResolvableVariable[] {
  return items.flatMap(item =>
    typeof item.id === 'string' &&
    typeof item.name === 'string' &&
    typeof item.context === 'string'
      ? [
          {
            id: item.id,
            variableName: item.name,
            variableContext: item.context,
          },
        ]
      : []
  );
}

/**
 * Return a server's MCP URL. Only `GET /mcp-servers/{id}` includes `mcpUrl`;
 * list items and create or update responses omit it, so a record without one is
 * looked up by ID. A failed lookup returns undefined rather than failing sync.
 */
export async function fetchMcpUrl(
  client: PolyApiClient,
  record: unknown
): Promise<string | undefined> {
  const server = record as McpServerRecord | undefined;
  if (typeof server?.mcpUrl === 'string' && server.mcpUrl) {
    return server.mcpUrl;
  }
  if (typeof server?.id !== 'string' || !server.id) return undefined;
  try {
    const { data, error } = await getMcpClient(client).GET(
      '/mcp-servers/{id}',
      { params: { path: { id: server.id } } }
    );
    const url = error
      ? undefined
      : (data as McpServerRecord | undefined)?.mcpUrl;
    return typeof url === 'string' && url ? url : undefined;
  } catch (error) {
    log.debug({ error, id: server.id }, 'Could not fetch the MCP server URL');
    return undefined;
  }
}

async function logMcpUrl(client: PolyApiClient, record: unknown) {
  const url = await fetchMcpUrl(client, record);
  if (url) log.info(chalk.gray(`    MCP URL: ${url}`));
}

/** Write one server; resolves to the written record, or null on failure. */
async function writeMcpServer(
  client: PolyApiClient,
  server: McpServerFile,
  plan: Extract<McpServerPlan, { action: 'create' | 'update' }>
): Promise<McpServerRecord | null> {
  const isCreate = plan.action === 'create';
  if (
    !validateEndpointPayload(
      isCreate ? 'CreateMCPServerDto' : 'UpdateMCPServerDto',
      plan.payload,
      {
        artifactType: 'MCP Server',
        artifactName: server.content.name,
        filePath: server.filePath,
      }
    )
  ) {
    return null;
  }

  try {
    const { data, error, response } = isCreate
      ? await getMcpClient(client).POST('/mcp-servers', { body: plan.payload })
      : await getMcpClient(client).PATCH('/mcp-servers/{id}', {
          params: { path: { id: plan.id } },
          body: plan.payload,
        });
    if (error) {
      log.error(
        { name: server.content.name, status: response?.status, error },
        `Failed to ${isCreate ? 'create' : 'update'} MCP server`
      );
      return null;
    }
    // An update targets the planned server, whatever its response holds.
    return {
      ...((data ?? {}) as McpServerRecord),
      ...(isCreate ? {} : { id: plan.id }),
    };
  } catch (error) {
    log.error(
      { error, name: server.content.name },
      `Error ${isCreate ? 'creating' : 'updating'} MCP server`
    );
    return null;
  }
}

/**
 * Create or update local MCP server artefacts. MCP servers carry no namespace
 * context, so Flow never reports or deletes remote servers as orphans: it
 * cannot tell which servers in the environment belong to this project.
 */
export async function syncMcpServers(
  client: PolyApiClient,
  summary: ArtifactSummary,
  skipInvalid: boolean = false,
  options: {
    dryRun?: boolean;
    discoveryOptions?: WalkDirOptions;
    environmentId?: string;
  } = {}
): Promise<void> {
  const files = findMcpServerFiles(options.discoveryOptions);

  log.info(chalk.cyan(createHeader('MCP SERVERS')));
  if (files.length === 0) {
    log.info(
      chalk.gray(
        'No MCP server files found in src/**/artefacts/mcp-servers/ (legacy src/**/artifacts/mcp-servers/ is also supported)'
      )
    );
    return;
  }
  log.info(chalk.gray(`Found ${files.length} local MCP server file(s)`));

  const existing = await getExistingMcpServers(client, options.environmentId);
  if (!existing) {
    summary.failed += files.length;
    return;
  }
  log.info(
    chalk.gray(
      `Fetched ${existing.length} MCP server(s) from the target environment`
    )
  );
  log.info(
    chalk.gray(
      'MCP servers have no namespace context: Flow matches them by exact name and never reports or deletes remote MCP servers as orphans'
    )
  );

  const namespaces = getRequiredNamespaces();
  const [referenceableFunctions, apiVariables] = await Promise.all([
    getReferenceableFunctions(client),
    getExistingVariables(client),
  ]);
  const functions = toResolvableFunctions(referenceableFunctions);
  const variables = toResolvableVariables(
    apiVariables.filter(variable =>
      matchesAnyRequiredNamespace(variable.context)
    )
  );
  log.info(
    chalk.gray(
      `Resolved ${functions.length} accessible tool function(s) and ${variables.length} variable(s) in namespace(s) "${namespaces.join(', ')}"`
    )
  );

  const nameCounts = new Map<string, number>();
  for (const file of files) {
    const name = file.content?.name;
    if (typeof name === 'string') {
      nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
    }
  }

  log.info(chalk.blue('Comparing local MCP server payloads with API...'));
  for (const file of files) {
    const name = file.content?.name ?? file.fileName;
    log.info(chalk.dim(`  → ${name}`));

    if (!validateMcpServerArtifact(file.content, file.filePath, skipInvalid)) {
      log.info(chalk.red('    [FAIL] Validation failed'));
      summary.failed++;
      continue;
    }
    if ((nameCounts.get(file.content.name) ?? 0) > 1) {
      log.error(
        { name: file.content.name },
        'Several local MCP server artefacts use this name; each needs a unique name in the target environment'
      );
      log.info(chalk.red('    [FAIL] Duplicate local name'));
      summary.failed++;
      continue;
    }
    if (file.content.isPublic === true) {
      log.info(
        warningColor(
          "    [WARN] isPublic is true: anyone with this server's URL can call its tools without signing in"
        )
      );
    }

    const plan = planMcpServer(file, existing, functions, variables);
    if (plan.action === 'failed') {
      log.error({ name: file.content.name }, plan.reason);
      log.info(chalk.red('    [FAIL] Failed'));
      summary.failed++;
      continue;
    }
    if (plan.action === 'noop') {
      logPushDetail(log, 'Compared fields match the target.');
      log.info(chalk.gray('    [SKIP] Unchanged'));
      await logMcpUrl(client, plan.remote);
      summary.skipped++;
      continue;
    }
    if (plan.action === 'create') {
      logPushDetail(
        log,
        'No MCP server with the local name exists in the target.'
      );
    } else {
      logChangedFields(log, Object.keys(plan.payload));
    }
    if (options.dryRun) {
      log.info(
        chalk.blue(
          `    [PLAN] ${plan.action === 'create' ? 'Create' : 'Update'}`
        )
      );
      if (plan.action === 'update') await logMcpUrl(client, plan.remote);
      summary.planned++;
      continue;
    }
    const written = await writeMcpServer(client, file, plan);
    if (written) {
      log.info(
        chalk.green(
          `    [OK] ${plan.action === 'create' ? 'Created' : 'Updated'}`
        )
      );
      await logMcpUrl(client, written);
      if (plan.action === 'create') summary.created++;
      else summary.updated++;
    } else {
      log.info(chalk.red('    [FAIL] Failed'));
      summary.failed++;
    }
    await sleep(500);
  }
}
