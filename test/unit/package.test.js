// винесений модуль заявок @civic/projects (Завдання 5, adr/0015):
// типізований публічний контракт і залежності лише через порти
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_PAGE,
  MAX_PAGE,
  ProjectStatus,
  SubmissionError,
  createProjectsService,
} from '@civic/projects';

import { isDomainError } from '../../src/platform/index.js';

const ROOT = new URL('../../', import.meta.url);
/** @param {string} path */
const read = (path) => readFileSync(new URL(path, ROOT), 'utf8');
/** @param {string} dir */
const filesIn = (dir) =>
  readdirSync(new URL(dir, ROOT), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      relative(fileURLToPath(ROOT), join(entry.parentPath, entry.name)).replaceAll(
        '\\',
        '/',
      ),
    );
/** @param {string} text */
const importsOf = (text) =>
  [...text.matchAll(/(?:^|\n)\s*(?:import|export)[^'"]*?from\s+['"]([^'"]+)['"]/g)].map(
    (m) => String(m[1]),
  );

describe('[AC-5.5] модуль заявок — окремий пакет з типізованим контрактом', () => {
  const manifest = JSON.parse(read('packages/projects/package.json'));

  test('пакет на TypeScript; назовні лише dist/index.js і його .d.ts', () => {
    assert.deepEqual(Object.keys(manifest.exports), ['.']);
    assert.deepEqual(manifest.exports['.'], {
      types: './dist/index.d.ts',
      default: './dist/index.js',
    });
    const sources = filesIn('packages/projects/src');
    assert.ok(sources.length > 0);
    assert.ok(
      sources.every((file) => file.endsWith('.ts')),
      sources.join(', '),
    );

    const types = read('packages/projects/dist/index.d.ts');
    for (const name of [
      'createProjectsService',
      'ProjectsService',
      'ProjectsRepository',
    ]) {
      assert.match(types, new RegExp(`\\b${name}\\b`), name);
    }
    assert.match(
      read('packages/projects/dist/service.d.ts'),
      /pageByCycle\(cycleId: number/,
    );
  });

  test('застосунок імпортує пакет лише через публічний вхід і лише в src/projects', () => {
    const users = filesIn('src')
      .filter((file) => file.endsWith('.js'))
      .filter((file) => importsOf(read(file)).some((i) => i.startsWith('@civic/')));

    assert.deepEqual(users.sort(), [
      'src/projects/index.js',
      'src/projects/repository.memory.js',
      'src/projects/service.js',
    ]);
    for (const file of filesIn('src')) {
      for (const specifier of importsOf(read(file))) {
        assert.ok(
          !specifier.includes('packages/') && !specifier.startsWith('@civic/projects/'),
          `${file}: ${specifier}`,
        );
      }
    }
  });
});

describe('[AC-5.6] пакет не знає застосунку: залежності — порти через конструктор', () => {
  test('пакет імпортує лише власні файли і node:*; залежностей npm немає', () => {
    const manifest = JSON.parse(read('packages/projects/package.json'));
    assert.equal(manifest.dependencies, undefined);
    for (const file of filesIn('packages/projects/src')) {
      for (const specifier of importsOf(read(file))) {
        assert.match(specifier, /^(\.\/[\w-]+\.js|node:\w+)$/, `${file}: ${specifier}`);
      }
    }
  });

  test('правила меж: публічний вхід, лише через src/projects, пакет без src і драйверів', () => {
    const require = createRequire(import.meta.url);
    /** @type {{ forbidden: Array<{ name: string }> }} */
    const config = require('../../.dependency-cruiser.cjs');
    const names = config.forbidden.map((rule) => rule.name);
    for (const rule of [
      'R6-package-public-entry',
      'R6-package-via-adapter',
      'R6-package-knows-no-app',
    ]) {
      assert.ok(names.includes(rule), rule);
    }
    assert.match(
      JSON.parse(read('package.json')).scripts.boundaries,
      /depcruise src packages\/projects\/dist/,
    );
  });

  // порти — звичайні об'єкти: без БД, без awilix, без HTTP
  const NOW = new Date('2026-12-01T10:00:00Z');
  /** @param {number} id */
  const project = (id) =>
    Object.freeze({
      id,
      cycleId: 7,
      authorId: 100 + id,
      category: /** @type {const} */ ('small'),
      title: `Проєкт ${id}`,
      cost: 1000,
      status: ProjectStatus.APPROVED,
      submittedAt: NOW,
    });
  const stored = [1, 2, 3, 4, 5].map(project);
  /** @type {Array<{ cycleId: number, limit: number, after: number | null }>} */
  const pageCalls = [];
  /** @type {string[]} */
  const logged = [];
  const service = createProjectsService({
    projectsRepository: {
      insertSubmission: async (draft) => ({
        project: Object.freeze({ id: 99, ...draft }),
        replayed: false,
      }),
      findById: async (id) => stored.find((p) => p.id === id) ?? null,
      findByIds: async (ids) => stored.filter((p) => ids.includes(p.id)),
      listByCycle: async () => stored,
      pageByCycle: async (cycleId, { limit, after }) => {
        pageCalls.push({ cycleId, limit, after });
        return stored.filter((p) => p.id > (after ?? 0)).slice(0, limit);
      },
      reviewOf: async () => null,
      saveReview: async () => {},
    },
    cycles: {
      get: async (id) => ({
        id,
        phaseAt: () => 'submission',
        maxCost: (category) => (category === 'small' ? 5000 : 20_000),
      }),
    },
    identity: {
      currentUser: () => ({ id: 42, role: 'resident', verifiedAt: NOW }),
      namesOf: async (ids) => new Map(ids.map((id) => [id, `Автор ${id}`])),
    },
    clock: { now: () => NOW },
    logger: { info: (_fields, message) => logged.push(message) },
  });

  test('сторінка: limit + 1 з репозиторію, next — id останньої, автори лише сторінки', async () => {
    const first = await service.pageByCycle(7, { limit: 2 });
    const last = await service.pageByCycle(7, { limit: 2, after: 4 });

    assert.deepEqual(
      first.items.map((p) => [p.id, p.author.fullName]),
      [
        [1, 'Автор 101'],
        [2, 'Автор 102'],
      ],
    );
    assert.equal(first.next, 2);
    assert.deepEqual(pageCalls[0], { cycleId: 7, limit: 3, after: null });
    assert.deepEqual(
      last.items.map((p) => p.id),
      [5],
    );
    assert.equal(last.next, null);
    assert.equal((await service.pageByCycle(7)).items.length, 5);
    assert.equal(pageCalls.at(-1)?.limit, DEFAULT_PAGE + 1);
    await assert.rejects(service.pageByCycle(7, { limit: MAX_PAGE + 1 }), /limit/);
  });

  test('подання через порти: ініціатор, правила раунду, годинник, логер', async () => {
    const { project: saved } = await service.submit(
      7,
      { category: 'small', title: ' Лавки ', cost: 5000 },
      null,
    );
    assert.deepEqual(
      [saved.authorId, saved.title, saved.submittedAt],
      [42, 'Лавки', NOW],
    );
    assert.deepEqual(logged, ['заявку подано']);

    const error = await service
      .submit(7, { category: 'small', title: 'Дорого', cost: 5001 }, null)
      .catch((/** @type {unknown} */ e) => e);
    assert.ok(error instanceof SubmissionError);
    // помилка пакета — помилка правила для застосунку (422), без спільного класу
    assert.ok(isDomainError(error));
    assert.equal(/** @type {SubmissionError} */ (error).kind, 'rule');
  });
});
