// правила заявок без введення-виведення: подання (сценарій 1) і рішення
// модератора (сценарій 2)
import { ReviewError, SubmissionError } from './errors.js';
import type { CycleRules } from './ports.js';
import {
  Decision,
  ProjectStatus,
  type Category,
  type Project,
  type ProjectDraft,
  type Review,
  type User,
} from './types.js';

/** Сценарій 1: подання заявки. id призначає сховище. */
export function submit(input: {
  cycle: CycleRules;
  author: User;
  category: Category;
  title: string;
  cost: number;
  now: Date;
}): ProjectDraft {
  const { cycle, author, category, title, cost, now } = input;
  if (author.verifiedAt === null) {
    throw new SubmissionError('автор не верифікований');
  }
  if (cycle.phaseAt(now) !== 'submission') {
    throw new SubmissionError('подання заявок зараз закрите');
  }
  const cleanTitle = title.trim();
  if (!cleanTitle) {
    throw new SubmissionError('назва проєкту порожня');
  }
  const maxCost = cycle.maxCost(category);
  if (!Number.isSafeInteger(cost) || cost <= 0 || cost > maxCost) {
    throw new SubmissionError(
      `вартість має бути від 1 коп. до ${maxCost} коп. для категорії ${category}`,
    );
  }
  return Object.freeze({
    cycleId: cycle.id,
    authorId: author.id,
    category,
    title: cleanTitle,
    cost,
    status: ProjectStatus.SUBMITTED,
    submittedAt: now,
  });
}

/** Сценарій 2: рішення модератора; статус і Review змінюються разом. */
export function review(
  project: Project,
  input: {
    cycle: CycleRules;
    moderator: User;
    decision: Decision;
    reason: string;
    now: Date;
  },
): { project: Project; review: Review } {
  const { cycle, moderator, decision, reason, now } = input;
  if (moderator.role !== 'moderator') {
    throw new ReviewError('рішення ухвалює лише модератор', { kind: 'forbidden' });
  }
  if (project.cycleId !== cycle.id) {
    throw new ReviewError('проєкт з іншого раунду');
  }
  const phase = cycle.phaseAt(now);
  if (phase !== 'submission' && phase !== 'review') {
    throw new ReviewError('модерація можлива лише до початку голосування');
  }
  if (project.status !== ProjectStatus.SUBMITTED) {
    throw new ReviewError(`проєкт уже має статус ${project.status}`, {
      kind: 'conflict',
    });
  }
  if (decision === Decision.REJECT && !reason.trim()) {
    throw new ReviewError('для відхилення потрібна причина');
  }
  const status =
    decision === Decision.APPROVE ? ProjectStatus.APPROVED : ProjectStatus.REJECTED;
  return {
    project: Object.freeze({ ...project, status }),
    review: Object.freeze({
      projectId: project.id,
      moderatorId: moderator.id,
      decision,
      reason: reason.trim(),
      decidedAt: now,
    }),
  };
}
