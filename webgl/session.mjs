// One chat for the page: actions go in, events go over the transport, and events fold into the stage model.
import { apply, createChat, isRejected, newId as randomId, participants } from '../engine/index.mjs';
import { createMemoryHub } from '../transport/memory.mjs';
import { translate } from './actions.mjs';
import { createStageModel, moveSeatOn, roundMs, stageReduce } from './stage-model.mjs';

export function createSession({ seed, epochMs: rawEpochMs, seats = [], newId = randomId }) {
  const epochMs = Math.round(rawEpochMs); // event times are whole milliseconds, so the epoch must be too
  const chat = createChat({ chat: 'table', transport: createMemoryHub().connect(), newId, now: Date.now });
  let stage = createStageModel({ seed, epochMs });
  let clock = 0; // stage time of the last action, which new actions may not precede
  chat.subscribe((event, before, after) => { stage = stageReduce(stage, event, before, after); });

  // Works the batch out on copies, so later actions see earlier ones and a refusal anywhere leaves nothing behind.
  // Nothing is sent until all of it has succeeded.
  function dispatch(action, atSeconds) {
    const list = Array.isArray(action) ? action : [action];
    let spec = { state: chat.state(), stage, ctx: chat.ctx, clock };
    const steps = [];
    for (const a of list) {
      const r = translate({ ...a, at: atSeconds }, spec);
      if (r.error !== undefined) return { error: r.error };
      for (const event of r.events) {
        const after = apply(spec.state, event);
        if (isRejected(after, event.id)) return { error: after.log.rejected.at(-1).reason };
        spec = { ...spec, state: after, stage: stageReduce(spec.stage, event, spec.state, after) };
        steps.push(() => chat.send(event));
      }
      if (r.drag) {
        const { seat, value, at } = r.drag;
        spec = { ...spec, stage: moveSeatOn(spec.stage, seat, value, at) };
        steps.push(() => { stage = moveSeatOn(stage, seat, value, at); });
      }
      spec = { ...spec, clock: roundMs(atSeconds) };
    }
    for (const step of steps) step();
    clock = spec.clock;
    return {};
  }

  for (const name of seats) {
    const r = dispatch({ type: 'addSeat', name }, 0);
    if (r.error !== undefined) throw new Error(r.error);
  }

  return { dispatch, model: () => stage, chat, participantIds: () => participants.list(chat.state()).map((p) => p.id) };
}
