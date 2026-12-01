// час у модулях для навантажувального тесту (spec Завдання 5): обгортка
// сервісів і репозиторіїв рахує власний (self) час кожного модуля в межах
// запиту. Вкладений виклик іншого модуля віднімається від батьківського,
// тож сума по модулях не перевищує часу запиту. Вмикається лише зондом
// навантаження (CIVIC_LOAD_PROBE=1); на стейджі й проді обгортки немає.
import { AsyncLocalStorage } from 'node:async_hooks';
import { performance } from 'node:perf_hooks';

import { currentContext } from './context.js';

/** @type {AsyncLocalStorage<{ child: number }>} */
const frames = new AsyncLocalStorage();

/**
 * @template {object} T
 * @param {string} key назва модуля (`voting`) або його сховища (`voting.db`)
 * @param {T} target сервіс або репозиторій
 * @returns {T} той самий інтерфейс, кожен метод рахує час у контекст запиту
 */
export function timed(key, target) {
  /** @type {Record<string, unknown>} */
  const wrapped = {};
  for (const name of Object.keys(target)) {
    const value = /** @type {Record<string, unknown>} */ (target)[name];
    wrapped[name] =
      typeof value === 'function' ? wrap(key, /** @type {Method} */ (value)) : value;
  }
  return /** @type {T} */ (wrapped);
}

/** @typedef {(this: unknown, ...args: unknown[]) => unknown} Method */

/**
 * @param {string} key
 * @param {Method} fn
 * @returns {Method}
 */
function wrap(key, fn) {
  // this — обгорнутий об'єкт: сервіс, що кличе this.get(), теж рахується
  /**
   * @this {unknown}
   * @param {...unknown} args
   * @returns {unknown}
   */
  return function (...args) {
    return measure(key, () => fn.apply(this, args));
  };
}

/**
 * @param {string} key
 * @param {() => unknown} call
 * @returns {unknown}
 */
function measure(key, call) {
  const timings = currentContext()?.timings;
  if (!timings) {
    return call();
  }
  const parent = frames.getStore();
  const frame = { child: 0 };
  const start = performance.now();
  const done = () => {
    const total = performance.now() - start;
    if (parent) {
      parent.child += total;
    }
    timings[key] = (timings[key] ?? 0) + Math.max(0, total - frame.child);
  };
  let result;
  try {
    result = frames.run(frame, call);
  } catch (error) {
    done();
    throw error;
  }
  if (result instanceof Promise) {
    return result.finally(done);
  }
  done();
  return result;
}
