// Extends the bundled course engine only for the original Easy Rings course.
export function createRingsRunClass(BaseCourse) {
  return class RingsRun extends BaseCourse {
    constructor(map, hitbox, ballRadius) {
      super(map, hitbox, ballRadius);
      this.started = false;
      this.checkpointTicks = -1000;
      this.bestTicks = null;
      this.bestKey = `ga.easy-rings.best.v${map.courseRevision}`;
      try {
        const saved = Number(localStorage.getItem(this.bestKey));
        if (saved > 0 && Number.isFinite(saved)) this.bestTicks = saved;
      } catch {}
    }

    tick(position, grounded, axes, ball) {
      if (this.complete) return null;
      const start = this.map.checkpoints[0].position;
      this.started ||= this.ticks > 0 || Math.hypot(position[0]-start[0], position[1]-start[1]) > 15 || Math.abs(position[2]-start[2]) > 90;
      const before = this.ticks;
      // Keep gate/fall detection from the original engine, with landing handled below.
      const outcome = super.tick(position, false, axes, ball);
      if (!this.started) this.ticks = before;
      if (outcome === 'respawn') return outcome;
      const checkpoint = this.map.checkpoints[this.stage+1];
      const next = this.map.gates[this.gateIndex];
      if (!checkpoint || next?.stage === this.stage || !grounded) return null;
      const [halfX, halfY] = checkpoint.landingHalfSize;
      const onPlatform = Math.abs(position[0]-checkpoint.position[0]) <= halfX+40
        && Math.abs(position[1]-checkpoint.position[1]) <= halfY+40
        && Math.abs(position[2]-checkpoint.position[2]) < 150;
      if (!onPlatform) return null;
      this.stage++;
      this.checkpointTicks = this.ticks;
      this.complete = this.stage === this.map.checkpoints.length-1;
      this.resetPosition();
      if (this.complete) {
        if (this.bestTicks === null || this.ticks < this.bestTicks) {
          this.bestTicks = this.ticks;
          try { localStorage.setItem(this.bestKey, String(this.ticks)); } catch {}
        }
        return 'complete';
      }
      return 'checkpoint';
    }
  };
}

export function formatRunTime(ticks) {
  const centiseconds = Math.floor(ticks * 100 / 120);
  return `${Math.floor(centiseconds/6000)}:${String(Math.floor(centiseconds/100)%60).padStart(2,'0')}.${String(centiseconds%100).padStart(2,'0')}`;
}

export function describeRingsRun(run) {
  const gates = run.map.gates.filter(g => g.stage === run.stage);
  const first = run.map.gates.findIndex(g => g.stage === run.stage);
  const passed = run.complete ? 0 : Math.max(0, Math.min(gates.length, run.gateIndex-first));
  const nextCp = run.stage+1;
  return {
    level: run.complete ? 'Complete · 20 / 20' : `Level ${run.stage+1} / 20 · ${run.map.levelNames[run.stage]}`,
    checkpoint: run.complete ? 'Finish saved · CP 20 / 20' : `CP ${run.stage} / 20 saved${run.ticks-run.checkpointTicks < 240 ? ' ✓' : ''}`,
    instruction: run.complete ? 'Run complete. Replay this map to race again.' : !run.started ? 'Timer starts when you move.' : passed < gates.length ? `Rings ${passed} / ${gates.length} · Next ring highlighted` : `Rings ${passed} / ${gates.length} · Land on CP ${nextCp}`,
    time: formatRunTime(run.ticks),
    best: run.bestTicks === null ? 'Best —' : `Best ${formatRunTime(run.bestTicks)}`,
  };
}
