export const PERSONAL_BOOST_MODES = ['normal', 'half', 'unlimited'];

export function validPersonalBoostMode(mode) {
  return PERSONAL_BOOST_MODES.includes(mode);
}

// ABI for the exact embedded physics build checked by patch-car-soccer-boost.mjs.
// Native setUnlimitedBoost traverses this vector and writes CarState.boost at
// offset 1604. Read the vector afresh: resets and roster changes reallocate cars.
export function setPersonalCarBoost(sim, car, amount, P, U) {
  const start = sim.module.HEAP32[45228 / 4];
  const end = sim.module.HEAP32[45232 / 4];
  if (!Number.isInteger(car) || car < 0 || car >= sim.state[P.NUM_CARS] ||
      (end - start) / 4 !== sim.state[P.NUM_CARS] || !Number.isFinite(amount)) {
    throw new Error('Personal boost car state is unavailable.');
  }
  const pointer = sim.module.HEAP32[start / 4 + car];
  if (pointer <= 0 || pointer % 4 || pointer + 1608 > sim.module.HEAPF32.byteLength) {
    throw new Error('Personal boost physics layout changed.');
  }
  const value = Math.max(0, Math.min(100, amount));
  sim.module.HEAPF32[(pointer + 1604) / 4] = value;
  sim.state[P.CARS + car * 51 + U.BOOST] = value;
}

export function installPersonalBoostPhysics(Physics, P, U) {
  const originalStep = Physics.prototype.step;
  Physics.prototype.step = function (ticks) {
    const modes = Array.from({ length: this.state[P.NUM_CARS] }, (_, car) =>
      this.gaPersonalBoostForCar?.(car) ?? 'normal');
    if (!modes.some(mode => mode !== 'normal')) return originalStep.call(this, ticks);

    // Run each native 120 Hz tick so .5 usage is independent of frame rate.
    const consumption = (100 / 3) / 120;
    for (let tick = 0; tick < ticks; tick++) {
      const unlimited = this.module.HEAPU8[48192];
      const before = modes.map((mode, car) => {
        if (mode === 'unlimited' || (unlimited && mode === 'normal')) {
          setPersonalCarBoost(this, car, 100, P, U);
        }
        return this.state[P.CARS + car * 51 + U.BOOST];
      });
      // A training map can already have unlimited boost. Temporarily run its
      // normal fuel calculation, then preserve that default for unaffected cars.
      // Do not call the global setter, which refills every car and resets pads.
      this.module.HEAPU8[48192] = 0;
      try {
        originalStep.call(this, 1);
        modes.forEach((mode, car) => {
          const offset = P.CARS + car * 51;
          const after = this.state[offset + U.BOOST];
          if (mode === 'unlimited' || (unlimited && mode === 'normal')) {
            setPersonalCarBoost(this, car, 100, P, U);
          } else if (mode === 'half' && this.state[offset + U.IS_BOOSTING] === 1 &&
                     this.state[offset + U.DEMOED] !== 1) {
            // Keep pickups intact and reach zero cleanly, without repeatedly
            // refunding tiny residual fuel into an endless boost tail.
            const pickup = Math.max(0, after - Math.max(0, before[car] - consumption));
            setPersonalCarBoost(this, car, before[car] - consumption / 2 + pickup, P, U);
          }
        });
      } finally {
        this.module.HEAPU8[48192] = unlimited;
      }
    }
  };
}

export function applyPersonalBoostCommand(session, command, sender) {
  if (command.type !== 'personal-boost') return false;
  // The peer supplies its own mode only; its authenticated connection determines
  // the seat. No client can name another player, a bot, or the host as recipient.
  if (session.peer.host && Number.isInteger(sender) && sender >= 0 && sender < 8 &&
      (session.members & (1 << sender)) && validPersonalBoostMode(command.mode)) {
    session.gaPersonalBoostModes[sender] = command.mode;
    session.broadcast();
  }
  return true;
}

export function setLocalPersonalBoostMode(session, mode) {
  if (!validPersonalBoostMode(mode)) return;
  session.gaPersonalBoostModes[session.slot] = mode;
  const command = { type: 'personal-boost', mode };
  if (session.peer.host) applyPersonalBoostCommand(session, command, session.slot);
  else session.peer.control(command);
}

export function createPersonalBoostShortcut(open) {
  let sequence = '';
  let lastKeyAt = 0;
  return event => {
    const target = event.target;
    if (event.isComposing || event.repeat || event.ctrlKey || event.metaKey || event.altKey ||
        target?.isContentEditable || target?.closest?.('input,textarea,select,[contenteditable="true"]')) {
      sequence = '';
      return;
    }
    if (event.key.length !== 1 || !/^[a-z]$/i.test(event.key)) {
      sequence = '';
      return;
    }
    if (event.timeStamp - lastKeyAt > 1500) sequence = '';
    lastKeyAt = event.timeStamp;
    sequence = (sequence + event.key.toLowerCase()).slice(-5);
    if (sequence === 'boost') {
      sequence = '';
      event.preventDefault();
      event.stopImmediatePropagation();
      open();
    }
  };
}

export function installPersonalBoostMenu({ getMode, setMode, onOpen, canOpen }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'ga-personal-boost';
  dialog.setAttribute('aria-labelledby', 'ga-personal-boost-title');
  dialog.innerHTML = `<h2 id="ga-personal-boost-title">Boost</h2>
    <p>Choose boost usage for your car.</p>
    <div class="ga-personal-boost-options">
      <button type="button" data-boost-mode="half">0.5× boost usage</button>
      <button type="button" data-boost-mode="unlimited">Unlimited boost</button>
      <button type="button" data-boost-mode="normal">Normal boost</button>
    </div><button type="button" class="ga-personal-boost-close">Cancel</button>`;
  document.body.append(dialog);
  const dismiss = () => dialog.close();
  dialog.querySelectorAll('[data-boost-mode]').forEach(button => {
    button.addEventListener('click', () => {
      setMode(button.dataset.boostMode);
      dismiss();
    });
  });
  dialog.querySelector('.ga-personal-boost-close').addEventListener('click', dismiss);
  dialog.addEventListener('close', () => onOpen(false));
  dialog.addEventListener('click', event => { if (event.target === dialog) dismiss(); });
  dialog.addEventListener('keydown', event => event.stopPropagation());
  window.addEventListener('keydown', createPersonalBoostShortcut(() => {
    if (dialog.open || !canOpen()) return;
    dialog.querySelectorAll('[data-boost-mode]').forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.boostMode === getMode()));
    });
    onOpen(true);
    dialog.showModal();
  }), true);
}
