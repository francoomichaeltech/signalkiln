import type { CheckStatus } from "@signalkiln/core";

/**
 * Input for the untrusted entrypoint. This entrypoint runs with no secrets, a
 * read-only token and no network access, and its artifacts are parsed as
 * untrusted input.
 */
export interface UntrustedRunInput {
  readonly repository: string;
  readonly issueNumber: number;
}

export interface UntrustedRunResult {
  readonly status: CheckStatus;
  readonly summary: string;
}

/**
 * Runs the untrusted part of SignalKiln. Not implemented yet: this scaffold
 * only fixes the contract.
 */
export async function run(_input: UntrustedRunInput): Promise<UntrustedRunResult> {
  throw new Error(
    "The untrusted entrypoint is not implemented yet. It will arrive in a later change.",
  );
}
