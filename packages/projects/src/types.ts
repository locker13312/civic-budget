// публічні типи контракту модуля заявок

export const ProjectStatus = Object.freeze({
  SUBMITTED: 'submitted',
  APPROVED: 'approved',
  REJECTED: 'rejected',
} as const);
export type ProjectStatus = (typeof ProjectStatus)[keyof typeof ProjectStatus];

export const Decision = Object.freeze({ APPROVE: 'approve', REJECT: 'reject' } as const);
export type Decision = (typeof Decision)[keyof typeof Decision];

export type Category = 'small' | 'large';
export type Role = 'resident' | 'moderator' | 'admin';
export type Phase = 'planned' | 'submission' | 'review' | 'voting' | 'results';

/** Користувач, як його бачать заявки: хто, яка роль, чи верифікований. */
export interface User {
  readonly id: number;
  readonly role: Role;
  readonly verifiedAt: Date | null;
}

export interface Project {
  readonly id: number;
  readonly cycleId: number;
  readonly authorId: number;
  readonly category: Category;
  readonly title: string;
  /** Копійки. */
  readonly cost: number;
  readonly status: ProjectStatus;
  readonly submittedAt: Date;
}

/** Заявка до збереження: id призначає сховище. */
export type ProjectDraft = Omit<Project, 'id'>;

export interface Review {
  readonly projectId: number;
  readonly moderatorId: number;
  readonly decision: Decision;
  readonly reason: string;
  readonly decidedAt: Date;
}

export type ProjectWithAuthor = Project & {
  readonly author: { readonly id: number; readonly fullName: string };
};

export interface ProjectPage<T> {
  readonly items: readonly T[];
  /** id останньої заявки сторінки, якщо далі є ще; інакше null. */
  readonly next: number | null;
}
