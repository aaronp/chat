// Drives the chat through the engine: actions become events, events fold into the stage model. Same interface as
// driver-legacy.mjs, and stage times are seconds from epochMs. Not a *.test.mjs file on purpose.
import { createSession } from '../session.mjs';
import { livesOf, levelView, seatLevel, roomTimeline, levelPath, currentTopic, currentTheme, isAnon, scoreAt } from '../stage-model.mjs';

export function createDriver({ seed = 7, epochMs = 0, seats = ['Ada', 'Bo', 'Cam', 'Dee'] } = {}) {
  const session = createSession({ seed, epochMs, seats });
  return {
    model: () => session.model(),
    q: { livesOf, levelView, seatLevel, roomTimeline, levelPath, currentTopic, currentTheme, isAnon, scoreAt },
    do: (action, atSeconds) => session.dispatch(action, atSeconds),
  };
}
