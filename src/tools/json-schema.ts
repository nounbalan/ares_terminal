import { z } from 'zod';

/**
 * Zod → JSON Schema (draft 2020-12 subset accepted by Bedrock, Anthropic,
 * OpenAI and Ollama function calling).
 *
 * Why not a library: the conversion must round-trip cleanly with
 * `jsonSchemaToZod` for MCP tool adaptation, and the output has to stay inside
 * the conservative subset every provider tolerates. A general-purpose converter
 * emits `$ref`/`$defs`/`anyOf` constructs that several of these APIs reject.
 *
 * Fixed relative to the previous hand-rolled converter, which:
 *  - dropped `.describe()` on arrays, enums, optionals and defaults, so the
 *    model never saw those parameter docs;
 *  - emitted `{type:'string'}` for every unrecognised type — including
 *    `z.record`, `z.union` and `z.object`, so nested object parameters were
 *    advertised as strings and the model dutifully sent strings;
 *  - treated `.default()` fields as required, since `isOptional()` is false for
 *    them, making the model always fill in values it should have been able to
 *    omit;
 *  - reached into `_def.innerType`, private API that breaks across Zod minors.
 */

export interface JsonSchema {
  [key: string]: unknown;
}

export function zodToJsonSchema(schema: z.ZodObject<z.ZodRawShape>): JsonSchema {
  return convertObject(schema);
}

function convertObject(schema: z.ZodObject<z.ZodRawShape>): JsonSchema {
  const properties: Record<string, JsonSchema> = {};
  const required: string[] = [];

  for (const [key, value] of Object.entries(schema.shape)) {
    const field = value as z.ZodTypeAny;
    properties[key] = convert(field);
    // A field with a default is legitimately omittable by the caller.
    if (!field.isOptional() && !isDefaulted(field)) required.push(key);
  }

  const output: JsonSchema = { type: 'object', properties };
  if (required.length > 0) output['required'] = required;
  // Providers behave far better on tool inputs when extra keys are rejected:
  // it stops the model inventing plausible-but-unsupported parameters.
  output['additionalProperties'] = false;
  const description = describeOf(schema);
  if (description !== undefined) output['description'] = description;
  return output;
}

function convert(field: z.ZodTypeAny): JsonSchema {
  const description = describeOf(field);
  const base = convertInner(field);
  // The description on a wrapper (optional/default/nullable) must win over the
  // one on the type it wraps, since that is where authors put it.
  if (description !== undefined) return { ...base, description };
  return base;
}

