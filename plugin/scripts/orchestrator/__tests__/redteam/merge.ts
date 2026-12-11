// =============================================================
// redteam/merge.ts: `ravenseat merge <id>` on a project() fixture, for the scenarios that merge.
//
// WHY its own file (PICK-GATEWAY-4): the test picker reads text. While project() held this helper, every test that
// imports the shared fixture (about 50) reached the whole merge command; now only the tests that merge import it.
// =============================================================
import path from 'node:path';
import type { project } from './project';

/**
 * Merges a task in the fixture's repo. The scratchpad is the one cloud collect uses itself (collectOne in the cloud
 * command). Never the worktree: the merge removes it, and the gates' log would then have nowhere to go.
 */
export const merge = (p: Pick<ReturnType<typeof project>, 'run' | 'folder'>, id: string) =>
  p.run('merge', id, '--scratchpad', path.join(p.folder, 'collect', id));
