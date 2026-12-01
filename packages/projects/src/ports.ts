// Порти: усе, що модулю заявок потрібно ззовні. Модуль знає лише ці
// інтерфейси; реалізації (PostgreSQL, пам'ять, раунди, користувачі, годинник,
// логер) дає застосунок через конструктор (adr/0015).
import type {
  Category,
  Phase,
  Project,
  ProjectDraft,
  Review,
  Role,
  User,
} from './types.js';

/** Правила раунду, потрібні заявкам: фаза в момент часу і ліміт вартості. */
export interface CycleRules {
  readonly id: number;
  phaseAt(moment: Date): Phase;
  /** Найбільша вартість заявки в копійках; категорії немає в раунді — помилка. */
  maxCost(category: Category): number;
}

export interface CyclesPort {
  /** Раунд за id; немає — помилка «не знайдено» застосунку. */
  get(cycleId: number): Promise<CycleRules>;
}

export interface IdentityPort {
  /**
   * Ініціатор поточного запиту з однією з ролей; без нього або з іншою роллю
   * — помилка застосунку (401 або 403).
   */
  currentUser(...roles: Role[]): User;
  /** Імена користувачів одним запитом. */
  namesOf(ids: readonly number[]): Promise<ReadonlyMap<number, string>>;
}

export interface Clock {
  now(): Date;
}

export interface Logger {
  info(fields: Record<string, unknown>, message: string): void;
}

export interface Idempotency {
  readonly idempotencyKey: string | null;
  readonly requestHash: string;
}

export interface Page {
  /** Скільки заявок повернути, 1..MAX_PAGE. */
  readonly limit: number;
  /** id останньої заявки попередньої сторінки; null — перша сторінка. */
  readonly after: number | null;
}

export interface ProjectsRepository {
  insertSubmission(
    draft: ProjectDraft,
    idempotency: Idempotency,
  ): Promise<{ project: Project; replayed: boolean }>;
  findById(id: number): Promise<Project | null>;
  findByIds(ids: readonly number[]): Promise<Project[]>;
  /** Усі заявки раунду за id (для підсумків). */
  listByCycle(cycleId: number): Promise<Project[]>;
  /** Заявки раунду з id > after, за зростанням id, не більше limit. */
  pageByCycle(cycleId: number, page: Page): Promise<Project[]>;
  reviewOf(projectId: number): Promise<Review | null>;
  /** Статус заявки і рішення — разом (транзакція); уже розглянуту — конфлікт. */
  saveReview(project: Project, review: Review): Promise<void>;
}

export interface ProjectsDeps {
  readonly projectsRepository: ProjectsRepository;
  readonly cycles: CyclesPort;
  readonly identity: IdentityPort;
  readonly clock: Clock;
  readonly logger: Logger;
}
