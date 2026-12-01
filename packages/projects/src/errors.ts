// помилки модуля. kind визначає HTTP-статус у застосунку (rule 422,
// conflict 409, forbidden 403, not_found 404) — це частина контракту, а не
// залежність від веб-шару.

export type ErrorKind =
  'rule' | 'conflict' | 'forbidden' | 'not_found' | 'unauthenticated';

export class ProjectsError extends Error {
  readonly code: string = 'projects_error';
  readonly kind: ErrorKind;

  constructor(message: string, options: { kind?: ErrorKind } = {}) {
    super(message);
    this.name = new.target.name;
    this.kind = options.kind ?? 'rule';
  }
}

export class SubmissionError extends ProjectsError {
  override readonly code = 'submission_rejected';
}

export class ReviewError extends ProjectsError {
  override readonly code = 'review_rejected';
}

export class ProjectNotFoundError extends ProjectsError {
  override readonly code = 'not_found';

  constructor(id: number) {
    super(`проєкт ${id} не знайдено`, { kind: 'not_found' });
  }
}
