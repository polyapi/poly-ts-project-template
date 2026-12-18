import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test, { type TestContext } from 'node:test';
import { compileFunction } from 'node:vm';
import createClient from 'openapi-fetch';
import { symbols } from 'pino';
import * as transpiler from 'polyapi/build/transpiler';
import {
  executePushDynamicPlan,
  type PushDynamicArgs,
  type PushDynamicContext,
  planPushDynamic,
} from '../commands/pushDynamic';
import type { paths } from '../sdk/schema';
import { createSummary } from '../types/summary';
import * as apiClient from '../utils/apiClient';
import * as deploymentConfig from '../utils/deploymentConfig';
import { logger } from '../utils/logger';
import * as pushDiagnostics from '../utils/pushDiagnostics';
import { getServerFunctionDeploymentPlan } from '../utils/serverFunctionDeployment';
import {
  ValidationFailedError,
  validateFunctionArtifact,
} from '../utils/validation';
import * as functions from './functions';
import { addFunction, findFunctionFiles, syncFunctions } from './functions';

const functionId = '12345678-1234-1234-1234-123456789abc';
const functionKey = 'example.database.adapter';
const adapterSource = (settings = '') => `export const polyConfig = {
  name: 'adapter', context: 'example.database', description: 'Database adapter',
  ${settings}
};
export default async function adapter(): Promise<number> { return 1; }
`;
const source = adapterSource();
const continuousSource = (callable: boolean) =>
  adapterSource(
    `executionMode: 'continuous', continuousInvocation: ${callable},`
  );

function captureMessages(t: TestContext) {
  const messages: string[] = [];
  const stream = (logger as unknown as Record<symbol, NodeJS.WritableStream>)[
    symbols.streamSym
  ];
  t.mock.method(stream, 'write', (chunk: string) => {
    messages.push(JSON.parse(chunk).msg);
    return true;
  });
  return messages;
}

function fixture(t: TestContext, localSource = source) {
  const root = realpathSync(
    mkdtempSync(path.join(tmpdir(), 'flow-deployment-'))
  );
  const cwd = process.cwd();
  const previousEnv = { ...process.env };
  const projectRoot = path.join(root, 'workflows');
  const serverDir = path.join(projectRoot, 'src/database/server');
  mkdirSync(serverDir, { recursive: true });
  writeFileSync(
    path.join(root, 'pnpm-workspace.yaml'),
    'packages: [workflows]\n'
  );
  writeFileSync(
    path.join(projectRoot, 'package.json'),
    JSON.stringify({ dependencies: { polyapi: '0.27.8' } })
  );
  writeFileSync(path.join(serverDir, 'adapter.ts'), localSource);
  process.chdir(projectRoot);
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('POLY_DEPLOY_') || key === 'POLYAPI_NAMESPACES')
      delete process.env[key];
  }
  Object.assign(process.env, {
    POLYAPI_NAMESPACE: 'example',
    BASE_URL: 'https://polyapi.test',
    API_KEY: 'synthetic-api-key',
    ENVPATH: 'dev.env',
    CONFIG_ENV_PATH_PRIORITY: 'true',
    POLY_DEPLOY_SERVER_FUNCTION_IMAGES: `${functionKey}:db2-runtime:v2`,
    POLY_DEPLOY_SERVER_FUNCTION_SCRIPT: `${functionKey}:bash scripts/post.sh <id>`,
  });
  t.after(() => {
    process.chdir(cwd);
    for (const key of Object.keys(process.env)) {
      if (!(key in previousEnv)) delete process.env[key];
    }
    Object.assign(process.env, previousEnv);
    rmSync(root, { recursive: true, force: true });
  });
  t.mock.method(
    deploymentConfig,
    'getProductionExecutionApiKeyOverride',
    () => undefined
  );
  t.mock.method(apiClient, 'sleep', async () => {});
  t.mock.method(transpiler, 'getDependencies', async () => [{}, {}]);
  t.mock.method(transpiler, 'getTSBaseUrl', () => projectRoot);

  const calls: Array<{
    command: string;
    args: string[];
    options: childProcess.SpawnOptions;
  }> = [];
  const outcomes = {
    deployCode: 0,
    hookCode: 0,
    output: `Function ID: ${functionId}\n`,
    ignoreExecutionSettings: false,
    readbackStatus: 200,
  };
  t.mock.method(
    childProcess,
    'spawn',
    (command: string, args: string[], options: childProcess.SpawnOptions) => {
      calls.push({ command, args, options });
      const child = new childProcess.ChildProcess();
      child.stdout = new PassThrough();
      child.stderr = new PassThrough();
      process.nextTick(() => {
        const hook = args[0] === '-c';
        if (!hook) {
          if (
            outcomes.deployCode === 0 &&
            outcomes.output.includes('Function ID:') &&
            !outcomes.ignoreExecutionSettings
          ) {
            const modeIndex = args.indexOf('--execution-mode');
            const invocationIndex = args.indexOf('--continuous-invocation');
            if (modeIndex !== -1) remote.executionMode = args[modeIndex + 1];
            if (invocationIndex !== -1)
              remote.continuousInvocation =
                args[invocationIndex + 1] === 'true';
          }
          child.stdout?.emit('data', outcomes.output);
        }
        child.emit(
          'close',
          hook ? outcomes.hookCode : outcomes.deployCode,
          null
        );
      });
      return child;
    }
  );
  const remote = {
    id: functionId,
    context: 'example.database',
    name: 'adapter',
    description: 'Database adapter',
    code: localSource,
    visibility: 'ENVIRONMENT',
    externalDependencies: {},
    image: 'db2-runtime:v1',
    executionMode: undefined as string | undefined,
    continuousInvocation: undefined as boolean | undefined,
  };
  let deployed = true;
  const listStatus = { server: 200, client: 200 };
  const patches: unknown[] = [];
  const client = createClient<paths>({
    baseUrl: 'https://polyapi.test',
    fetch: async request => {
      const pathname = new URL(request.url).pathname;
      if (
        request.method === 'PATCH' &&
        pathname === `/functions/server/${functionId}`
      ) {
        patches.push(await request.json());
        return Response.json(remote);
      }
      assert.equal(request.method, 'GET');
      if (pathname === '/functions/server')
        return Response.json(deployed ? [remote] : [], {
          status: listStatus.server,
        });
      if (pathname === '/functions/client')
        return Response.json([], { status: listStatus.client });
      if (pathname === `/functions/server/${functionId}`)
        return Response.json(remote, {
          status: calls.length ? outcomes.readbackStatus : 200,
        });
      throw new Error(`Unexpected request: ${pathname}`);
    },
  });
  const args: PushDynamicArgs = {
    dryRun: false,
    seeds: [],
    scopePaths: [],
    seedFrom: 'remote',
    skipUnchangedCfx: false,
    throughSfx: false,
    json: false,
    yes: true,
    maxLeaves: 10,
    skipGenerate: true,
    hubs: false,
    experimentalWildcards: false,
    skipValidationAcknowledged: false,
    verbose: false,
  };
  const context: PushDynamicContext = {
    client,
    projectRoot,
    workspaceRoot: root,
    invocationCwd: root,
    productionSensitive: false,
    envDisplayPath: 'dev.env',
    currentBranch: 'develop',
    confirm: async () => 'y',
    syncsOtherArtefacts: false,
    deletesOrphans: false,
  };
  return {
    root,
    projectRoot,
    calls,
    patches,
    outcomes,
    listStatus,
    remote,
    client,
    args,
    context,
    file: findFunctionFiles()[0],
    setDeployed: (value: boolean) => {
      deployed = value;
    },
  };
}