function convertInner(field: z.ZodTypeAny): JsonSchema {
  // ── Unwrap wrappers, preserving semantics ────────────────────────────────
  if (field instanceof z.ZodOptional) return convert(field.unwrap() as z.ZodTypeAny);
  if (field instanceof z.ZodDefault) {
    const inner = convert(field.removeDefault() as z.ZodTypeAny);
    let defaultValue: unknown;
    try {
      defaultValue = field.parse(undefined);
    } catch {
      defaultValue = undefined;
    }
    return defaultValue === undefined ? inner : { ...inner, default: defaultValue };
  }
  if (field instanceof z.ZodNullable) {
    const inner = convert(field.unwrap() as z.ZodTypeAny);
    const type = inner['type'];
    return typeof type === 'string' ? { ...inner, type: [type, 'null'] } : inner;
  }
  if (field instanceof z.ZodCatch) return convert(field.removeCatch() as z.ZodTypeAny);
  if (field instanceof z.ZodBranded || field instanceof z.ZodReadonly) {
    return convert(field.unwrap() as z.ZodTypeAny);
  }
  if (field instanceof z.ZodEffects) {
    // `.transform()` / `.refine()` — describe the input side.
    return convert(field.innerType() as z.ZodTypeAny);
  }
  if (field instanceof z.ZodPipeline) {
    return convert((field as unknown as { _def: { in: z.ZodTypeAny } })._def.in);
  }

  // ── Primitives ──────────────────────────────────────────────────────────
  if (field instanceof z.ZodString) return stringSchema(field);
  if (field instanceof z.ZodNumber) return numberSchema(field);
  if (field instanceof z.ZodBoolean) return { type: 'boolean' };
  if (field instanceof z.ZodLiteral) {
    const value = field.value as unknown;
    return { type: jsonTypeOf(value), enum: [value] };
  }
  if (field instanceof z.ZodEnum) return { type: 'string', enum: [...(field.options as string[])] };
  if (field instanceof z.ZodNativeEnum) {
    const values = Object.values(field.enum as Record<string, string | number>);
    return { type: typeof values[0] === 'number' ? 'number' : 'string', enum: values };
  }

  // ── Composites ──────────────────────────────────────────────────────────
  if (field instanceof z.ZodArray) {
    const output: JsonSchema = { type: 'array', items: convert(field.element as z.ZodTypeAny) };
    const def = (field as unknown as { _def: { minLength?: { value: number } | null; maxLength?: { value: number } | null } })._def;
    if (def.minLength) output['minItems'] = def.minLength.value;
    if (def.maxLength) output['maxItems'] = def.maxLength.value;
    return output;
  }
  if (field instanceof z.ZodObject) return convertObject(field as z.ZodObject<z.ZodRawShape>);
  if (field instanceof z.ZodRecord) {
    return {
      type: 'object',
      additionalProperties: convert(field.valueSchema as z.ZodTypeAny),
    };
  }
  if (field instanceof z.ZodTuple) {
    const items = (field.items as z.ZodTypeAny[]).map(convert);
    return { type: 'array', prefixItems: items, minItems: items.length, maxItems: items.length };
  }
  if (field instanceof z.ZodUnion || field instanceof z.ZodDiscriminatedUnion) {
    const options = (field.options as z.ZodTypeAny[]).map(convert);
    // Collapse a union of string literals into a plain enum: far better
    // supported by function-calling APIs than `anyOf`.
    const allStringEnums = options.every(
      (option) => option['type'] === 'string' && Array.isArray(option['enum']),
    );
    if (allStringEnums) {
      return { type: 'string', enum: options.flatMap((option) => option['enum'] as unknown[]) };
    }
    return { anyOf: options };
  }
  if (field instanceof z.ZodIntersection) {
    const def = (field as unknown as { _def: { left: z.ZodTypeAny; right: z.ZodTypeAny } })._def;
    return { allOf: [convert(def.left), convert(def.right)] };
  }

  // ── Permissive fallbacks ────────────────────────────────────────────────
  if (field instanceof z.ZodAny || field instanceof z.ZodUnknown) return {};
  if (field instanceof z.ZodNull) return { type: 'null' };
  if (field instanceof z.ZodDate) return { type: 'string', format: 'date-time' };

  // An empty schema means "any JSON", which is honest. Emitting
  // `{type:'string'}` — the previous behaviour — is a lie the model acts on.
  return {};
}

function stringSchema(field: z.ZodString): JsonSchema {
  const output: JsonSchema = { type: 'string' };
  for (const check of (field as unknown as { _def: { checks: { kind: string; value?: unknown }[] } })._def.checks) {
    switch (check.kind) {
      case 'min':
        output['minLength'] = check.value;
        break;
      case 'max':
        output['maxLength'] = check.value;
        break;
      case 'email':
        output['format'] = 'email';
        break;
      case 'url':
        output['format'] = 'uri';
        break;
      case 'uuid':
        output['format'] = 'uuid';
        break;
      case 'regex':
        if (check.value instanceof RegExp) output['pattern'] = check.value.source;
        break;
      default:
        break;
    }
  }
  return output;
}

function numberSchema(field: z.ZodNumber): JsonSchema {
  const output: JsonSchema = { type: field.isInt ? 'integer' : 'number' };
  for (const check of (field as unknown as { _def: { checks: { kind: string; value?: unknown; inclusive?: boolean }[] } })._def.checks) {
    if (check.kind === 'min') {
      if (check.inclusive === false) output['exclusiveMinimum'] = check.value;
      else output['minimum'] = check.value;
    } else if (check.kind === 'max') {
      if (check.inclusive === false) output['exclusiveMaximum'] = check.value;
      else output['maximum'] = check.value;
    }
  }
  return output;
}

