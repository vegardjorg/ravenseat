// =============================================================
// quotaLabel.test.ts: QUOTA-LABEL-1, the weekly quota percent with its measured/estimated label and the 5-hour window
// on the board (lib/queueMascot.js numbers, the {pq} placeholder) and in the pulse QUOTA line (quotaText, the one
// wording both use). Pure: no process, no files.
//
// Locks: (1) quotaFromForecast passes pctLabel and fiveHour.percent only with a calibrated quota or Claude's reading;
// (2) numbers() puts quota_label and five_hour in the board state, null without a percent; (3) quotaText words
// measured, estimated and no label; (4) the quota-90 phrase fills {pq} with the label and the 5-hour window.
// =============================================================
import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-require-imports, @typescript-eslint/no-explicit-any */
const M = require('../../../../plugin/scripts/orchestrator/lib/queueMascot.js') as any;

const measured = { pct: 41.6, pctSource: 'measured', pctLabel: 'measured, 12 min old', fiveHour: { percent: 29.6, age_min: 12 } };
const estimated = { pct: 55.2, pctSource: 'estimated', pctLabel: 'estimated', fiveHour: null };

describe('QUOTA-LABEL-1: the quota percent with its label and the 5-hour window', () => {
  it('quotaFromForecast: the label and the 5-hour window with the percent; nothing for an uncalibrated estimate', () => {
    expect(M.quotaFromForecast(measured)).toEqual({ quotaPct: 41.6, quotaLabel: 'measured, 12 min old', fiveHourPct: 29.6 });
    expect(M.quotaFromForecast(estimated, { calibrated: true })).toEqual({ quotaPct: 55.2, quotaLabel: 'estimated', fiveHourPct: null });
    expect(M.quotaFromForecast(estimated)).toEqual({ quotaPct: null, quotaLabel: null, fiveHourPct: null });
    expect(M.quotaFromForecast(null)).toEqual({ quotaPct: null, quotaLabel: null, fiveHourPct: null });
  });

  it('numbers: quota_label and five_hour in the board state, null without a percent', () => {
    const t = M.numbers({ tasks: [] }, { events: [], ...M.quotaFromForecast(measured) });
    expect(t).toMatchObject({ quota: 42, quota_label: 'measured, 12 min old', five_hour: 30 });
    const none = M.numbers({ tasks: [] }, { events: [], quotaPct: null, quotaLabel: 'estimated', fiveHourPct: 10 });
    expect(none).toMatchObject({ quota: null, quota_label: null, five_hour: null });
  });

  it('quotaText: measured with the 5-hour window, estimated, and a bare percent', () => {
    const full = M.quotaText({ pct: 41.6, label: 'measured, 12 min old', fiveHour: 29.6 });
    for (const part of ['42 %', 'measured, 12 min old', '30 %']) expect(full).toContain(part);
    const label = M.quotaText({ pct: 55.2, label: 'estimated' });
    for (const part of ['55 %', 'estimated']) expect(label).toContain(part);
    // Without a 5-hour reading there is one percent, and without a label nothing but the percent.
    expect(label.match(/%/g)).toEqual(['%']);
    expect(M.quotaText({ pct: 7 })).toBe('7 %');
    expect(M.quotaText({ pct: null, label: 'estimated' })).toBeNull();
  });

  it('the board phrase: {pq} carries the label and the 5-hour window', () => {
    const t = M.numbers({ tasks: [] }, { events: [], ...M.quotaFromForecast({ ...measured, pct: 91 }) });
    const v = M.common(t, Date.now());
    expect(v.p).toBe(91);
    expect(M.fill('At {pq}.', v)).toBe(`At ${M.quotaText({ pct: 91, label: measured.pctLabel, fiveHour: 30 })}.`);
  });
});