test('server add forwards image and runs hook with verified connection and absolute ENVPATH', async t => {
  const f = fixture(t);
  assert.equal(await addFunction(f.client, f.file), 'deployed');
  assert.equal(f.calls.length, 2);
  const [deploy, hook] = f.calls;
  assert.equal(
    deploy.args[deploy.args.indexOf('--image') + 1],
    'db2-runtime:v2'
  );
  assert.equal(hook.options.cwd, f.root);
  assert.equal(hook.options.env?.FUNCTION_ID, functionId);
  assert.equal(hook.options.env?.SERVICE_NAME, `function-${functionId}`);
  assert.equal(hook.options.env?.ENVPATH, path.join(f.projectRoot, 'dev.env'));
  assert.equal(hook.options.env?.POLY_API_BASE_URL, 'https://polyapi.test');
  assert.equal(hook.options.env?.POLY_API_KEY, 'synthetic-api-key');
  assert.equal(hook.options.env?.CONFIG_ENV_PATH_PRIORITY, undefined);
  assert.ok(hook.args[1].endsWith(functionId));
});

test('client add ignores image and script mappings', async t => {
  const f = fixture(t);
  assert.equal(
    await addFunction(f.client, { ...f.file, type: 'client' }),
    'deployed'
  );
  assert.equal(f.calls.length, 1);
  assert.ok(!f.calls[0].args.includes('--image'));
});

test('deployments without hooks do not require a function ID in SDK output', async t => {
  const f = fixture(t);
  delete process.env.POLY_DEPLOY_SERVER_FUNCTION_SCRIPT;
  f.outcomes.output = 'Success\n';
  assert.equal(await addFunction(f.client, f.file), 'deployed');
  assert.equal(f.calls.length, 1);
  assert.ok(!f.calls[0].args.includes('--execution-mode'));
  assert.ok(!f.calls[0].args.includes('--continuous-invocation'));
});

test('both pushes agree on mode drift, inherited settings and forced redeploys', async t => {
  const cases = [
    {
      settings: "executionMode: 'subprocess',",
      saved: 'request',
      mode: 'subprocess',
    },
    {
      settings: "executionMode: 'request',",
      saved: 'subprocess',
      mode: 'request',
    },
    { settings: '', saved: 'subprocess', mode: undefined },
    {
      settings: 'continuousInvocation: false,',
      saved: 'subprocess',
      mode: undefined,
    },
    {
      settings: 'continuousInvocation: false, serverSideAsync: true,',
      saved: 'subprocess',
      mode: 'subprocess',
      patch: { serverSideAsync: true },
    },
    {
      settings: 'continuousInvocation: false, containerConcurrency: null,',
      saved: 'request',
      mode: 'request',
      patch: { containerConcurrency: null },
    },
  ];
  for (const { settings, saved, mode, patch } of cases) {
    await t.test(
      `${saved} with ${settings || 'no execution settings'}`,
      async t => {
        const f = fixture(t, adapterSource(settings));
        const messages = captureMessages(t);
        f.remote.image = 'db2-runtime:v2';
        f.remote.executionMode = saved;
        f.remote.continuousInvocation = false;
        const force = !settings.includes('executionMode');
        const invocation = settings.includes('continuousInvocation');
        const sync = async (dryRun: boolean, forced: boolean) => {
          const summary = createSummary().functions;
          await syncFunctions(f.client, summary, [], false, false, {
            detectOrphans: false,
            dryRun,
            force: forced,
          });
          return summary;
        };
        const plan = async (args: PushDynamicArgs) => {
          const result = await planPushDynamic(args, f.context, {
            detectOrphans: false,
          });
          if (result.kind !== 'plan') throw new Error('Expected plan');
          return result.plan;
        };
        const args = force ? { ...f.args, seeds: [functionKey] } : f.args;
        assert.equal((await sync(true, force)).planned, 1);
        const preview = await plan({ ...args, dryRun: true });
        assert.deepEqual(preview.order, [functionKey]);
        assert.deepEqual(
          messages
            .filter(message => /execution mode:/i.test(message))
            .map(message => message.trim()),
          mode
            ? [`[PLAN] Execution mode: ${mode}`, `execution mode: ${mode}`]
            : []
        );
        assert.deepEqual(
          messages
            .filter(message => /continuous invocation:/i.test(message))
            .map(message => message.trim()),
          invocation
            ? [
                '[PLAN] Continuous invocation: false',
                'continuous invocation: false',
              ]
            : []
        );
        if (!force)
          assert.match(preview.seeds[0].detail, /execution settings differ/);
        assert.equal(f.calls.length, 0);
        assert.deepEqual(f.patches, []);

        assert.equal((await sync(false, force)).updated, 1);
        f.remote.executionMode = saved;
        const summary = createSummary().functions;
        await executePushDynamicPlan(
          await plan(args),
          args,
          f.context,
          summary,
          [],
          false
        );
        assert.equal(summary.updated, 1);
        assert.equal(f.calls.length, 4);
        for (const deploy of [f.calls[0], f.calls[2]]) {
          assert.equal(deploy.options.cwd, f.projectRoot);
          assert.deepEqual(deploy.args.slice(deploy.args.indexOf('exec')), [
            'exec',
            'poly',
            'function',
            'add',
            'adapter',
            f.file.tsFilePath,
            '--context',
            'example.database',
            '--description',
            'Database adapter',
            '--server',
            ...(mode ? ['--execution-mode', mode] : []),
            ...(invocation ? ['--continuous-invocation', 'false'] : []),
            '--image',
            'db2-runtime:v2',
          ]);
        }
        assert.deepEqual(f.patches, patch ? [patch, patch] : []);
        assert.equal(f.remote.executionMode, mode ?? saved);
        if (!patch) {
          assert.equal((await sync(true, false)).skipped, 1);
          assert.deepEqual((await plan(f.args)).order, []);
        }
      }
    );
  }
});

