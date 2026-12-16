import type { Bm25Document } from "@signalkiln/core/dupes";
import { describe, expect, it } from "vitest";
import { createRetriever, extractSignals } from "./retrieval.ts";

describe("extractSignals", () => {
  it("extracts exception names, file paths, identifiers and error lines", () => {
    const signals = extractSignals(
      "In v3.2, calling parse_date() in utils/dates.py raises ValueError: invalid format.",
    );
    expect(signals).toContain("ValueError");
    expect(signals).toContain("utils/dates.py");
    expect(signals).toContain("parse_date()");
    expect(signals).toContain("raises ValueError");
  });

  it("extracts camelCase identifiers and ignores plain prose", () => {
    expect(extractSignals("The formatDate helper returns quietly.")).toContain("formatDate");
    expect(extractSignals("The weather is nice today.")).toBe("");
  });
});

describe("createRetriever", () => {
  const documents: ReadonlyArray<Bm25Document> = [
    {
      number: 1,
      createdAt: "2024-01-01T00:00:00Z",
      title: "parse_date crashes",
      body: "raises ValueError in utils/dates.py",
    },
    {
      number: 2,
      createdAt: "2024-02-01T00:00:00Z",
      title: "unrelated packaging issue",
      body: "The wheel misses a data file.",
    },
    {
      number: 3,
      createdAt: "2024-03-01T00:00:00Z",
      title: "logger drops debug lines",
      body: "Logging at INFO level drops lines.",
    },
  ];

  it("ranks the full-text match first in both modes", () => {
    for (const mode of ["rrf", "bm25"] as const) {
      const ranked = createRetriever(mode, documents).retrieve(
        { title: "parse_date crashes", body: "ValueError utils/dates.py" },
        { before: "2024-04-01T00:00:00Z", k: 5 },
      );
      expect(ranked[0]).toBe(1);
    }
  });

  it("never returns issues created at or after the cutoff", () => {
    for (const mode of ["rrf", "bm25"] as const) {
      const ranked = createRetriever(mode, documents).retrieve(
        { title: "parse_date crashes", body: "ValueError utils/dates.py" },
        { before: "2024-01-01T00:00:00Z", k: 5 },
      );
      expect(ranked).toEqual([]);
    }
  });

  it("fuses the title-only ranker: a title match outranks a body-only mention", () => {
    const docs: ReadonlyArray<Bm25Document> = [
      {
        number: 10,
        createdAt: "2024-01-01T00:00:00Z",
        title: "widget rotation breaks",
        body: "nothing relevant here",
      },
      {
        number: 11,
        createdAt: "2024-01-02T00:00:00Z",
        title: "unrelated",
        body: "widget rotation breaks after the update",
      },
    ];
    const ranked = createRetriever("rrf", docs).retrieve(
      { title: "widget rotation breaks", body: "" },
      { before: "2024-02-01T00:00:00Z", k: 2 },
    );
    expect(ranked).toEqual([10, 11]);
  });

  it("fuses the signals ranker: shared error and path tokens lift a report above a prose match", () => {
    const docs: ReadonlyArray<Bm25Document> = [
      {
        number: 20,
        createdAt: "2024-01-01T00:00:00Z",
        title: "old bug",
        body: "ValueError raised in utils/dates.py by parse_date()",
      },
      {
        number: 21,
        createdAt: "2024-01-02T00:00:00Z",
        title: "invalid format error",
        body: "raised by the parser in a file",
      },
    ];
    const query = {
      title: "crash on startup",
      body: "ValueError: invalid format raised by parse_date() in utils/dates.py",
    };
    const ranked = createRetriever("rrf", docs).retrieve(query, {
      before: "2024-02-01T00:00:00Z",
      k: 2,
    });
    // Full text alone ranks #21 first (title match); the signals ranker puts
    // #20 first, so the fused scores tie and the number tie-break picks #20.
    expect(ranked).toEqual([20, 21]);
    expect(
      createRetriever("bm25", docs).retrieve(query, { before: "2024-02-01T00:00:00Z", k: 2 }),
    ).toEqual([21, 20]);
  });

  it("is deterministic, breaking ties by issue number", () => {
    const twins: ReadonlyArray<Bm25Document> = [
      { number: 31, createdAt: "2024-01-01T00:00:00Z", title: "same text", body: "same body" },
      { number: 30, createdAt: "2024-01-01T00:00:00Z", title: "same text", body: "same body" },
    ];
    for (const mode of ["rrf", "bm25"] as const) {
      const ranked = createRetriever(mode, twins).retrieve(
        { title: "same text", body: "same body" },
        { before: "2024-02-01T00:00:00Z", k: 2 },
      );
      expect(ranked).toEqual([30, 31]);
    }
  });
});
