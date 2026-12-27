// =============================================================
// reviewerReport.ts: the chosen reviewers of a received task reported on its last package (DELTA-UNSEEN-1).
//
// For a temporary queue in `folder` with times.jsonl and transcripts/ (QUEUE_TIME_LOG, QUEUE_TRANSCRIPTS). Each reviewer in
// review_reviewers gets what a real one leaves: a done row in the time log and a transcript whose first message carries
// the review binding of that package. Without it the next fix round's package is not the small delta.
// =============================================================
import fs from 'node:fs';
import path from 'node:path';

/* eslint-disable-next-line @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const RI = require('../../../../plugin/scripts/orchestrator/lib/reviewItems.js') as any;

/** `client`: they ran in that client instead, which leaves a report file in the review package and no transcript. */
export function reviewersReported(folder: string, { id = 'A', client = '' } = {}) {
  const answer = 'FINDINGS H=0 M=0 L=0';
  const queue = JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')) as { tasks: { id: string; review_package?: string }[] };
  const task = queue.tasks.find((t) => t.id === id);
  const { required, sha, round } = RI.gateOf(task);
  if (client) {
    for (const type of required as string[])
      fs.writeFileSync(path.join(String(task?.review_package), `review-${type}-${client}.md`), `${RI.bindingLine({ sha, round })}\n\n${answer}\n`);
    return;
  }
  const dir = path.join(folder, 'transcripts', 'sess-1', 'subagents');
  fs.mkdirSync(dir, { recursive: true });
  for (const type of required as string[]) {
    const agent = `${type}-${round}-${String(sha).slice(0, 8)}`;
    const row = { time: new Date().toISOString(), wave: 'queue', track: id, event: 'done', agent_id: agent, agent_type: type, tokens: { input: 1, output: 1 } };
    fs.appendFileSync(path.join(folder, 'times.jsonl'), `${JSON.stringify(row)}\n`);
    const rows = [
      { type: 'user', message: { content: `Review rev-${id}. ${RI.bindingLine({ sha, round })}` } },
      { type: 'assistant', message: { content: [{ type: 'text', text: answer }] } },
    ];
    fs.writeFileSync(path.join(dir, `agent-${agent}.jsonl`), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  }
}