test('normal push redeploys when only execution mode differs', async t => {
  const f = fixture(t, continuousSource(false));
  f.remote.image = 'db2-runtime:v2';
  const previousLevel = logger.level;
  logger.level = 'debug';
  t.after(() => {
    logger.level = previousLevel;
  });
  const messages: string[] = [];
  t.mock.method(
    pushDiagnostics,
    'logPushDetail',
    (_log: unknown, message: string) => {
      messages.push(message);
    }
  );
  const comparison = t.mock.method(pushDiagnostics, 'logPushComparison');
  const run = async (dryRun: boolean) => {
    const summary = createSummary().functions;
    await syncFunctions(f.client, summary, [], false, false, {
      detectOrphans: false,
      dryRun,
    });
    return summary;
  };

  assert.equal((await run(true)).planned, 1);
  assert.equal(f.calls.length, 0);
  assert.ok(
    messages.includes(
      'Server function execution settings differ from the target.'
    )
  );
  assert.equal(comparison.mock.callCount(), 0);
  assert.equal((await run(false)).updated, 1);
  const [deploy] = f.calls;
  const firstFlag = deploy.args.indexOf('--server');
  assert.deepEqual(deploy.args.slice(firstFlag, firstFlag + 5), [
    '--server',
    '--execution-mode',
    'continuous',
    '--continuous-invocation',
    'false',
  ]);

  f.remote.executionMode = 'continuous';
  assert.equal((await run(true)).skipped, 1);
  assert.ok(
    messages.includes('Function payload and settings match the target.')
  );
  f.remote.continuousInvocation = true;
  assert.equal((await run(true)).planned, 1);
  assert.equal(
    messages.filter(
      message =>
        message === 'Server function execution settings differ from the target.'
    ).length,
    3
  );
});

test('explicit request settings match legacy readbacks without runtime fields', async t => {
  const f = fixture(
    t,
    adapterSource("executionMode: 'request', continuousInvocation: false,")
  );
  f.remote.image = 'db2-runtime:v2';
  const summary = createSummary().functions;
  await syncFunctions(f.client, summary, [], false, false, {
    detectOrphans: false,
    dryRun: true,
  });
  assert.equal(summary.skipped, 1);
  assert.equal(f.calls.length, 0);
});

test('both push modes reject incompatible request settings before deployment', async t => {
  const cases: Array<{
    name: string;
    settings: string;
    deployedMode?: string;
    field?: string;
    listFailure?: 'server' | 'client';
  }> = [
    {
      name: 'unknown saved mode cannot be bound for concurrency',
      deployedMode: 'future',
      settings: 'continuousInvocation: false, containerConcurrency: 2,',
      field: '/executionMode',
    },
    {
      name: 'explicit continuous mode with a numeric override',
      settings: "executionMode: 'continuous', containerConcurrency: 4,",
      deployedMode: undefined,
    },
    {
      name: 'explicit continuous mode with a null override',
      settings: "executionMode: 'continuous', containerConcurrency: null,",
      deployedMode: undefined,
    },
    {
      name: 'continuous mode inherited from the existing function',
      settings: 'containerConcurrency: 4,',
      deployedMode: 'continuous',
    },
    {
      name: 'background execution with inherited continuous mode',
      settings: 'continuousInvocation: false, serverSideAsync: true,',
      deployedMode: 'continuous',
      field: '/serverSideAsync',
    },
    {
      name: 'client listing fails but the continuous server mode is known',
      settings: 'continuousInvocation: false, containerConcurrency: null,',
      deployedMode: 'continuous',
      listFailure: 'client',
    },
    {
      name: 'server listing fails and concurrency needs the deployed mode',
      settings: 'continuousInvocation: false, containerConcurrency: null,',
      deployedMode: 'continuous',
      listFailure: 'server',
      field: '/executionMode',
    },
    {
      name: 'server listing fails and background execution needs the deployed mode',
      settings: 'continuousInvocation: false, serverSideAsync: true,',
      deployedMode: 'continuous',
      listFailure: 'server',
      field: '/executionMode',
    },
  ];

  for (const {
    name,
    settings,
    deployedMode,
    field = '/containerConcurrency',
    listFailure,
  } of cases) {
    await t.test(name, async t => {
      const f = fixture(t, adapterSource(settings));
      f.setDeployed(deployedMode !== undefined);
      f.remote.executionMode = deployedMode;
      if (listFailure) f.listStatus[listFailure] = 429;
      const dynamicArgs: PushDynamicArgs = listFailure
        ? { ...f.args, seedFrom: 'none', seeds: [functionKey] }
        : f.args;
      await assert.rejects(
        syncFunctions(f.client, createSummary().functions, [], false, false, {
          detectOrphans: false,
        }),
        (error: unknown) =>
          error instanceof ValidationFailedError &&
          error.errors.some(issue => issue.path === field)
      );
      assert.deepEqual(
        await planPushDynamic(dynamicArgs, f.context, { detectOrphans: false }),
        { kind: 'exit', exitCode: 1 }
      );
      assert.equal(f.calls.length, 0);
    });
  }
});

