import { type Bm25Document, createBm25Index } from "@signalkiln/core/dupes";

export type RetrievalMode = "rrf" | "bm25";

export interface RetrievalQuery {
  readonly title: string;
  readonly body: string;
}

export interface RetrievalOptions {
  /** Only issues created strictly before this timestamp are ranked. */
  readonly before: string;
  readonly k: number;
}

export interface Retriever {
  /** Ranked issue numbers, best first. Pure. */
  retrieve(query: RetrievalQuery, options: RetrievalOptions): ReadonlyArray<number>;
}

// Reciprocal rank fusion constant from the standard RRF formulation.
const RRF_CONSTANT = 60;
// How deep each ranker is asked before fusion; comfortably above k=20.
const FUSION_DEPTH = 50;

const EXCEPTION_NAME_PATTERN = /\b[A-Z][A-Za-z0-9]*(?:Error|Exception|Warning)\b/g;
const FILE_PATH_PATTERN =
  /[\w.-]+\/[\w./-]+|\b[\w.-]+\.(?:py|js|ts|tsx|jsx|json|md|toml|cfg|ini|yml|yaml|rs|go|java|c|h|cpp|hpp)\b/g;
const CODE_IDENTIFIER_PATTERN =
  /\b[a-zA-Z_][a-zA-Z0-9_]*\(\)|\b[a-z][a-z0-9]*_[a-z0-9_]+\b|\b[a-z][a-z0-9]*(?:[A-Z][a-z0-9]*)+\b/g;
const ERROR_LINE_PATTERN =
  /\b(?:error|exception|traceback|fatal|failed|failure|raise[ds]?|warning)\b/i;

/**
 * Extracts the "signals" field for the third BM25 ranker: exception names,
 * file paths, code identifiers and error lines found in the text. Pure.
 */
export function extractSignals(text: string): string {
  const signals = new Set<string>();
  for (const pattern of [EXCEPTION_NAME_PATTERN, FILE_PATH_PATTERN, CODE_IDENTIFIER_PATTERN]) {
    for (const match of text.matchAll(pattern)) {
      const value = match[0];
      if (value !== undefined) {
        signals.add(value);
      }
    }
  }
  for (const line of text.split("\n")) {
    if (ERROR_LINE_PATTERN.test(line)) {
      const trimmed = line.trim();
      if (trimmed !== "") {
        signals.add(trimmed);
      }
    }
  }
  return [...signals].join(" ");
}

/**
 * Builds a retriever over the corpus. "bm25" is the original single ranker
 * (BM25 over title weight 2 plus body). "rrf" fuses three BM25 rankers over
 * earlier issues only - full text, title only, and the signals field - with
 * reciprocal rank fusion (constant 60). Pure.
 */
export function createRetriever(
  mode: RetrievalMode,
  documents: ReadonlyArray<Bm25Document>,
): Retriever {
  const fullIndex = createBm25Index(documents);
  if (mode === "bm25") {
    return {
      retrieve(query, options) {
        return fullIndex.search(`${query.title}\n${query.body}`, options).map((doc) => doc.number);
      },
    };
  }
  const titleIndex = createBm25Index(documents.map((doc) => ({ ...doc, body: "" })));
  const signalsIndex = createBm25Index(
    documents.map((doc) => ({ ...doc, title: extractSignals(doc.body), body: "" })),
  );
  return {
    retrieve(query, options) {
      const depth = Math.max(options.k, FUSION_DEPTH);
      const rankedLists = [
        fullIndex.search(`${query.title}\n${query.body}`, { before: options.before, k: depth }),
        titleIndex.search(query.title, { before: options.before, k: depth }),
        signalsIndex.search(extractSignals(query.body), { before: options.before, k: depth }),
      ];
      const fused = new Map<number, number>();
      for (const ranked of rankedLists) {
        ranked.forEach((doc, index) => {
          const contribution = 1 / (RRF_CONSTANT + index + 1);
          fused.set(doc.number, (fused.get(doc.number) ?? 0) + contribution);
        });
      }
      return [...fused.entries()]
        .sort((a, b) => b[1] - a[1] || a[0] - b[0])
        .slice(0, options.k)
        .map(([number]) => number);
    },
  };
}
