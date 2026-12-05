export const polyConfig = {
  name: 'continuousWorker',
  context: 'example.database',
  executionMode: 'continuous',
  continuousInvocation: false,
};

let running = false;

async function continuousWorker(): Promise<void> {
  await new Promise<void>(() => undefined);
}

async function start(): Promise<void> {
  running = true;
}

async function stop(): Promise<{ outcome: 'drained' | 'uncertain' }> {
  const outcome = running ? 'drained' : 'uncertain';
  running = false;
  return { outcome };
}

Object.assign(continuousWorker, { continuous: { start, stop } });
export default continuousWorker;