test('both pushes can plan request-only settings for an explicit request function when server listing fails', async t => {
  const f = fixture(
    t,
    adapterSource(
      "executionMode: 'request', continuousInvocation: false, containerConcurrency: null,"
    )
  );
  f.listStatus.server = 429;
  const summary = createSummary().functions;
  await syncFunctions(f.client, summary, [], false, false, {
    detectOrphans: false,
    dryRun: true,
  });
  assert.equal(summary.planned, 1);

  const plan = await planPushDynamic(
    { ...f.args, dryRun: true, seedFrom: 'none', seeds: [functionKey] },
    f.context,
    { detectOrphans: false }
  );
  assert.equal(plan.kind, 'plan');
  if (plan.kind === 'plan') assert.deepEqual(plan.plan.order, [functionKey]);
  assert.equal(f.calls.length, 0);
});

test('both push modes require continuous execution for callable-only settings', async t => {
  const cases: Array<{
    name: string;
    deployedMode?: string;
    absent?: boolean;
    listFailure?: 'server' | 'client';
    explicitContinuous?: boolean;
    invalidField?: string;
  }> = [
    {
      name: 'existing subprocess function',
      deployedMode: 'subprocess',
      invalidField: '/continuousInvocation',
    },
    {
      name: 'existing request function',
      deployedMode: 'request',
      invalidField: '/continuousInvocation',
    },
    {
      name: 'existing function with legacy defaults',
      invalidField: '/continuousInvocation',
    },
    {
      name: 'new function defaults to request',
      absent: true,
      invalidField: '/continuousInvocation',
    },
    {
      name: 'request function even when the client list is unavailable',
      deployedMode: 'request',
      listFailure: 'client',
      invalidField: '/continuousInvocation',
    },
    {
      name: 'server list unavailable',
      deployedMode: 'continuous',
      listFailure: 'server',
      invalidField: '/executionMode',
    },
    { name: 'inherited continuous mode', deployedMode: 'continuous' },
    {
      name: 'inherited continuous mode with unavailable client list',
      deployedMode: 'continuous',
      listFailure: 'client',
    },
    {
      name: 'explicit continuous mode with unavailable server list',
      listFailure: 'server',
      explicitContinuous: true,
    },
  ];

  for (const scenario of cases) {
    await t.test(scenario.name, async t => {
      const f = fixture(
        t,
        scenario.explicitContinuous
          ? continuousSource(true)
          : adapterSource('continuousInvocation: true,')
      );
      f.setDeployed(!scenario.absent);
      f.remote.executionMode = scenario.deployedMode;
      f.remote.image = 'db2-runtime:v2';
      if (scenario.listFailure) f.listStatus[scenario.listFailure] = 429;
      // Source-only validation cannot know whether the target is continuous.
      assert.equal(validateFunctionArtifact(f.file), true);
      const args: PushDynamicArgs = scenario.listFailure
        ? { ...f.args, seedFrom: 'none', seeds: [functionKey] }
        : f.args;
      const sync = async (dryRun: boolean) => {
        const summary = createSummary().functions;
        await syncFunctions(f.client, summary, [], false, false, {
          detectOrphans: false,
          dryRun,
        });
        return summary;
      };
      if (scenario.invalidField) {
        for (const dryRun of [true, false]) {
          await assert.rejects(
            sync(dryRun),
            (error: unknown) =>
              error instanceof ValidationFailedError &&
              error.errors.some(issue => issue.path === scenario.invalidField)
          );
        }
        assert.deepEqual(
          await planPushDynamic(args, f.context, { detectOrphans: false }),
          { kind: 'exit', exitCode: 1 }
        );
      } else {
        assert.equal((await sync(true)).planned, 1);
        const result = await planPushDynamic(args, f.context, {
          detectOrphans: false,
        });
        if (result.kind !== 'plan') throw new Error('Expected plan');
        assert.deepEqual(result.plan.order, [functionKey]);
      }
      assert.equal(f.calls.length, 0);
    });
  }
});

