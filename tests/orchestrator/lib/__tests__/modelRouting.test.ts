// =============================================================
// modelRouting.test.ts: provider-agnostic per-task and per-class model & effort routing (SEAM-1, lib/modelRouting.js).
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports */
const MR = require('../../../../plugin/scripts/orchestrator/lib/modelRouting.js');
const MD = require('../../../../plugin/scripts/orchestrator/lib/logic/missionDescriptor.js');
const V = require('../../../../plugin/scripts/orchestrator/lib/logic/validate.js');
const TF = require('../../../../plugin/scripts/orchestrator/lib/taskFields.js');
const CL = require('../../../../plugin/scripts/orchestrator/lib/clients/index.js');
/* eslint-enable @typescript-eslint/no-require-imports */

describe('lib/modelRouting.js (SEAM-1)', () => {
  it('accepts provider-agnostic model identifiers and effort tiers, and rejects invalid values', () => {
    for (const model of ['sonnet', 'opus', 'gpt-5.2', 'pro', 'flash', 'bedrock/anthropic.claude-3-7', 'openai:o3@2026']) {
      expect(MR.modelErrors({ model }), model).toEqual([]);
    }
    expect(MR.modelErrors({ model: null })).toEqual([]);
    expect(MR.modelErrors({ model: '' })).toEqual([]);
    expect(MR.modelErrors({ model: 42 }).length).toBe(1);
    expect(MR.modelErrors({ model: 'has spaces' }).length).toBe(1);
    expect(MR.modelErrors({ model: '-leading-dash' }).length).toBe(1);

    for (const effort of ['low', 'medium', 'high', 'max', 'HIGH']) {
      expect(MR.effortErrors({ effort }), effort).toEqual([]);
    }
    expect(MR.effortErrors({ effort: null })).toEqual([]);
    expect(MR.effortErrors({ effort: 'ultra' }).length).toBe(1);
    expect(MR.effortErrors({ effort: 3 }).length).toBe(1);
  });

  it('normalizes model and effort and removes empty entries', () => {
    const t: Record<string, unknown> = { id: 'T1', model: '  gpt-5  ', effort: ' HIGH ' };
    MR.normalizeModelAndEffort(t);
    expect(t).toEqual({ id: 'T1', model: 'gpt-5', effort: 'high' });

    const empty: Record<string, unknown> = { id: 'T2', model: '   ', effort: null };
    MR.normalizeModelAndEffort(empty);
    expect(empty).toEqual({ id: 'T2' });
  });

  it('resolves model and effort with precedence: task > models.byClass / effortByClass > class default', () => {
    const models = {
      track: 'sonnet',
      byClass: {
        K: 'haiku',
        D: { model: 'pro', effort: 'high' },
        'D+': { model: 'opus', effort: 'max' },
      },
      effortByClass: {
        K: 'low',
        D: 'medium',
      },
    };

    expect(MR.resolveTaskRouting({ class: 'K' }, models)).toEqual({ model: 'haiku', effort: 'low', explicitEffort: 'low' });
    expect(MR.resolveTaskRouting({ class: 'D' }, models)).toEqual({ model: 'pro', effort: 'medium', explicitEffort: 'medium' });
    expect(MR.resolveTaskRouting({ class: 'D+' }, models)).toEqual({ model: 'opus', effort: 'max', explicitEffort: 'max' });
    expect(MR.resolveTaskRouting({ class: 'K', model: 'gpt-5', effort: 'high' }, models)).toEqual({
      model: 'gpt-5',
      effort: 'high',
      explicitEffort: 'high',
    });
    expect(MR.resolveTaskRouting({ class: 'K' }, {})).toEqual({ model: null, effort: 'medium', explicitEffort: null });
    expect(MR.resolveTaskRouting({ class: 'D+' }, {})).toEqual({ model: null, effort: 'high', explicitEffort: null });
  });

  it('keeps default tasks byte-identical on dispatch lines and queue-fill.json, and prints model/effort only when explicit', () => {
    const claude = CL.clientFor('claude');
    const baseTask = { id: 'K1', title: 'Plain', domain: 'core', class: 'K', mission: 'Work.' };
    const defRoute = MR.resolveTaskRouting(baseTask, {});
    const defDesc = MD.missionDescriptor(baseTask, {
      client: 'claude',
      promptFile: 'prompt-K1.md',
      model: defRoute.model,
      effort: defRoute.effort,
      explicitEffort: defRoute.explicitEffort,
    });
    expect(defDesc).not.toHaveProperty('explicit_effort');
    expect(claude.agentLabel(defDesc)).not.toContain('effort=');
    expect(claude.startLine(defDesc)).not.toContain('effort=');
    expect(claude.resumeLine(defDesc)).not.toContain('effort=');
    expect(claude.sameTurnBlock([claude.dispatch(defDesc)]).join('\n')).not.toContain('effort=');
    const defEntry = claude.fillEntry(defDesc);
    expect(defEntry).not.toHaveProperty('task_model');
    expect(defEntry).not.toHaveProperty('effort');

    // Explicit Claude alias + effort: both printed on agent lines.
    const explicitTask = { ...baseTask, id: 'K2', model: 'sonnet', effort: 'high' };
    const expRoute = MR.resolveTaskRouting(explicitTask, {});
    const expDesc = MD.missionDescriptor(explicitTask, {
      client: 'claude',
      promptFile: 'prompt-K2.md',
      model: expRoute.model,
      effort: expRoute.effort,
      explicitEffort: expRoute.explicitEffort,
    });
    expect(claude.agentLabel(expDesc)).toContain('model=sonnet');
    expect(claude.agentLabel(expDesc)).toContain('effort=high');
    expect(claude.startLine(expDesc)).toContain('model=sonnet · effort=high');
    expect(claude.resumeLine(expDesc)).toContain('model=sonnet · effort=high');
    expect(claude.sameTurnBlock([claude.dispatch(expDesc)]).join('\n')).toContain('model=sonnet · effort=high');
    expect(claude.fillEntry(expDesc)).toMatchObject({ model: 'sonnet', effort: 'high' });
    expect(claude.fillEntry(expDesc)).not.toHaveProperty('task_model');

    // Arbitrary provider-neutral model string: filtered from Claude Agent line, preserved as task_model in queue-fill.json.
    const customTask = { ...baseTask, id: 'K3', model: 'bedrock/claude-sonnet-4', effort: 'max' };
    const customRoute = MR.resolveTaskRouting(customTask, {});
    const customDesc = MD.missionDescriptor(customTask, {
      client: 'claude',
      promptFile: 'prompt-K3.md',
      model: customRoute.model,
      effort: customRoute.effort,
      explicitEffort: customRoute.explicitEffort,
    });
    expect(claude.dispatch(customDesc).model).toBeNull();
    expect(claude.agentLabel(customDesc)).not.toContain('bedrock');
    expect(claude.agentLabel(customDesc)).toContain('effort=max');
    expect(claude.fillEntry(customDesc)).toMatchObject({ model: null, task_model: 'bedrock/claude-sonnet-4', effort: 'max' });
  });

  it('threads resolved model and effort into missionDescriptor and validate recognizes the fields', () => {
    const task = {
      id: 'R1',
      title: 'Routed task',
      domain: 'core',
      class: 'K',
      mission: 'Do the work.',
      model: 'gpt-5',
      effort: 'high',
    };
    expect(V.validate(task, [])).toEqual([]);
    expect(TF.unknownFields(task)).toEqual([]);
  });
});
