import type { Metadata } from "next";
import Band from "@/components/Band";
import CopyButton from "@/components/CopyButton";
import DocsToc, { type TocGroup } from "@/components/DocsToc";
import { MODES, PERMISSIONS } from "@/lib/content";
import {
  inputsFromActionYaml,
  readActionYaml,
  readInstallDoc,
  workflowsFromInstallDoc,
} from "@/lib/docs";
import styles from "./Docs.module.css";

export const metadata: Metadata = {
  title: "Documentation",
  description:
    "Install SignalKiln in a repository, understand what each job does, and fix common problems.",
  alternates: { canonical: "/docs" },
  openGraph: {
    title: "SignalKiln documentation",
    description:
      "Install SignalKiln in a repository, understand what each job does, and fix common problems.",
    type: "website",
  },
};

const TOC: ReadonlyArray<TocGroup> = [
  {
    heading: "Get started",
    entries: [
      { id: "overview", title: "Overview" },
      { id: "requirements", title: "Requirements" },
      { id: "quick-start", title: "Quick start" },
    ],
  },
  {
    heading: "Reference",
    entries: [
      { id: "workflows", title: "Workflows" },
      { id: "modes", title: "Modes" },
      { id: "inputs", title: "Inputs" },
      { id: "permissions", title: "Permissions" },
      { id: "policy", title: "Policy file" },
    ],
  },
  {
    heading: "Operations",
    entries: [
      { id: "security", title: "Security model" },
      { id: "troubleshooting", title: "Troubleshooting" },
      { id: "remove", title: "Removing SignalKiln" },
    ],
  },
];