test('dynamic push binds the validated request mode in the SDK deployment', async t => {
  const f = fixture(
    t,
    adapterSource('continuousInvocation: false, containerConcurrency: null,')
  );
  f.remote.executionMode = 'request';
  const args: PushDynamicArgs = {
    ...f.args,
    seedFrom: 'none',
    seeds: [functionKey],
  };
  const result = await planPushDynamic(args, f.context, {
    detectOrphans: false,
  });
  if (result.kind !== 'plan') throw new Error('Expected plan');
  assert.equal(result.plan.deploymentModes.get(functionKey), 'request');

  // The gateway rejects an explicit request deployment after the mode changes.
  f.remote.executionMode = 'continuous';
  f.outcomes.deployCode = 1;
  f.outcomes.output =
    'ERROR: Stop the continuous lifecycle before changing execution mode.';
  const summary = createSummary().functions;
  await executePushDynamicPlan(
    result.plan,
    args,
    f.context,
    summary,
    [],
    false
  );
  assert.equal(summary.failed, 1);
  assert.equal(f.calls.length, 1);
  const { args: sdkArgs } = f.calls[0];
  const firstFlag = sdkArgs.indexOf('--server');
  assert.deepEqual(sdkArgs.slice(firstFlag, firstFlag + 5), [
    '--server',
    '--execution-mode',
    'request',
    '--continuous-invocation',
    'false',
  ]);
});

test('dynamic push keeps the verified subprocess mode after a concurrent change', async t => {
  const f = fixture(
    t,
    adapterSource('continuousInvocation: false, containerConcurrency: null,')
  );
  f.remote.executionMode = 'subprocess';
  f.listStatus.client = 429;
  const args: PushDynamicArgs = {
    ...f.args,
    seedFrom: 'none',
    seeds: [functionKey],
  };
  const result = await planPushDynamic(args, f.context, {
    detectOrphans: false,
  });
  if (result.kind !== 'plan') throw new Error('Expected plan');
  assert.equal(result.plan.deploymentModes.get(functionKey), 'subprocess');
  assert.equal(
    result.plan.filesByKey.get(functionKey)?.metadata.executionMode,
    undefined
  );
  f.remote.executionMode = 'request';
  f.remote.continuousInvocation = false;
  f.outcomes.ignoreExecutionSettings = true;
  await assert.rejects(
    executePushDynamicPlan(
      result.plan,
      args,
      f.context,
      createSummary().functions,
      [],
      false
    ),
    /settings did not match/
  );
  assert.equal(f.calls.length, 1);
  const sdkArgs = f.calls[0].args;
  assert.equal(sdkArgs[sdkArgs.indexOf('--execution-mode') + 1], 'subprocess');
  assert.deepEqual(f.patches, []);
});

test('an SDK that rejects execution flags fails without a second deployment attempt', async t => {
  const f = fixture(t, continuousSource(false));
  f.outcomes.deployCode = 1;
  f.outcomes.output =
    'Unknown arguments: execution-mode, continuous-invocation';
  assert.equal(await addFunction(f.client, f.file), 'failed');
  assert.equal(f.calls.length, 1);
});

test('older SDKs reject subprocess once with a sanitized upgrade diagnostic', async t => {
  for (const error of [
    'Unknown argument: execution-mode',
    'Invalid values:\n  Argument: execution-mode, Given: "subprocess", Choices: "request", "continuous"',
  ]) {
    await t.test(error.split(':')[0], async t => {
      const f = fixture(t, adapterSource("executionMode: 'subprocess',"));
      const messages = captureMessages(t);
      f.outcomes.deployCode = 1;
      f.outcomes.output = `${error} synthetic-sensitive-output`;
      assert.equal(await addFunction(f.client, f.file), 'failed');
      assert.equal(f.calls.length, 1);
      assert.match(messages.join(' '), /SDK.*--execution-mode.*subprocess/);
      assert.doesNotMatch(messages.join(' '), /synthetic-sensitive-output/);
    });
  }
});

test('both pushes stop when the gateway does not persist execution settings', async t => {
  for (const mode of ['normal', 'dynamic']) {
    for (const [execution, hook] of [
      ['continuous', true],
      ['continuous', false],
      ['subprocess', true],
      ['subprocess', false],
    ] as const) {
      await t.test(
        `${mode}, ${execution}, hook ${hook ? 'configured' : 'absent'}`,
        async t => {
          const f = fixture(
            t,
            execution === 'continuous'
              ? continuousSource(false)
              : adapterSource(
                  "executionMode: 'subprocess', serverSideAsync: true,"
                )
          );
          writeFileSync(
            path.join(path.dirname(f.file.tsFilePath), 'zLater.ts'),
            source.replace(/adapter/g, 'zLater')
          );
          f.outcomes.ignoreExecutionSettings = true;
          if (!hook) delete process.env.POLY_DEPLOY_SERVER_FUNCTION_SCRIPT;
          const summary = createSummary().functions;
          const push = async () => {
            if (mode === 'normal') {
              return syncFunctions(f.client, summary, [], false, false, {
                detectOrphans: false,
              });
            }
            const result = await planPushDynamic(f.args, f.context, {
              detectOrphans: false,
            });
            if (result.kind !== 'plan') throw new Error('Expected plan');
            return executePushDynamicPlan(
              result.plan,
              f.args,
              f.context,
              summary,
              [],
              false
            );
          };
          await assert.rejects(push(), /could not verify execution settings/i);
          assert.equal(summary.updated, 0);
          assert.equal(summary.created, 0);
          assert.equal(f.calls.length, 1);
          assert.deepEqual(f.patches, []);
        }
      );
    }
  }
});

