// @civic/projects — публічний контракт модуля заявок. Застосунок імпортує
// лише цей файл (його збірку dist/index.js і dist/index.d.ts).
export { review, submit } from './domain.js';
export {
  ProjectNotFoundError,
  ProjectsError,
  ReviewError,
  SubmissionError,
  type ErrorKind,
} from './errors.js';
export type {
  Clock,
  CycleRules,
  CyclesPort,
  IdentityPort,
  Idempotency,
  Logger,
  Page,
  ProjectsDeps,
  ProjectsRepository,
} from './ports.js';
export {
  DEFAULT_PAGE,
  MAX_PAGE,
  createProjectsService,
  type ProjectsService,
} from './service.js';
export {
  Decision,
  ProjectStatus,
  type Category,
  type Phase,
  type Project,
  type ProjectDraft,
  type ProjectPage,
  type ProjectWithAuthor,
  type Review,
  type Role,
  type User,
} from './types.js';