function describeOf(field: z.ZodTypeAny): string | undefined {
  const description = field.description;
  return description !== undefined && description !== '' ? description : undefined;
}

function isDefaulted(field: z.ZodTypeAny): boolean {
  return field instanceof z.ZodDefault;
}

function jsonTypeOf(value: unknown): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'number':
      return Number.isInteger(value) ? 'integer' : 'number';
    case 'boolean':
      return 'boolean';
    case 'object':
      return Array.isArray(value) ? 'array' : 'object';
    default:
      return 'string';
  }
}

/* ────────────────────────────────────────────────────────────────────────── */

/**
 * JSON Schema → Zod, for adapting MCP server tool declarations.
 *
 * The previous adapter mapped anything it didn't recognise to `z.string()`,
 * including nested objects and arrays of objects. An MCP tool taking
 * `{filters: {status: string}}` therefore had its input rejected at validation
 * or silently coerced. This handles nesting, enums, unions and records, and
 * falls back to `z.unknown()` (accept anything) rather than `z.string()`
 * (reject valid input) when a construct is genuinely unsupported.
 */
export function jsonSchemaToZod(schema: unknown): z.ZodObject<z.ZodRawShape> {
  const root = asRecord(schema);
  if (!root) return z.object({});
  const properties = asRecord(root['properties']) ?? {};
  const required = new Set(Array.isArray(root['required']) ? (root['required'] as string[]) : []);

  const shape: z.ZodRawShape = {};
  for (const [key, raw] of Object.entries(properties)) {
    let field = fieldToZod(raw);
    const description = asRecord(raw)?.['description'];
    if (typeof description === 'string' && description !== '') field = field.describe(description);
    shape[key] = required.has(key) ? field : field.optional();
  }
  // `.passthrough()`: MCP servers routinely accept undeclared extras, and
  // stripping them would break those tools.
  return z.object(shape).passthrough();
}

function fieldToZod(raw: unknown): z.ZodTypeAny {
  const node = asRecord(raw);
  if (!node) return z.unknown();

  if (Array.isArray(node['enum']) && node['enum'].length > 0) {
    const values = node['enum'] as unknown[];
    if (values.every((value) => typeof value === 'string')) {
      return z.enum(values as [string, ...string[]]);
    }
    return z.union([z.string(), z.number(), z.boolean()] as const);
  }

  if (Array.isArray(node['anyOf']) || Array.isArray(node['oneOf'])) {
    const options = ((node['anyOf'] ?? node['oneOf']) as unknown[]).map(fieldToZod);
    if (options.length === 0) return z.unknown();
    if (options.length === 1) return options[0] as z.ZodTypeAny;
    return z.union(options as [z.ZodTypeAny, z.ZodTypeAny, ...z.ZodTypeAny[]]);
  }

  // `type` may be a string or an array like ['string','null'].
  const rawType = node['type'];
  const types = Array.isArray(rawType) ? rawType.map(String) : typeof rawType === 'string' ? [rawType] : [];
  const nullable = types.includes('null');
  const primary = types.find((type) => type !== 'null');

  const inner = ((): z.ZodTypeAny => {
    switch (primary) {
      case 'string':
        return z.string();
      case 'integer':
        return z.number().int();
      case 'number':
        return z.number();
      case 'boolean':
        return z.boolean();
      case 'array':
        return z.array(fieldToZod(node['items']));
      case 'object': {
        if (asRecord(node['properties'])) return jsonSchemaToZod(node);
        const additional = node['additionalProperties'];
        if (additional === false) return z.object({});
        return z.record(z.string(), fieldToZod(additional === true ? undefined : additional));
      }
      default:
        return z.unknown();
    }
  })();

  return nullable ? inner.nullable() : inner;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