test('execution verification stops on uncertain or mismatched readback before hooks', async t => {
  const cases: Array<{
    name: string;
    configure: (f: ReturnType<typeof fixture>) => void;
    reason: RegExp;
  }> = [
    {
      name: 'missing SDK function ID',
      configure: f => {
        f.outcomes.output = 'Success\n';
      },
      reason: /did not return one valid Function ID/,
    },
    {
      name: 'unavailable post-deploy details',
      configure: f => {
        f.outcomes.readbackStatus = 503;
      },
      reason: /details were unavailable/,
    },
    {
      name: 'readback identity mismatch',
      configure: f => {
        f.remote.name = 'different';
      },
      reason: /identity did not match/,
    },
    {
      name: 'continuous mode but invocation was not changed',
      configure: f => {
        f.remote.executionMode = 'continuous';
        f.remote.continuousInvocation = true;
        f.outcomes.ignoreExecutionSettings = true;
      },
      reason: /settings did not match/,
    },
    {
      name: 'continuous mode but invocation is missing',
      configure: f => {
        f.remote.executionMode = 'continuous';
        f.outcomes.ignoreExecutionSettings = true;
      },
      reason: /settings did not match/,
    },
  ];
  for (const { name, configure, reason } of cases) {
    await t.test(name, async t => {
      const f = fixture(t, continuousSource(false));
      configure(f);
      await assert.rejects(addFunction(f.client, f.file), reason);
      assert.equal(f.calls.length, 1);
    });
  }
});

test('subprocess readback must verify identity, mode and explicit false before hooks', async t => {
  for (const scenario of [
    { name: 'wrong identity', remote: { context: 'other' } },
    { name: 'wrong mode', remote: { executionMode: 'continuous' } },
    { name: 'missing mode', remote: { executionMode: undefined } },
    { name: 'missing false', remote: { continuousInvocation: undefined } },
    {
      name: 'callable subprocess',
      remote: { continuousInvocation: true },
      omitInvocation: true,
    },
    { name: 'unavailable details', status: 503 },
  ]) {
    await t.test(scenario.name, async t => {
      const f = fixture(
        t,
        adapterSource(
          scenario.omitInvocation
            ? "executionMode: 'subprocess',"
            : "executionMode: 'subprocess', continuousInvocation: false,"
        )
      );
      Object.assign(
        f.remote,
        { executionMode: 'subprocess', continuousInvocation: false },
        scenario.remote
      );
      f.outcomes.ignoreExecutionSettings = true;
      f.outcomes.readbackStatus = scenario.status ?? 200;
      await assert.rejects(
        addFunction(f.client, f.file),
        /reconcile it before retrying/
      );
      assert.equal(f.calls.length, 1);
    });
  }
});

test('execution verification accepts legacy request defaults and verified inherited continuous mode', async t => {
  await t.test('request defaults', async t => {
    const f = fixture(
      t,
      adapterSource("executionMode: 'request', continuousInvocation: false,")
    );
    f.outcomes.ignoreExecutionSettings = true;
    assert.equal(await addFunction(f.client, f.file), 'deployed');
    assert.equal(f.calls.length, 2);
  });
  await t.test('callable inherited continuous mode', async t => {
    const f = fixture(t, adapterSource('continuousInvocation: true,'));
    f.remote.executionMode = 'continuous';
    assert.equal(await addFunction(f.client, f.file), 'deployed');
    assert.equal(f.calls.length, 2);
    assert.ok(!f.calls[0].args.includes('--execution-mode'));
  });
});

test('both push modes classify SDK failures before masking execution-key output', async t => {
  for (const mode of ['normal', 'dynamic']) {
    await t.test(mode, async t => {
      const f = fixture(
        t,
        adapterSource(
          "executionMode: 'continuous', continuousInvocation: false, executionApiKey: 'ERROR',"
        )
      );
      delete process.env.POLY_DEPLOY_SERVER_FUNCTION_SCRIPT;
      delete process.env.FLOW_EXECUTION_API_KEY;
      // The SDK may emit a semantic validation error and return normally.
      f.outcomes.deployCode = 0;
      f.outcomes.output = 'ERROR: Invalid execution API key';
      const summary = createSummary().functions;
      if (mode === 'normal') {
        await syncFunctions(f.client, summary, [], false, false, {
          detectOrphans: false,
        });
      } else {
        const result = await planPushDynamic(f.args, f.context, {
          detectOrphans: false,
        });
        if (result.kind !== 'plan') throw new Error('Expected plan');
        await executePushDynamicPlan(
          result.plan,
          f.args,
          f.context,
          summary,
          [],
          false
        );
      }
      assert.equal(summary.failed, 1);
      assert.equal(summary.updated, 0);
      assert.equal(f.calls.length, 1);
    });
  }
});

test('failed deployments and missing IDs never run hooks; hook failures fail the operation', async t => {
  const f = fixture(t);
  f.outcomes.deployCode = 1;
  assert.equal(await addFunction(f.client, f.file), 'failed');
  assert.equal(f.calls.length, 1);
  f.outcomes.deployCode = 0;
  f.outcomes.output = 'ERROR: request failed with status code 400';
  assert.equal(await addFunction(f.client, f.file), 'failed');
  assert.equal(f.calls.length, 2);
  f.outcomes.output = 'Generated SDK\n';
  assert.equal(await addFunction(f.client, f.file), 'failed');
  assert.equal(f.calls.length, 3);
  f.outcomes.output = `Function ID: ${functionId}\n`;
  f.outcomes.hookCode = 7;
  assert.equal(await addFunction(f.client, f.file), 'failed');
  assert.equal(f.calls.length, 5);
});

test('normal push detects image-only updates, skips matches, and never executes dry-run hooks', async t => {
  const f = fixture(t);
  const preview = createSummary();
  await syncFunctions(f.client, preview.functions, [], false, false, {
    dryRun: true,
    detectOrphans: false,
  });
  assert.equal(preview.functions.planned, 1);
  assert.equal(f.calls.length, 0);
  const update = createSummary();
  await syncFunctions(f.client, update.functions, [], false, false, {
    detectOrphans: false,
  });
  assert.equal(update.functions.updated, 1);
  assert.equal(f.calls.length, 2);
  f.remote.image = 'db2-runtime:v2';
  const same = createSummary();
  await syncFunctions(f.client, same.functions, [], false, false, {
    detectOrphans: false,
  });
  assert.equal(same.functions.skipped, 1);
  assert.equal(f.calls.length, 2);
  const forced = createSummary();
  await syncFunctions(f.client, forced.functions, [], false, false, {
    force: true,
    detectOrphans: false,
  });
  assert.equal(forced.functions.updated, 1);
  assert.equal(f.calls.length, 4);
  delete process.env.POLY_DEPLOY_SERVER_FUNCTION_IMAGES;
  f.remote.image = 'unmanaged-image';
  const unmanaged = createSummary();
  await syncFunctions(f.client, unmanaged.functions, [], false, false, {
    detectOrphans: false,
  });
  assert.equal(unmanaged.functions.skipped, 1);
});

