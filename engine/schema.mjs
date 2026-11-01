// Tiny schema kit: each schema carries a description (the why) and examples (the what), so the contract is documented where it's enforced.
function bug(msg) { throw new Error('bug: this should never happen — ' + msg); }

export const Type = {
  String: (o) => Object.freeze({ kind: 'string', ...o }),
  Number: (o) => Object.freeze({ kind: 'number', ...o }),
  Integer: (o) => Object.freeze({ kind: 'integer', ...o }),
  Boolean: (o) => Object.freeze({ kind: 'boolean', ...o }),
  Enum: (values, o) => Object.freeze({ kind: 'enum', values, ...o }),
  Literal: (value, o) => Object.freeze({ kind: 'literal', value, ...o }),
  Array: (items, o) => Object.freeze({ kind: 'array', items, ...o }),
  Object: (props, o) => Object.freeze({ kind: 'object', props, ...o }),
  Any: (o) => Object.freeze({ kind: 'any', ...o }),
  Optional: (s) => Object.freeze({ ...s, optional: true }),
  Nullable: (s) => Object.freeze({ ...s, nullable: true }),
};
export function partial(objSchema) {
  const props = {};
  for (const k of Object.keys(objSchema.props)) props[k] = Type.Optional(objSchema.props[k]);
  return Type.Object(props, { description: 'Any subset of: ' + objSchema.description });
}
export function check(schema, v, path) {
  const fail = (why) => { throw new Error(`invalid ${path}: ${why}${schema.description ? ' — ' + schema.description : ''}`); };
  if (v === undefined) { if (schema.optional) return; fail('is required'); }
  if (v === null) { if (schema.nullable) return; fail('must not be null'); }
  switch (schema.kind) {
    case 'string':
      if (typeof v !== 'string') fail('must be a string');
      if (schema.minLength !== undefined && v.length < schema.minLength) fail(`must be at least ${schema.minLength} characters`);
      if (schema.maxLength !== undefined && v.length > schema.maxLength) fail(`must be at most ${schema.maxLength} characters`);
      return;
    case 'number':
    case 'integer':
      if (typeof v !== 'number' || !Number.isFinite(v)) fail('must be a finite number');
      if (schema.kind === 'integer' && !Number.isInteger(v)) fail('must be an integer');
      if (schema.min !== undefined && v < schema.min) fail(`must be ≥ ${schema.min}`);
      if (schema.max !== undefined && v > schema.max) fail(`must be ≤ ${schema.max}`);
      return;
    case 'any': return;
    case 'boolean': if (typeof v !== 'boolean') fail('must be a boolean'); return;
    case 'enum': if (!schema.values.includes(v)) fail(`must be one of ${schema.values.join(', ')} (got ${JSON.stringify(v)})`); return;
    case 'literal': if (v !== schema.value) fail(`must be ${JSON.stringify(schema.value)}`); return;
    case 'array':
      if (!Array.isArray(v)) fail('must be an array');
      if (schema.minItems !== undefined && v.length < schema.minItems) fail(`needs at least ${schema.minItems} items`);
      if (schema.maxItems !== undefined && v.length > schema.maxItems) fail(`allows at most ${schema.maxItems} items`);
      v.forEach((x, i) => check(schema.items, x, `${path}[${i}]`));
      return;
    case 'object': {
      if (typeof v !== 'object' || Array.isArray(v)) fail('must be an object');
      for (const k of Object.keys(v)) if (!(k in schema.props)) fail(`has unknown field "${k}"`);
      for (const k of Object.keys(schema.props)) check(schema.props[k], v[k], `${path}.${k}`);
      return;
    }
    default: bug('unknown schema kind ' + schema.kind);
  }
}
