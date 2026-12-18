import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

// The docs page reads the three workflow files out of docs/install.md and the
// inputs out of action.yml at build time, so the website can never drift from
// the repository. The parsers are pure and take the file text.

export interface WorkflowFile {
  /** The workflow path as written in docs/install.md. */
  readonly path: string;
  /** The workflow YAML, verbatim from the install guide. */
  readonly content: string;
}

const WORKFLOW_HEADING_PATTERN = /^##[^\n]*`(\.github\/workflows\/[^`]+)`/gm;
const YAML_FENCE_PATTERN = /```yaml\r?\n([\s\S]*?)```/;

/**
 * Extracts every workflow file referenced by a docs/install.md heading,
 * together with its first fenced YAML block. Pure.
 */
export function workflowsFromInstallDoc(markdown: string): WorkflowFile[] {
  const workflows: WorkflowFile[] = [];
  for (const heading of markdown.matchAll(WORKFLOW_HEADING_PATTERN)) {
    const path = heading[1];
    const afterHeading = markdown.slice((heading.index ?? 0) + heading[0].length);
    const fence = YAML_FENCE_PATTERN.exec(afterHeading);
    if (path !== undefined && fence !== null) {
      workflows.push({ path, content: (fence[1] ?? "").replace(/\n$/, "") });
    }
  }
  return workflows;
}

export interface ActionInput {
  readonly name: string;
  readonly description: string;
  /** The default column: the default, Required, or None. */
  readonly default: string;
}

function stripQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * Reads the input names, descriptions, defaults and required flags out of an
 * action.yml text. Pure; only the flat inputs block of action.yml is
 * supported, which is all SignalKiln uses.
 */
export function inputsFromActionYaml(yaml: string): ActionInput[] {
  const lines = yaml.split(/\r?\n/);
  const inputsStart = lines.findIndex((line) => /^inputs:\s*$/.test(line));
  if (inputsStart === -1) {
    return [];
  }
  const inputs: ActionInput[] = [];
  let current: {
    name: string;
    description: string;
    default: string | null;
    required: boolean;
  } | null = null;
  for (let index = inputsStart + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (/^\S/.test(line)) {
      break;
    }
    const nameMatch = /^ {2}([A-Za-z0-9-]+):\s*$/.exec(line);
    if (nameMatch !== null) {
      if (current !== null) {
        inputs.push(finishInput(current));
      }
      current = { name: nameMatch[1] ?? "", description: "", default: null, required: false };
      continue;
    }
    if (current === null) {
      continue;
    }
    const field = /^ {4}([A-Za-z-]+):\s*(.*)$/.exec(line);
    if (field === null) {
      continue;
    }
    const key = field[1] ?? "";
    const value = field[2] ?? "";
    if (key === "description") {
      current.description = stripQuotes(value);
    }
    if (key === "default") {
      current.default = stripQuotes(value);
    }
    if (key === "required" && value.trim() === "true") {
      current.required = true;
    }
  }
  if (current !== null) {
    inputs.push(finishInput(current));
  }
  return inputs;
}

function finishInput(input: {
  readonly name: string;
  readonly description: string;
  readonly default: string | null;
  readonly required: boolean;
}): ActionInput {
  return {
    name: input.name,
    description: input.description,
    default: input.default !== null ? input.default : input.required ? "Required" : "None",
  };
}

/** The repository root, three levels above apps/web. */
function repositoryRoot(): string {
  return resolve(process.cwd(), "..", "..");
}

/** Reads docs/install.md at build time. */
export async function readInstallDoc(): Promise<string> {
  return readFile(join(repositoryRoot(), "docs", "install.md"), "utf8");
}

/** Reads action.yml at build time. */
export async function readActionYaml(): Promise<string> {
  return readFile(join(repositoryRoot(), "action.yml"), "utf8");
}
