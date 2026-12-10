import { describe, expect, it } from 'vitest';
import { betaFeatures, parseBetaFlags } from './beta';

describe('beta preferences', () => {
  it('shows the change summary and explanations by default', () => {
    const flags = parseBetaFlags(undefined);
    expect(betaFeatures).toHaveLength(10);
    expect(Object.keys(flags).filter((feature) => flags[feature as keyof typeof flags])).toEqual(['changes', 'explanations']);
  });
  it('only enables explicit true values from known feature names', () => {
    const flags = parseBetaFlags({ planner: true, goals: 'true', unlisted: true });
    expect(flags.planner).toBe(true);
    expect(flags.goals).toBe(false);
    expect('unlisted' in flags).toBe(false);
  });

  it('retains an explicit opt-out from grade updates', () => {
    expect(parseBetaFlags({ changes: false, explanations: false })).toMatchObject({ changes: false, explanations: false });
  });
});
