// хуки перевіряються на справжньому git у тимчасовому репозиторії
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  cpSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, test } from 'node:test';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SKIP = new Set(['.git', 'node_modules', 'dist', 'coverage']);
const TMP_PREFIX = '.civic-tmp-';

// не відформатовано (prettier) і без крапок з комою
const DIRTY = 'const x=1\nexport default x\n';
const CLEAN = 'const x = 1;\nexport default x;\n';
// формат, лінтер і knip чисті, tsc ні; дописується в наявний файл, бо новий
// невикористаний файл knip у pre-push теж відхилить
const TYPE_ERROR = "\n/** @type {number} */\nconst answer = 'один';\nvoid answer;\n";
const USED_FILE = 'src/platform/config.js';
const NEW_FILE = 'src/platform/sample.js';
// формат і лінтер чисті, порушено лише R2
const SHORTCUT =
  "import { createPgProjectsRepository } from '../projects/repository.pg.js';\n\nexport default createPgProjectsRepository;\n";

const nested = process.env.CIVIC_NESTED === '1';
/** @type {string[]} */
const cleanup = [];

after(() => {
  for (const dir of cleanup) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function sandbox() {
  // тимчасовий репозиторій лежить усередині проєкту: node знаходить
  // node_modules вгору по дереву, посилання не потрібні (на Windows теж)
  const base = mkdtempSync(join(ROOT, TMP_PREFIX));
  cleanup.push(base);
  const path = join(base, 'repo');
  // копіюємо поелементно: cpSync не копіює теку в її ж підтеку
  for (const name of readdirSync(ROOT)) {
    if (!SKIP.has(name) && !name.startsWith(TMP_PREFIX)) {
      cpSync(join(ROOT, name), join(path, name), { recursive: true });
    }
  }

  /** @type {NodeJS.ProcessEnv} */
  const env = {
    ...process.env,
    CIVIC_NESTED: '1',
    GIT_AUTHOR_NAME: 'test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  };
  // змінні, які git виставляє, коли тести запускає сам хук
  for (const name of ['GIT_DIR', 'GIT_INDEX_FILE', 'GIT_WORK_TREE']) {
    delete env[name];
  }

  /** @param {string[]} args */
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: path, env, encoding: 'utf8' });
    return { code: result.status, output: `${result.stdout}${result.stderr}` };
  };
  /**
   * @param {string} file
   * @param {string} text
   */
  const write = (file, text) => writeFileSync(join(path, file), text);
  /**
   * @param {string} file
   * @param {string} text
   */
  const append = (file, text) => appendFileSync(join(path, file), text);
  /** @param {string} message */
  const commit = (message) => git('commit', '-m', message);

  git('init', '-q', '-b', 'main');
  git('config', 'commit.gpgsign', 'false');
  git('add', '-A');
  const first = git('commit', '-q', '--no-verify', '-m', 'init');
  assert.equal(first.code, 0, first.output);
  git('config', 'core.hooksPath', '.githooks');
  return { base, git, write, append, commit };
}

describe('git-хуки', { skip: nested && 'вкладений запуск з тесту хуків' }, () => {
  test('[AC-1.2] pre-commit відхиляє брудний коміт і пропускає чистий', () => {
    const repo = sandbox();
    repo.write(NEW_FILE, DIRTY);
    repo.git('add', NEW_FILE);

    const blocked = repo.commit('feat: dirty');

    assert.notEqual(blocked.code, 0);
    assert.match(blocked.output, /коміт відхилено/);
    assert.equal(repo.git('rev-list', '--count', 'HEAD').output.trim(), '1');

    repo.write(NEW_FILE, CLEAN);
    repo.git('add', NEW_FILE);

    const passed = repo.commit('feat: clean');

    assert.equal(passed.code, 0, passed.output);
  });

  test('[AC-1.3] неіндексована брудна правка не блокує чистий коміт', () => {
    const repo = sandbox();
    repo.write(NEW_FILE, CLEAN);
    repo.git('add', NEW_FILE);
    repo.write(NEW_FILE, DIRTY);

    const result = repo.commit('feat: staged is clean');

    assert.equal(result.code, 0, result.output);
  });

  test('[AC-1.3] брудний staged-файл блокує коміт навіть після виправлення в робочій копії', () => {
    const repo = sandbox();
    repo.write(NEW_FILE, DIRTY);
    repo.git('add', NEW_FILE);
    repo.write(NEW_FILE, CLEAN);

    const result = repo.commit('feat: staged is dirty');

    assert.notEqual(result.code, 0);
    assert.match(result.output, /коміт відхилено/);
  });

  test('[AC-1.4] pre-push запускає повний npm run check', () => {
    const repo = sandbox();
    const remote = join(repo.base, 'remote.git');
    spawnSync('git', ['init', '-q', '--bare', remote]);
    repo.git('remote', 'add', 'origin', remote);

    // pre-commit пропускає (формат і лінтер чисті), ловить лише tsc
    repo.append(USED_FILE, TYPE_ERROR);
    repo.git('add', USED_FILE);
    assert.equal(repo.commit('feat: type error').code, 0);

    const rejected = repo.git('push', 'origin', 'main');

    assert.notEqual(rejected.code, 0);
    assert.match(rejected.output, /push відхилено/);

    repo.git('checkout', 'HEAD~1', '--', USED_FILE);
    repo.git('add', USED_FILE);
    assert.equal(repo.commit('fix: types').code, 0);

    const accepted = repo.git('push', 'origin', 'main');

    assert.equal(accepted.code, 0, accepted.output);
  });

  test('[AC-1.9] pre-commit відхиляє імпорт у внутрішній файл іншого модуля', () => {
    const repo = sandbox();
    repo.write('src/voting/shortcut.js', SHORTCUT);
    repo.git('add', 'src/voting/shortcut.js');

    const result = repo.commit('feat: reach into projects internals');

    assert.notEqual(result.code, 0);
    assert.match(result.output, /R2-index-only/);
  });

  test('[AC-4.3] commit-msg відхиляє повідомлення не у форматі conventional commits', () => {
    const repo = sandbox();
    repo.write(NEW_FILE, CLEAN);
    repo.git('add', NEW_FILE);

    const blocked = repo.commit('added sample file');

    assert.notEqual(blocked.code, 0);
    assert.match(blocked.output, /type may not be empty/);
    assert.match(blocked.output, /commit-msg: коміт відхилено/);

    const passed = repo.commit('feat(platform): add sample file');

    assert.equal(passed.code, 0, passed.output);
  });

  test('[AC-4.3] задача commits перевіряє кожен коміт PR, а не лише останній', () => {
    const repo = sandbox();
    const base = repo.git('rev-parse', 'HEAD').output.trim();
    repo.write(NEW_FILE, CLEAN);
    repo.git('add', NEW_FILE);
    // хук обходять через --no-verify; CI це ловить
    repo.git('commit', '-q', '--no-verify', '-m', 'wip');
    repo.append(NEW_FILE, '// ok\n');
    repo.git('add', NEW_FILE);
    assert.equal(repo.commit('fix: clean up sample').code, 0);
    const head = repo.git('rev-parse', 'HEAD').output.trim();

    const result = spawnSync(process.execPath, ['scripts/commitlint.js', base, head], {
      cwd: join(repo.base, 'repo'),
      encoding: 'utf8',
    });

    assert.equal(result.status, 1);
    assert.match(result.stderr, /✖ [0-9a-f]{12}: wip/);
    assert.match(result.stderr, /1 коміт\(ів\) не у форматі/);
  });
});
