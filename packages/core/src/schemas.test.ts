import { describe, expect, it } from "vitest";
import type { Claim, ClaimEvidenceCard } from "./index.ts";
import {
  checkSchema,
  checkStatusSchema,
  claimEvidenceCardSchema,
  claimSchema,
  evidenceSchema,
} from "./index.ts";

const validClaim: Claim = {
  id: "claim-1",
  text: "The test suite fails on Node 22.",
  source: "issue",
  checkId: "tests-pass",
};

const validEvidence = {
  id: "evidence-1",
  claimId: "claim-1",
  source: "machine",
  relation: "refutes",
  summary: "pnpm test exited with code 0.",
};

describe("claimSchema", () => {
  it("accepts a valid claim and returns it as a Claim", () => {
    const claim: Claim = claimSchema.parse(validClaim);
    expect(claim.text).toBe(validClaim.text);
  });

  it("rejects an empty claim text", () => {
    expect(() => claimSchema.parse({ ...validClaim, text: "" })).toThrow();
  });

  it("rejects an unknown source", () => {
    expect(() => claimSchema.parse({ ...validClaim, source: "email" })).toThrow();
  });
});

describe("evidenceSchema", () => {
  it("accepts valid machine evidence", () => {
    expect(evidenceSchema.parse(validEvidence)).toEqual(validEvidence);
  });

  it("rejects an unknown evidence source", () => {
    expect(() => evidenceSchema.parse({ ...validEvidence, source: "human" })).toThrow();
  });

  it("rejects an unknown relation", () => {
    expect(() => evidenceSchema.parse({ ...validEvidence, relation: "unclear" })).toThrow();
  });
});

describe("checkSchema", () => {
  it("accepts a valid check", () => {
    expect(
      checkSchema.parse({
        id: "tests-pass",
        title: "Test suite passes",
        description: "Runs pnpm test and records the exit code.",
      }),
    ).toBeDefined();
  });

  it("rejects an empty check id", () => {
    expect(() => checkSchema.parse({ id: "", title: "t", description: "d" })).toThrow();
  });
});

describe("checkStatusSchema", () => {
  it("accepts the three statuses", () => {
    expect(checkStatusSchema.parse("verified")).toBe("verified");
    expect(checkStatusSchema.parse("failed")).toBe("failed");
    expect(checkStatusSchema.parse("unverified")).toBe("unverified");
  });

  it("rejects anything else", () => {
    expect(() => checkStatusSchema.parse("VERIFIED")).toThrow();
  });
});

describe("claimEvidenceCardSchema", () => {
  it("round-trips a per-claim card as a ClaimEvidenceCard", () => {
    const card: ClaimEvidenceCard = claimEvidenceCardSchema.parse({
      claim: validClaim,
      evidence: [validEvidence],
      status: "failed",
    });
    expect(card.status).toBe("failed");
    expect(card.evidence).toHaveLength(1);
  });
});
