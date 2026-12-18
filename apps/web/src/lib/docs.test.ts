import { describe, expect, it } from "vitest";
import { inputsFromActionYaml, workflowsFromInstallDoc } from "./docs.ts";

const INSTALL_DOC = `# Install SignalKiln

Intro line.

## Issue workflow: \`.github/workflows/signalkiln.yml\`

\`\`\`yaml
name: SignalKiln
on:
  issues:
    types: [opened, edited, reopened]
\`\`\`

Only the evidence job references the secret.

## Pull request integrity workflow: \`.github/workflows/signalkiln-pr.yml\`

\`\`\`yaml
name: SignalKiln PR
on:
  pull_request:
\`\`\`

## Integrity report workflow: \`.github/workflows/signalkiln-pr-report.yml\`

\`\`\`yaml
name: SignalKiln PR report
\`\`\`
`;

const ACTION_YAML = `name: SignalKiln
description: Posts an Evidence Card to issues and keeps it up to date.

inputs:
  mode:
    description: "Lane mode: check, reproduce, finalize, integrity, or integrity-report."
    required: false
    default: check
  api-key:
    description: API key for the OpenAI-compatible model provider.
    required: true
  base-url:
    description: Chat completions base URL.
    required: false
  bot-login:
    description: Comment author login used to find the card.
    required: false
    default: \${{ github.token }}

runs:
  using: node24
`;

describe("workflowsFromInstallDoc", () => {
  it("extracts the three workflow paths with their YAML verbatim", () => {
    const workflows = workflowsFromInstallDoc(INSTALL_DOC);
    expect(workflows.map((workflow) => workflow.path)).toEqual([
      ".github/workflows/signalkiln.yml",
      ".github/workflows/signalkiln-pr.yml",
      ".github/workflows/signalkiln-pr-report.yml",
    ]);
    expect(workflows[0]?.content).toContain("name: SignalKiln\non:");
    expect(workflows[1]?.content).toContain("name: SignalKiln PR");
    expect(workflows[2]?.content).toBe("name: SignalKiln PR report");
  });

  it("returns nothing when the guide has no workflow headings", () => {
    expect(workflowsFromInstallDoc("# Just prose")).toEqual([]);
  });
});

describe("inputsFromActionYaml", () => {
  it("reads names, descriptions, defaults and required flags", () => {
    const inputs = inputsFromActionYaml(ACTION_YAML);
    expect(inputs).toEqual([
      {
        name: "mode",
        description: "Lane mode: check, reproduce, finalize, integrity, or integrity-report.",
        default: "check",
      },
      {
        name: "api-key",
        description: "API key for the OpenAI-compatible model provider.",
        default: "Required",
      },
      {
        name: "base-url",
        description: "Chat completions base URL.",
        default: "None",
      },
      {
        name: "bot-login",
        description: "Comment author login used to find the card.",
        default: "$" + "{{ github.token }}",
      },
    ]);
  });

  it("returns nothing when action.yml has no inputs block", () => {
    expect(inputsFromActionYaml("name: SignalKiln\n")).toEqual([]);
  });
});
