import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesAnyRequiredNamespace, validateNamespace } from './namespace';

const VARIABLES = ['POLYAPI_NAMESPACES', 'POLYAPI_NAMESPACE'] as const;

function withNamespaces(
  values: Partial<Record<(typeof VARIABLES)[number], string>>,
  run: () => void
): void {
  const previous = VARIABLES.map(name => [name, process.env[name]] as const);
  for (const name of VARIABLES) delete process.env[name];
  Object.assign(process.env, values);
  try {
    run();
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test('a context is owned when it equals a namespace or is inside one', () => {
  withNamespaces({ POLYAPI_NAMESPACE: 'demo' }, () => {
    assert.equal(matchesAnyRequiredNamespace('demo'), true);
    assert.equal(matchesAnyRequiredNamespace('demo.orders'), true);
    assert.equal(matchesAnyRequiredNamespace('demo.orders.export'), true);
  });
});

test('a context that only shares a prefix with a namespace is not owned', () => {
  withNamespaces({ POLYAPI_NAMESPACE: 'demo' }, () => {
    for (const context of ['demoOther', 'demoOther.orders', 'demo_orders']) {
      assert.equal(matchesAnyRequiredNamespace(context), false, context);
    }
    assert.equal(matchesAnyRequiredNamespace('other.demo'), false);
  });
});

test('a missing context is not owned', () => {
  withNamespaces({ POLYAPI_NAMESPACE: 'demo' }, () => {
    for (const context of [undefined, null, '']) {
      assert.equal(matchesAnyRequiredNamespace(context), false);
    }
  });
});

test('every namespace in the list is checked by the same rule', () => {
  withNamespaces({ POLYAPI_NAMESPACES: 'demo, shared' }, () => {
    assert.equal(matchesAnyRequiredNamespace('shared'), true);
    assert.equal(matchesAnyRequiredNamespace('shared.config'), true);
    assert.equal(matchesAnyRequiredNamespace('sharedOther.config'), false);
  });
});

test('remote ownership accepts exactly the contexts local validation accepts', () => {
  withNamespaces({ POLYAPI_NAMESPACES: 'demo, shared' }, () => {
    for (const context of [
      'demo',
      'demo.orders',
      'shared.config',
      'demoOther',
      'sharedOther.config',
      'other',
    ]) {
      let valid = true;
      try {
        validateNamespace(context, 'Variable', 'sample');
      } catch {
        valid = false;
      }
      assert.equal(matchesAnyRequiredNamespace(context), valid, context);
    }
  });
});