test('normal push runs hooks on create and reports hook failure', async t => {
  const f = fixture(t);
  f.setDeployed(false);
  const create = createSummary();
  await syncFunctions(f.client, create.functions, [], false, false, {
    detectOrphans: false,
  });
  assert.equal(create.functions.created, 1);
  f.outcomes.hookCode = 7;
  const failed = createSummary();
  await syncFunctions(f.client, failed.functions, [], false, false, {
    force: true,
    detectOrphans: false,
  });
  assert.equal(failed.functions.failed, 1);
  assert.equal(failed.functions.created, 0);
});

test('dynamic push seeds image-only changes and executes the shared deployment path', async t => {
  const f = fixture(t);
  const result = await planPushDynamic(f.args, f.context, {
    detectOrphans: false,
  });
  assert.equal(result.kind, 'plan');
  if (result.kind !== 'plan') throw new Error('Expected plan');
  assert.deepEqual(result.plan.order, [functionKey]);
  assert.match(result.plan.seeds[0].detail, /image differs/);
  const summary = createSummary();
  await executePushDynamicPlan(
    result.plan,
    { ...f.args, dryRun: true },
    f.context,
    summary.functions,
    [],
    false
  );
  assert.equal(f.calls.length, 0);
  await executePushDynamicPlan(
    result.plan,
    f.args,
    f.context,
    summary.functions,
    [],
    false
  );
  assert.equal(f.calls.length, 2);
  assert.equal(summary.functions.updated, 1);
  f.remote.image = 'db2-runtime:v2';
  const same = await planPushDynamic(f.args, f.context, {
    detectOrphans: false,
  });
  if (same.kind !== 'plan') throw new Error('Expected plan');
  assert.deepEqual(same.plan.order, []);
});

test('dynamic push stops subsequent functions after a hook fails', async t => {
  const f = fixture(t);
  const result = await planPushDynamic(f.args, f.context, {
    detectOrphans: false,
  });
  if (result.kind !== 'plan') throw new Error('Expected plan');
  const nextKey = 'example.consumer';
  result.plan.order.push(nextKey);
  result.plan.filesByKey.set(nextKey, {
    ...f.file,
    metadata: { ...f.file.metadata, context: 'example', name: 'consumer' },
  });
  const adapterNode = result.plan.graph.nodes.get(functionKey);
  if (!adapterNode) throw new Error('Expected adapter node');
  result.plan.graph.nodes.set(nextKey, {
    ...adapterNode,
    key: nextKey,
  });
  f.outcomes.hookCode = 7;
  const summary = createSummary();
  await executePushDynamicPlan(
    result.plan,
    f.args,
    f.context,
    summary.functions,
    [],
    false
  );
  assert.equal(summary.functions.failed, 1);
  assert.equal(summary.functions.skipped, 1);
  assert.equal(f.calls.length, 2);
});

test('dynamic push seeds invocation-only drift and deploys callable continuous functions', async t => {
  const f = fixture(t, continuousSource(true));
  f.remote.image = 'db2-runtime:v2';
  f.remote.executionMode = 'continuous';
  const result = await planPushDynamic(f.args, f.context, {
    detectOrphans: false,
  });
  if (result.kind !== 'plan') throw new Error('Expected plan');
  assert.deepEqual(result.plan.order, [functionKey]);
  assert.match(result.plan.seeds[0].detail, /execution settings differ/);
  const summary = createSummary().functions;
  await executePushDynamicPlan(
    result.plan,
    f.args,
    f.context,
    summary,
    [],
    false
  );
  const { args } = f.calls[0];
  const firstFlag = args.indexOf('--server');
  assert.deepEqual(args.slice(firstFlag, firstFlag + 5), [
    '--server',
    '--execution-mode',
    'continuous',
    '--continuous-invocation',
    'true',
  ]);
  assert.equal(summary.updated, 1);

  f.remote.continuousInvocation = true;
  const same = await planPushDynamic(f.args, f.context, {
    detectOrphans: false,
  });
  if (same.kind !== 'plan') throw new Error('Expected plan');
  assert.deepEqual(same.plan.order, []);
});

test('dynamic JSON plans expose the image and hook presence without shell commands', async t => {
  for (const mode of ['continuous', 'subprocess']) {
    await t.test(mode, t => checkJsonPlan(t, mode));
  }
});

async function checkJsonPlan(t: TestContext, mode: string) {
  const f = fixture(
    t,
    mode === 'continuous'
      ? continuousSource(false)
      : adapterSource(
          'continuousInvocation: false, containerConcurrency: null,'
        )
  );
  f.remote.executionMode = mode;

  let output = '';
  const writeStdout = process.stdout.write.bind(process.stdout);
  t.mock.method(
    process.stdout,
    'write',
    (...args: Parameters<typeof process.stdout.write>) => {
      const [chunk] = args;
      // Node's isolated test runner sends binary reports through stdout.
      if (typeof chunk !== 'string') return writeStdout(...args);
      output += chunk;
      return true;
    }
  );
  await planPushDynamic({ ...f.args, dryRun: true, json: true }, f.context, {
    detectOrphans: false,
  });
  const plan = JSON.parse(output);
  assert.deepEqual(plan.nodes[0].deployment, {
    image: 'db2-runtime:v2',
    postDeployScript: true,
    executionMode: mode,
    continuousInvocation: false,
  });
  assert.ok(!output.includes('scripts/post.sh'));
  assert.equal(f.calls.length, 0);
  assert.deepEqual(f.patches, []);
}

