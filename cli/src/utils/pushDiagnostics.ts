import { STATUS_CODES } from 'node:http';
import type { createLogger } from './logger';
import { areComparisonPayloadsEqual } from './payloadComparison';

type PushLogger = Pick<
  ReturnType<typeof createLogger>,
  'debug' | 'isLevelEnabled'
>;
const MAX_FIELDS = 8;
const MAX_ERROR_BYTES = 8192;

export function logPushDetail(log: PushLogger, detail: string): void {
  log.debug(`    [DETAIL] ${detail}`);
}

export function logChangedFields(log: PushLogger, fields: string[]): void {
  if (!log.isLevelEnabled('debug') || !fields.length) return;
  const visible = fields
    .filter(field => /^[\w.-]{1,100}$/.test(field))
    .slice(0, MAX_FIELDS);
  const remaining = fields.length - visible.length;
  logPushDetail(
    log,
    visible.length === 0
      ? `${fields.length} field(s) differ from the target.`
      : `Changed fields: ${visible.join(', ')}${remaining > 0 ? ` (+${remaining} more)` : ''}`
  );
}

export function logPushComparison(
  log: PushLogger,
  local: Record<string, unknown>,
  remote: unknown,
  force: boolean
): void {
  if (!log.isLevelEnabled('debug')) return;
  if (force) {
    logPushDetail(log, '--force requested an update of the existing resource.');
    return;
  }
  if (remote == null) {
    logPushDetail(log, 'Remote details were unavailable for comparison.');
    return;
  }
  if (typeof remote !== 'object' || Array.isArray(remote)) {
    logPushDetail(log, 'Remote payload differs from the local object.');
    return;
  }
  const remoteFields = remote as Record<string, unknown>;
  const fields = [...new Set([...Object.keys(local), ...Object.keys(remote)])];
  const changes = fields.filter(
    key => !areComparisonPayloadsEqual(local[key], remoteFields[key])
  );
  if (changes.length) {
    logChangedFields(log, changes);
  } else {
    logPushDetail(log, 'Compared fields match the target.');
  }
}

// API errors can echo submitted values. Keep only recognized validation
// constraints and field paths, never the full message or response body.
function validationDetails(error: unknown): string[] {
  if (!error || typeof error !== 'object' || !('message' in error)) return [];
  const messages = Array.isArray(error.message)
    ? error.message
    : [error.message];
  const details = new Set<string>();
  for (const message of messages.slice(0, MAX_FIELDS)) {
    if (typeof message !== 'string' || message.length > 500) continue;
    const unexpected =
      /^(?:([\w.[\]-]{1,100}\.)\s*)?property ([\w.[\]-]{1,100}) should not exist$/.exec(
        message
      );
    if (unexpected) {
      details.add(`${unexpected[1] ?? ''}${unexpected[2]} is not allowed`);
      continue;
    }
    const constraint =
      /^([\w.[\]-]{1,100}) (must be (?:a string|a boolean value|a number|an integer number|an array|an object|a UUID|a valid enum value|a valid URL)|should not be empty|must not be empty|is required)$/.exec(
        message
      );
    if (constraint) details.add(`${constraint[1]} ${constraint[2]}`);
    const enumeration =
      /^([\w.[\]-]{1,100}) must be one of the following values:/.exec(message);
    if (enumeration)
      details.add(`${enumeration[1]} must be one of the allowed values`);
  }
  return [...details];
}

export function logPushApiFailure(
  log: PushLogger,
  operation: string,
  status: number,
  error?: unknown
): void {
  if (!log.isLevelEnabled('debug')) return;
  const statusText = STATUS_CODES[status];
  logPushDetail(
    log,
    `${operation} → HTTP ${status}${statusText ? ` ${statusText}` : ''}`
  );
  for (const detail of validationDetails(error)) {
    logPushDetail(log, detail);
  }
}

export async function readPushValidationError(
  response: Response
): Promise<unknown> {
  if (
    ![400, 422].includes(response.status) ||
    !response.headers.get('content-type')?.includes('json')
  )
    return undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    reader = response.clone().body?.getReader();
    if (!reader) return undefined;
    const decoder = new TextDecoder();
    let size = 0;
    let text = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) return JSON.parse(text + decoder.decode());
      size += value.byteLength;
      if (size > MAX_ERROR_BYTES) return undefined;
      text += decoder.decode(value, { stream: true });
    }
  } catch {
    return undefined;
  } finally {
    // The SDK still needs its copy; do not wait for the other tee branch.
    void reader?.cancel().catch(() => {});
  }
}
