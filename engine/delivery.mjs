import { Type } from './schema.mjs';

export const EFFECTS = ['plain', 'whisper', 'shout', 'slam', 'smoke', 'spooky'];

// The shared `delivery` metadata on a message: how it was said.
export const DeliverySchema = Type.Object({
  effect: Type.Enum(EFFECTS, { description: 'Delivery style.', examples: ['shout'] }),
  volume: Type.Number({ min: 0, max: 1, description: 'How loudly it was said.', examples: [0.5] }),
  look: Type.Nullable(Type.Object({
    font: Type.Enum(['default', 'terminal', 'typewriter', 'script', 'calligraphy', 'serif'], { description: 'Typeface.' }),
    color: Type.Enum(['default', 'ember', 'gold', 'mint', 'sky', 'violet', 'rose'], { description: 'Text colour.' }),
    bold: Type.Boolean({ description: 'Heavier weight.' }),
    italic: Type.Boolean({ description: 'Slanted text.' }),
    strike: Type.Boolean({ description: 'Strikethrough.' }),
  }, { description: 'How the words look, or null for the effect\'s default.' })),
}, { description: 'How a message was said: its effect, volume and text look.' });

/** Pure. Picks a delivery style from what was typed. */
export function inferEffect(body) {
  if (body.kind !== 'text') return 'plain';
  const t = body.text;
  if (/👻|🎃|💀|🦇|🕸/u.test(t)) return 'spooky';
  if (/💨/u.test(t) || t.startsWith('~')) return 'smoke';
  const letters = t.replace(/[^\p{L}]/gu, '');
  const upper = letters.replace(/[^\p{Lu}]/gu, '');
  const caps = letters.length >= 3 && upper.length / letters.length > 0.8;
  if (caps && /(!{2,}|\.)$/.test(t)) return 'slam';
  if (caps) return 'shout';
  if (/^\(.*\)$/s.test(t)) return 'whisper';
  if (/(\.\.\.|…)$/.test(t) && letters === letters.toLowerCase()) return 'whisper';
  return 'plain';
}