test('specs-based dynamic detection redeploys configured images whose deployed value is unavailable', async t => {
  const f = fixture(t);
  const polyDir = path.join(f.root, 'synthetic-sdk');
  mkdirSync(path.join(polyDir, 'lib'), { recursive: true });
  writeFileSync(
    path.join(polyDir, 'lib/specs.json'),
    JSON.stringify([
      { type: 'serverFunction', contextName: functionKey, sourceCode: source },
    ])
  );
  writeFileSync(
    path.join(polyDir, 'lib/.flow-generate.json'),
    JSON.stringify({
      baseUrl: 'https://polyapi.test',
      keyFingerprint: functions.fingerprintApiKey('synthetic-api-key'),
      generatedAt: new Date().toISOString(),
    })
  );
  t.mock.method(functions, 'locatePolyDir', () => polyDir);
  const result = await planPushDynamic(
    { ...f.args, seedFrom: 'specs' },
    f.context,
    { detectOrphans: false }
  );
  if (result.kind !== 'plan') throw new Error('Expected plan');
  assert.deepEqual(result.plan.order, [functionKey]);
  assert.match(
    result.plan.seeds[0].detail,
    /cannot be verified from the specs cache/
  );
  assert.equal(f.calls.length, 0);
});

test('specs-based dynamic detection compares execution settings independently of source', async t => {
  for (const mode of ['continuous', 'subprocess', 'request']) {
    await t.test(mode, t => checkSpecsDetection(t, mode));
  }
});

async function checkSpecsDetection(t: TestContext, mode: string) {
  const localSource = adapterSource(
    `executionMode: '${mode}', continuousInvocation: false,`
  );
  const f = fixture(t, localSource);
  delete process.env.POLY_DEPLOY_SERVER_FUNCTION_IMAGES;
  const polyDir = path.join(f.root, 'synthetic-sdk');
  const libDir = path.join(polyDir, 'lib');
  mkdirSync(libDir, { recursive: true });
  writeFileSync(
    path.join(libDir, '.flow-generate.json'),
    JSON.stringify({
      keyFingerprint: functions.fingerprintApiKey('synthetic-api-key'),
    })
  );
  t.mock.method(functions, 'locatePolyDir', () => polyDir);
  const plan = async (
    executionMode: string,
    continuousInvocation?: boolean
  ) => {
    writeFileSync(
      path.join(libDir, 'specs.json'),
      JSON.stringify([
        {
          type: 'serverFunction',
          contextName: functionKey,
          sourceCode: localSource,
          executionMode,
          continuousInvocation,
        },
      ])
    );
    const result = await planPushDynamic(
      { ...f.args, seedFrom: 'specs', dryRun: true },
      f.context,
      { detectOrphans: false }
    );
    if (result.kind !== 'plan') throw new Error('Expected plan');
    return result.plan;
  };
  const other = mode === 'request' ? 'subprocess' : 'request';
  assert.match(
    (await plan(other, false)).seeds[0].detail,
    /execution settings differ/
  );
  assert.match(
    (await plan(mode, true)).seeds[0].detail,
    /execution settings differ/
  );
  assert.deepEqual((await plan(mode, false)).order, []);
  assert.deepEqual(
    (await plan(mode)).order,
    mode === 'request' ? [] : [functionKey]
  );
  assert.equal(f.calls.length, 0);
}

test('the workflow SDK compiles the attached lifecycle into the continuous wrapper', async t => {
  const workflowRoot = path.resolve(__dirname, '../../../workflows');
  const sdkModule = require.resolve('polyapi/build/transpiler', {
    paths: [workflowRoot],
  });
  const sdk = require(sdkModule) as {
    transpileFunction?: (file: string, name: string) => unknown;
    functionDeployFields?: (
      transpiled: unknown,
      context: string
    ) => { code: string };
  };
  if (!sdk.transpileFunction || !sdk.functionDeployFields) {
    t.skip(
      'Installed workflow SDK lacks the owning source deployment compiler'
    );
    return;
  }
  const cwd = process.cwd();
  t.after(() => process.chdir(cwd));
  process.chdir(workflowRoot);
  const fixturePath = path.resolve(
    __dirname,
    '../../../cli/src/artefacts/fixtures/continuousWorker.ts'
  );
  const { code } = sdk.functionDeployFields(
    sdk.transpileFunction(fixturePath, 'continuousWorker'),
    'example.database'
  );
  const loadHandler = compileFunction(
    `return async () => {\n${code}\nreturn continuousWorker;\n};`,
    ['exports']
  )({});
  const handler = await loadHandler();
  assert.equal(handler.length, 0);
  await handler.continuous.start();
  assert.deepEqual(await handler.continuous.stop(), { outcome: 'drained' });
});

test('malformed settings fail before HTTP or process execution and previews omit commands', async t => {
  const f = fixture(t);
  assert.deepEqual(getServerFunctionDeploymentPlan(f.file), {
    image: 'db2-runtime:v2',
    postDeployScript: true,
  });
  process.env.POLY_DEPLOY_SERVER_FUNCTION_SCRIPT = 'bad-setting';
  await assert.rejects(
    syncFunctions(f.client, createSummary().functions, [], true),
    /POLY_DEPLOY_SERVER_FUNCTION_SCRIPT/
  );
  await assert.rejects(
    planPushDynamic(f.args, f.context, { detectOrphans: true }),
    /POLY_DEPLOY_SERVER_FUNCTION_SCRIPT/
  );
  assert.equal(f.calls.length, 0);
});
