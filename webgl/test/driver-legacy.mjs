// Drives today's reducer the way webgl/Main.dc.html `apply` does: one action or a batch, all stamped with the same
// time; a failure throws away the whole batch and leaves the model as it was. Not a *.test.mjs file on purpose.
// A driver is { model(), do(action, atSeconds), q } where q holds the stage queries tests call.
import '../chatgl.js';

const G = globalThis.ChatGL;

// seats: names in ring order (2 to 8). epochMs is accepted for driver parity; this driver's times are stage seconds.
export function createDriver({ seed = 7, epochMs = 0, seats = ['Ada', 'Bo', 'Cam', 'Dee'] } = {}) {
  const fresh = G.createModel({ seats: seats.length, seed });
  let model = Object.freeze({ ...fresh, seats: Object.freeze(fresh.seats.map((s, i) => Object.freeze({ ...s, name: seats[i] }))) });
  const { livesOf, levelView, seatLevel, roomTimeline, levelPath, currentTopic, currentTheme, isAnon, scoreAt } = G;
  return {
    model: () => model,
    // the stage queries tests may use, always called on a model from model()
    q: { livesOf, levelView, seatLevel, roomTimeline, levelPath, currentTopic, currentTheme, isAnon, scoreAt },
    do(action, atSeconds) {
      const list = Array.isArray(action) ? action : [action];
      try {
        model = list.reduce((m, a) => G.reduce(m, { ...a, at: atSeconds }), model);
        return {};
      } catch (e) {
        return { error: e.message };
      }
    },
  };
}
