/**
 * The duplicate label differs per repository, so each supported repository gets
 * its own entry. Repositories without an entry are never marked duplicate by
 * label.
 */
const DUPLICATE_LABELS: Readonly<Record<string, string>> = {
  "psf/black": "R: duplicate",
  "pypa/pip": "resolution: duplicate",
  "python-poetry/poetry": "status/duplicate",
  "prettier/prettier": "type:duplicate",
  "vitejs/vite": "duplicate",
};

/**
 * The label that marks an issue as a duplicate in the given repository, or
 * undefined when the repository has no configured duplicate label.
 */
export function duplicateLabelFor(repo: string): string | undefined {
  return DUPLICATE_LABELS[repo];
}

export interface DuplicateCheckInput {
  readonly repo: string;
  /** Raw GraphQL StateReason, or null when GitHub does not report one. */
  readonly stateReason: string | null;
  readonly labels: ReadonlyArray<string>;
}

/**
 * An issue counts as a duplicate when GitHub marked it DUPLICATE or when it
 * carries the repository's configured duplicate label.
 */
export function isDuplicateIssue(input: DuplicateCheckInput): boolean {
  if (input.stateReason === "DUPLICATE") {
    return true;
  }
  const duplicateLabel = duplicateLabelFor(input.repo);
  return duplicateLabel !== undefined && input.labels.includes(duplicateLabel);
}
