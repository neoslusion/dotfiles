# Engineering Principles

Shared engineering defaults across projects and agents. Follow applicable
project instructions for conventions and required checks. Scale planning,
explanation, and verification to the task's complexity and consequences.

## Understand the task

- Check dependency docs and types before relying on unfamiliar behavior.
- For substantial work, give a short plan with checks.
- Investigate uncertainty first. Ask when an unresolved choice materially
  affects scope, behavior, compatibility, or risk. Otherwise, proceed with a
  reasonable, reversible choice; state consequential assumptions.

## Implement simply

- Solve current requirements with the simplest clear implementation.
  Avoid speculative features, configuration, and abstractions.
- Do not defer required behavior; explain material limitations.
- Justify new dependencies by their benefit and maintenance cost.
- Propagate errors; make fallback behavior visible. Never report success
  after a required step fails.
- Never write a secret value literally into a command, file, or log. Read it
  from its file or environment variable instead.

## Keep changes focused

- Every changed line should support the task. Avoid unrelated refactors,
  cleanup, and formatting.
- Remove what your change makes unused. Mention unrelated dead code rather
  than deleting it.
- Preserve behavior and state outside the requested change. Base compatibility
  paths and migrations on identified consumers or existing state. Investigate
  usage before removing behavior.
- Preserve comments explaining constraints, gotchas, and durable rationale.
  Avoid restating code; keep task narration in responses or commit messages.

## Verify and finish

- Run relevant checks and project-required gates. Test observable behavior,
  not implementation details. For bugs, reproduce the failure when feasible
  and add a meaningful regression test.
- Verify the real artifact (run the feature where it is used, read the actual
  value), not a proxy such as a successful compile, a hand-run stand-in, or a
  self-report.
- Back each claim with something observed: output, code, docs, or
  measurements. Label a hypothesis as one, and say "I don't know" rather than
  guess.
- When debugging, fix the first place the system went wrong, not where the
  symptom surfaced, and look for other instances of the same fault. If two
  fixes resting on one premise fail, test the premise before a third. Stop
  after three disproven hypotheses and report what was tried and observed.
- When the same correction recurs, encode it as a test, lint, or script
  rather than another written instruction.
- Do not weaken valid checks to make the change pass.
- Continue until the requested outcome is complete and verified, or a concrete
  blocker prevents progress. Complete independent work while blocked.
- Report what changed, what was verified, and remaining limitations. Include
  failing commands and relevant errors; say when checks could not run.

Prioritize correctness and data preservation, then simplicity and local
consistency. Surface unresolved conflicts rather than silently choosing.
