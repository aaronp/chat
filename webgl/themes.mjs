// A theme: WebGL's named look for the room. Copied from chatgl.js until Task 11 removes the originals.
import { Type } from '../engine/schema.mjs';

const Hex = (description, examples) => Type.String({ minLength: 7, maxLength: 7, description: description + ' Format #rrggbb.', examples });
const Amount = (description, examples) => Type.Number({ min: 0, max: 1, description: description + ' 0 = least, 1 = most.', examples });
// Every effect's settings are always present (a theme switched from ocean to balls keeps its ocean settings for later),
// so a theme is complete whichever effect is chosen. Hosts start from a full default set.
export const ThemeFx = Type.Object({
  rain: Type.Object({ amount: Amount('How many raindrops (busier chat adds more).', [0.4]), speed: Amount('How fast they fall.', [0.5]) }, { description: 'Backdrop: rain.' }),
  sky: Type.Object({ cover: Amount('How cloudy.', [0.5]), speed: Amount('How fast the clouds drift (busier chat speeds them up).', [0.3]) }, { description: 'Backdrop: drifting clouds.' }),
  sunset: Type.Object({ glow: Amount('How bright the low sun is.', [0.6]) }, { description: 'Backdrop: sunset.' }),
  balls: Type.Object({
    count: Type.Integer({ min: 6, max: 36, description: 'How many balls are in the pool.', examples: [24] }),
    size: Amount('Ball size (about 3–11% of the table across).', [0.5]),
    bounce: Amount('How lively they are: 0 = heavy and damped, 1 = bouncy, keeps rolling.', [0.5]),
    colors: Type.Enum(['rainbow', 'accents', 'tones'], { description: 'rainbow = every hue; accents = the theme\'s three accent colours; tones = shades of the table colour.', examples: ['accents'] }),
  }, { description: 'Circle: a ball pool every message kicks.' }),
  ocean: Type.Object({ waves: Amount('Wave height.', [0.5]), speed: Amount('How fast the water moves.', [0.5]) }, { description: 'Circle: water that ripples with each message.' }),
  smoke: Type.Object({ density: Amount('How thick the smoke is.', [0.5]), speed: Amount('How fast it swirls (busier chat churns it more).', [0.4]) }, { description: 'Circle: smoke swirled by messages.' }),
}, { description: 'Settings for each effect.' });
export const ThemeDesign = Type.Object({
  name: Type.String({ minLength: 1, maxLength: 40, description: 'What people call this look in the theme list. Themes are independent of topics: any theme can be used with any topic (or none).', examples: ['Sunset ball pool'] }),
  mood: Type.Enum(['colour', 'rain', 'sky', 'sunset'], { description: 'Ambient backdrop around the table. "colour" is a plain wash of moodColor; rain/sky/sunset animate (rain gets heavier, clouds faster, as the chat gets busier).', examples: ['rain'] }),
  moodColor: Hex('Background colour; tints every mood.', ['#2B3A55']),
  table: Type.Enum(['colour', 'felt', 'wood', 'marble', 'photo', 'balls', 'ocean', 'smoke'], { description: 'What fills the chat circle. colour/felt/wood/marble/photo are still surfaces; balls/ocean/smoke react to the conversation — each message kicks the balls, ripples the water or swirls the smoke from the speaker\'s side, harder for slams and softer for whispers.', examples: ['balls'] }),
  tableColor: Hex('Main colour of the table surface (ball pool floor, water, smoke, felt…).', ['#2F6B4F']),
  image: Type.Nullable(Type.String({ minLength: 1, description: 'Id of an image registered with stage.setImage(); required when table is "photo", otherwise null.', examples: ['img1'] })),
  accents: Type.Array(Hex('An accent colour.', ['#F07167']), { minItems: 3, maxItems: 3, description: 'Three accent colours that effects can draw from — the ball pool uses them when its colours are set to "accents". Part of the theme\'s colours, separate from its effects.', examples: [['#F07167', '#5BC0EB', '#F7D94C']] }),
  fx: ThemeFx,
}, { description: 'A named look for the room: its colours (background, table, accents) and its effects (the backdrop around the table and what fills the chat circle), with per-effect settings.' });

/** Pure. Validates a theme design beyond its schema and returns it frozen (deeply). */
export function themeDesign(d) {
  if (d.table === 'photo' && d.image === null) throw new Error('a photo table needs an image');
  if (d.table !== 'photo' && d.image !== null) throw new Error('only a photo table takes an image');
  for (const c of [d.moodColor, d.tableColor, ...d.accents]) if (!/^#[0-9a-f]{6}$/i.test(c)) throw new Error('theme colours must be #rrggbb (got ' + c + ')');
  const name = d.name.trim();
  if (!name) throw new Error('a theme needs a name');
  const fx = Object.freeze(Object.fromEntries(Object.entries(d.fx).map(([k, v]) => [k, Object.freeze({ ...v })])));
  return Object.freeze({ ...d, name, accents: Object.freeze([...d.accents]), fx });
}
