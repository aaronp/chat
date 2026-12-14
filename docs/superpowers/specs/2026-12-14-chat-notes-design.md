# Chat notes: joins, exits and the disappearing-messages switch

Short design, approved in conversation on 2026-12-14.

## Intent
People should see who came and went, and when the room started or stopped keeping messages, as a record of the room.

## Decisions (the user's)
- **Exit chat** on either page records that the person left, then goes to the landing page. Closing a tab records nothing (it can't be told reliably).
- The list and the WebGL Chat history show small centred lines with the time:
  - "Ada joined"
  - "Ada rejoined"
  - "Bo left"
  - "Ada turned disappearing messages off" / "… on"
- These lines are a record: they never fade, whatever the disappearing-messages setting.
- Leaving keeps the seat, colour and name. Coming back later is "rejoined".
- Breakout room membership changes are out of scope.

## How (builder's calls)
- **Engine:** a new event, `participant.left { id }`. Only the participant may author it, and only while present.
  - `participant.joined` for someone who has left brings them back, keeping their name.
  - Older clients keep unknown events and ignore them, so this is safe to send to them.
  - New command: `leaveChat`.
- **Host:** when a seated person is marked as having left, it sends the rejoin once.
- **Stage:** `stage.notes`, durable and never pruned, filled from `participant.joined`, `participant.left` and the `webgl.minuted` setting changes.
  - Notes are chat-wide, so `listView` shows them at every level, as items of `kind: 'note'` with `kept: true`.
- **Pages:**
  - The HTML list renders notes as centred lines.
  - The WebGL Chat history panel lists them in time order with kept messages.
  - Both Exit chat controls send `leaveChat` before leaving.
- **Notes in private rooms:** they carry no message content, so they show at every level, private rooms included.
