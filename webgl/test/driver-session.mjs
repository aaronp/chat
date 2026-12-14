// Drives the chat through the engine: actions become events, events fold into the stage model. A driver is
// { model(), state(), do(action, atSeconds), q } where state() is the engine state, q holds the stage queries tests call, and stage times are seconds from
// epochMs. Not a *.test.mjs file on purpose.
import { topics } from '../../engine/index.mjs';
import { createSession } from '../session.mjs';
import { livesOf, levelView, seatLevel, roomTimeline, levelPath, currentTheme, isAnon, scoreAt } from '../stage-model.mjs';

export function createDriver({ seed = 7, epochMs = 0, seats = ['Ada', 'Bo', 'Cam', 'Dee'] } = {}) {
  const session = createSession({ seed, epochMs, seats });
  return {
    model: () => session.model(),
    state: () => session.chat.state(),
    q: { livesOf, levelView, seatLevel, roomTimeline, levelPath, currentTopic: (state) => topics.current(state)?.id ?? null, currentTheme, isAnon, scoreAt },
    chat: session.chat,
    do: (action, atSeconds) => session.dispatch(action, atSeconds),
  };
}
