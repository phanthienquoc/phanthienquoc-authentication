# Project Memory

## Pull request and CI operating rule

- Implement changes on a dedicated branch; never commit directly to `master`.
- Open a pull request for every code or configuration change.
- Run and inspect the pull request's required CI checks.
- Merge autonomously only when all required CI checks have completed successfully (green).
- If CI fails, inspect the failing job and logs, fix the root cause on the same PR branch, and wait for a fresh successful CI run before merging.
- Never bypass, weaken, or skip required checks to force a merge.
- After merging, record the PR URL, merge commit SHA, and relevant deployment/release status in the project activity notes.
- A green CI run validates the PR; it does not by itself mean an image has been published or production has been deployed. Verify those stages separately.

## GHCR immutable image preflight

- Treat immutable image tags as write-once.
- Before publishing, verify whether both the source-SHA tag and release tag already exist.
- Treat a confirmed missing manifest (including Docker Buildx's plain `not found` response) as absent.
- Fail closed for authentication, authorization, repository-level, and transport errors. Never interpret those failures as proof that a tag is absent.
- If an immutable tag already exists, do not overwrite it; promote/use the existing digest instead.
