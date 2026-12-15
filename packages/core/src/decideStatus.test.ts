import { describe, expect, it } from "vitest";
import { decideStatus } from "./decideStatus.ts";
import type { Evidence, EvidenceRelation, EvidenceSource } from "./index.ts";

function makeEvidence(source: EvidenceSource, relation: EvidenceRelation): Evidence {
  return {
    id: `evidence-${source}-${relation}`,
    claimId: "claim-1",
    source,
    relation,
    summary: `Sample ${source} evidence that ${relation} the claim.`,
  };
}

describe("decideStatus", () => {
  it("returns 'verified' when machine evidence supports the claim", () => {
    expect(decideStatus([makeEvidence("machine", "supports")])).toBe("verified");
  });

  it("returns 'failed' when machine evidence refutes the claim", () => {
    expect(decideStatus([makeEvidence("machine", "refutes")])).toBe("failed");
  });

  it("returns 'unverified' when only model evidence supports the claim", () => {
    expect(decideStatus([makeEvidence("model", "supports")])).toBe("unverified");
  });

  it("returns 'unverified' when only model evidence refutes the claim", () => {
    expect(decideStatus([makeEvidence("model", "refutes")])).toBe("unverified");
  });

  it("returns 'unverified' when evidence is empty", () => {
    expect(decideStatus([])).toBe("unverified");
  });

  it("returns 'failed' when machine evidence both supports and refutes the claim", () => {
    expect(
      decideStatus([makeEvidence("machine", "supports"), makeEvidence("machine", "refutes")]),
    ).toBe("failed");
  });
});
