# OWN-2: new test files count as owned at merge

Owner 06.12 approved this from research (data, read the source section first): C:/prosjekter/claude-cowie-qeue/plans/task-format-research-2026-12-06.md (plans/ is gitignored; read it by absolute path). Owner principle: long-proven SE practice over LLM tricks; no bloat.

## The spec from the report
2. **OWN-2: new test files count as owned at merge (P1).** Class D+ (it changes a guard), about 30 content minutes,
   with reviewer-security. Owned files: `plugin/scripts/orchestrator/lib/mergeGuard.js`,
   `plugin/scripts/orchestrator/lib/__tests__/mergeGuard.test.ts`, `plugin/scripts/orchestrator/lib/queueConfig.js`
   (test location default), `plugin/scripts/orchestrator/lib/settings/guards.js`, `plugin/docs/queue.md`,
   `CHANGELOG.md`. Depends on OWN-1 (both touch `queueConfig.js`). Acceptance: "an added `lib/__tests__/x.test.ts`
   on a task that owns a non-test file merges without stop or drift (test)"; "a modified existing test file still
   drifts or stops (test)"; "an added file under `.claude/`, `plugin/hooks/` or `.github/` still stops, also when

Red first per acceptance line. CHANGELOG one line. Targeted tests only (at most about 20 files per call; FR-27). New test files for your own code count as yours: list every new file in track-result.md.