export default async function DocsPage() {
  const installDoc = await readInstallDoc();
  const actionYaml = await readActionYaml();
  const workflows = workflowsFromInstallDoc(installDoc);
  const inputs = inputsFromActionYaml(actionYaml);

  return (
    <>
      <Band>
        <div className={`section ${styles.head}`}>
          <h1 className={styles.title}>Documentation</h1>
          <p className={styles.lede}>
            Install SignalKiln in a repository, understand what each job does, and fix common
            problems.
          </p>
        </div>
      </Band>
      <Band>
        <div className={styles.layout}>
          <DocsToc groups={TOC} />
          <div className={styles.doc}>
            <section id="overview" className={styles.section}>
              <h2>Overview</h2>
              <p>
                SignalKiln is a GitHub Action. It runs on your own runners whenever an issue is
                opened or edited, or a pull request is opened or updated, and keeps one Evidence
                Card comment up to date on that item.
              </p>
              <p>
                Each check ends as Verified, Failed, or Unverified. Verified and Failed need machine
                evidence: a file found, a commit matched, an exit code, or a test result. Everything
                else is Unverified, with the reason written on the card.
              </p>
            </section>

            <section id="requirements" className={styles.section}>
              <h2>Requirements</h2>
              <ul>
                <li>A GitHub repository with Actions enabled</li>
                <li>An API key for Fireworks or another OpenAI-compatible model provider</li>
                <li>
                  For reproduction and pull request integrity: a Python project that installs with
                  pip
                </li>
              </ul>
            </section>

            <section id="quick-start" className={styles.section}>
              <h2>Quick start</h2>
              <ol>
                <li>
                  <b>Add the model key.</b> In Settings, Secrets and variables, Actions, create the
                  secret SIGNALKILN_LLM_API_KEY.
                </li>
                <li>
                  <b>Allow the actions.</b> If your repository limits which actions may run, allow
                  francoomichaeltech/signalkiln, actions/checkout, actions/upload-artifact, and
                  actions/download-artifact.
                </li>
                <li>
                  <b>Add the three workflows</b> below to .github/workflows on your default branch.
                </li>
                <li>
                  <b>Open an issue.</b> The card appears within a minute or two and is edited in
                  place on every change.
                </li>
              </ol>
            </section>

            <section id="workflows" className={styles.section}>
              <h2>Workflows</h2>
              <p>
                Three files keep secrets away from contributor code. The full reference is in
                docs/install.md in the repository.
              </p>
              {workflows.map((workflow) => (
                <div key={workflow.path} className={styles.codebox}>
                  <div className={styles.codeboxHead}>
                    <span>{workflow.path}</span>
                    <CopyButton text={workflow.content} />
                  </div>
                  <pre>{workflow.content}</pre>
                </div>
              ))}
              <div className={styles.callout}>
                <b>Note.</b> workflow_run workflows only run from the default branch, so
                signalkiln-pr-report.yml must be merged there before pull request cards appear.
              </div>
            </section>

            <section id="modes" className={styles.section}>
              <h2>Modes</h2>
              <div className="tableWrap">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Mode</th>
                      <th scope="col">Event</th>
                      <th scope="col">Secrets</th>
                      <th scope="col">What it does</th>
                    </tr>
                  </thead>
                  <tbody>
                    {MODES.map((entry) => (
                      <tr key={entry.mode}>
                        <td className="mono">{entry.mode}</td>
                        <td>{entry.event}</td>
                        <td>{entry.secrets}</td>
                        <td>{entry.does}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section id="inputs" className={styles.section}>
              <h2>Inputs</h2>
              <div className="tableWrap">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Input</th>
                      <th scope="col">Default</th>
                      <th scope="col">Description</th>
                    </tr>
                  </thead>
                  <tbody>
                    {inputs.map((input) => (
                      <tr key={input.name}>
                        <td className="mono">{input.name}</td>
                        <td className="mono">{input.default}</td>
                        <td>{input.description}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className={styles.afterTable}>
                Inputs for a different base URL, the response format, and the card author are listed
                in action.yml.
              </p>
            </section>

            <section id="permissions" className={styles.section}>
              <h2>Permissions</h2>
              <div className="tableWrap">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Job</th>
                      <th scope="col">Permissions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {PERMISSIONS.map((entry) => (
                      <tr key={entry.job}>
                        <td>{entry.job}</td>
                        <td>{entry.permissions}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section id="policy" className={styles.section}>
              <h2>Policy file</h2>
              <p>
                A .signalkiln.yml file in the repository root sets which checks run, the labels
                SignalKiln may manage, when to ask the contributor for evidence, and a budget cap
                for model calls. An example file is in the repository.
              </p>
            </section>

            <section id="security" className={styles.section}>
              <h2>Security model</h2>
              <ul>
                <li>The trusted jobs hold the model key and never check out pull request code.</li>
                <li>
                  The untrusted jobs run contributor code with no secrets and a read-only token.
                  Dependencies install first; tests and scripts then run with the network disabled,
                  under memory and time limits, as a non-root user.
                </li>
                <li>
                  The result artifact is capped at 64 KB (1 MB for the archive), parsed with a
                  strict schema, and accepted only for an open pull request whose head commit
                  matches the run.
                </li>
                <li>
                  Report text reaches the model as delimited data. Statuses are set only by code.
                </li>
              </ul>
            </section>

            <section id="troubleshooting" className={styles.section}>
              <h2>Troubleshooting</h2>
              <h3>No card appears</h3>
              <p>
                Check the Actions tab. If the run says an action is not allowed, add the four
                actions to the allowlist in Settings, Actions.
              </p>
              <h3>Pull requests get no card</h3>
              <p>
                Make sure signalkiln-pr-report.yml is on the default branch. workflow_run jobs never
                run from other branches.
              </p>
              <h3>The reproduction row says not attempted</h3>
              <p>
                The card gives the reason: the project is not Python, no reported version was found,
                or no valid script was written after three attempts.
              </p>
              <h3>A check says the model hit the token limit</h3>
              <p>
                Very long reports can exceed the limit. The check stays Unverified. Shortening the
                report or adding the exact steps helps.
              </p>
            </section>

            <section id="remove" className={styles.section}>
              <h2>Removing SignalKiln</h2>
              <p>
                Delete the three workflow files and the secret. Existing cards remain as ordinary
                comments, and you can remove its labels from the Labels page.
              </p>
            </section>
          </div>
        </div>
      </Band>
    </>
  );
}
