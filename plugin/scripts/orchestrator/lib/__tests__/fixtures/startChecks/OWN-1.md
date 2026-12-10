# OWN-1: one ownership source and a trustworthy PS-1

Owner 06.12 approved this from research (data, read the source section first): C:/prosjekter/claude-cowie-qeue/plans/task-format-research-2026-12-06.md (plans/ is gitignored; read it by absolute path). Owner principle: long-proven SE practice over LLM tricks; no bloat.

## The spec from the report
1. **OWN-1: one ownership source and a trustworthy PS-1 (P2 + P3).** Class K, about 75 content minutes.
   Owned files: `plugin/scripts/orchestrator/lib/startChecks.js`,
   `plugin/scripts/orchestrator/lib/__tests__/startChecks.test.ts`, `plugin/scripts/orchestrator/lib/queueConfig.js`
   (the `planChecks.ownershipProse` default only), `plugin/scripts/orchestrator/lib/settings/plans.js` (the settings
   row), `plugin/docs/mission-template.md` (one line: do not restate ownership in prose),
   `plugin/skills/add-to-queue/SKILL.md` (step 3, one line), `plugin/docs/queue.md` (checks section), `CHANGELOG.md`.
   Acceptance: "EFF-0a and EFF-0b missions as fixtures give one ownership-prose line naming the unowned phrases
   (test: startChecks.test.ts)"; "the 6 current mission fixtures give at most 6 PS-1 paths, none of them already
   owned by suffix (test)"; "refuse mode stops add with the line; warn mode stores the task (test)".
   Red first: today's EFF-0a/EFF-0b missions as fixtures.


Red first per acceptance line. CHANGELOG one line. Targeted tests only (at most about 20 files per call; FR-27). New test files for your own code count as yours: list every new file in track-result.md.
