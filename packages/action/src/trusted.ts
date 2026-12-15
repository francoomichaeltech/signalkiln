import type { CheckStatus } from "@signalkiln/core";

/**
 * Input for the trusted entrypoint. This entrypoint runs with secrets and
 * repository access; it must never check out or run pull request code.
 */
export interface TrustedRunInput {
  readonly repository: string;
  readonly issueNumber: number;
}

export interface TrustedRunResult {
  readonly status: CheckStatus;
  readonly summary: string;
}

/**
 * Runs the trusted part of SignalKiln. Not implemented yet: this scaffold only
 * fixes the contract.
 */
export async function run(_input: TrustedRunInput): Promise<TrustedRunResult> {
  throw new Error(
    "The trusted entrypoint is not implemented yet. It will arrive in a later change.",
  );
}
