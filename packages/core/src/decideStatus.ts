import type { CheckStatus, Evidence } from "./index.ts";

/**
 * Decides the status of a claim from its evidence.
 *
 * Only machine evidence decides a status; model evidence alone leaves the claim
 * unverified. A machine refutation wins over machine support, because one solid
 * counter-proof disproves the claim even when another check supports it.
 */
export function decideStatus(evidence: ReadonlyArray<Evidence>): CheckStatus {
  const machineEvidence = evidence.filter((item) => item.source === "machine");
  if (machineEvidence.some((item) => item.relation === "refutes")) {
    return "failed";
  }
  return machineEvidence.some((item) => item.relation === "supports") ? "verified" : "unverified";
}
