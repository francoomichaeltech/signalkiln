# Security policy

## Supported versions

| Version | Supported |
| ------- | --------- |
| v1      | Yes       |

## Reporting a vulnerability

Report vulnerabilities privately through the repository Security tab: open the
Security tab and select "Report a vulnerability" to start a private advisory. Do
not open a public issue for a security problem.

Please include the affected version, a description of the issue, and the steps or
inputs that trigger it.

## Scope

In scope:

- The two-lane design: the trusted jobs hold the model key and must never check
  out or run pull request code, and the untrusted jobs must never see secrets or a
  write token.
- Artifact handling: results passed between the lanes must be size-capped,
  schema-checked and accepted only for an open pull request at the matching head
  commit.
- Prompt injection in issue or pull request text that changes a check status.
- Secret exposure in logs, the Evidence Card, artifacts or committed files.

## Security model

- The model proposes; code decides. A status can only be set by code from machine
  evidence, so report text must never be able to set a status directly.
- Contributor text is untrusted data, never instructions, and reaches the model
  only inside delimited blocks.
- The untrusted workflow has no secrets, a read-only token, no network access and
  memory and time limits.
