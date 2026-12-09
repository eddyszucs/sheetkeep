import { VaultRepository } from '../../src/vault/repository.js';
import { createVault } from '../../src/vault/setup.js';
import type { VaultConfig } from '../../src/vault/types.js';
import { FakeSheets } from './fake-sheets.js';
import { MemoryStore } from './memory-store.js';

export const TEST_PASSPHRASE = 'correct horse battery staple';
export const TEST_ITERATIONS = 1_000;

export interface Clock {
  now: () => number;
  advance: (ms?: number) => void;
}

export function makeClock(start = 1_700_000_000_000): Clock {
  let value = start;
  return {
    now: () => value,
    advance: (ms = 1_000) => {
      value += ms;
    },
  };
}

export interface Fixture {
  sheets: FakeSheets;
  store: MemoryStore;
  config: VaultConfig;
  repo: VaultRepository;
  clock: Clock;
}

export async function makeLockedFixture(
  options: { passphrase?: string; iterations?: number } = {},
): Promise<Fixture> {
  const sheets = new FakeSheets();
  const store = new MemoryStore();
  const clock = makeClock();
  const passphrase = options.passphrase ?? TEST_PASSPHRASE;
  const config = await createVault(
    { sheets, store, now: clock.now },
    {
      title: 'Test vault',
      passphrase,
      accountEmail: 'owner@example.com',
      iterations: options.iterations ?? TEST_ITERATIONS,
    },
  );
  let idCounter = 0;
  const repo = new VaultRepository({
    sheets,
    store,
    config,
    now: clock.now,
    uuid: () => {
      idCounter += 1;
      return `00000000-0000-4000-8000-${String(idCounter).padStart(12, '0')}`;
    },
  });
  return { sheets, store, config, repo, clock };
}

export async function makeUnlockedFixture(
  options: { passphrase?: string; iterations?: number } = {},
): Promise<Fixture> {
  const fixture = await makeLockedFixture(options);
  await fixture.repo.unlock(options.passphrase ?? TEST_PASSPHRASE);
  return fixture;
}
