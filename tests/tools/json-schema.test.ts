import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { jsonSchemaToZod, zodToJsonSchema } from '../../src/tools/json-schema.js';

describe('zodToJsonSchema', () => {
  it('converts a simple object schema', () => {
    const schema = z.object({
      path: z.string().describe('File path'),
      limit: z.number().int().optional(),
    });
    const json = zodToJsonSchema(schema);
    expect(json['type']).toBe('object');
    expect(json['required']).toEqual(['path']);
    expect(json['additionalProperties']).toBe(false);
    const props = json['properties'] as Record<string, Record<string, unknown>>;
    expect(props['path']?.['type']).toBe('string');
    expect(props['path']?.['description']).toBe('File path');
    expect(props['limit']?.['type']).toBe('integer');
  });

  it('handles enums', () => {
    const schema = z.object({
      mode: z.enum(['read', 'write']),
    });
    const json = zodToJsonSchema(schema);
    const props = json['properties'] as Record<string, Record<string, unknown>>;
    expect(props['mode']?.['enum']).toEqual(['read', 'write']);
  });

  it('handles arrays', () => {
    const schema = z.object({
      items: z.array(z.string()),
    });
    const json = zodToJsonSchema(schema);
    const props = json['properties'] as Record<string, Record<string, unknown>>;
    expect(props['items']?.['type']).toBe('array');
    expect((props['items']?.['items'] as Record<string, unknown>)?.['type']).toBe('string');
  });

  it('handles defaults by marking the field as non-required', () => {
    const schema = z.object({
      count: z.number().default(10),
    });
    const json = zodToJsonSchema(schema);
    const required = json['required'] as string[] | undefined;
    expect(required ?? []).not.toContain('count');
  });

  it('handles booleans', () => {
    const schema = z.object({
      enabled: z.boolean(),
    });
    const json = zodToJsonSchema(schema);
    const props = json['properties'] as Record<string, Record<string, unknown>>;
    expect(props['enabled']?.['type']).toBe('boolean');
  });

  it('handles nested objects', () => {
    const schema = z.object({
      config: z.object({
        value: z.string(),
      }),
    });
    const json = zodToJsonSchema(schema);
    const props = json['properties'] as Record<string, Record<string, unknown>>;
    expect(props['config']?.['type']).toBe('object');
    expect((props['config']?.['properties'] as Record<string, Record<string, unknown>>)?.['value']?.['type']).toBe('string');
  });

  it('handles nullable', () => {
    const schema = z.object({
      value: z.string().nullable(),
    });
    const json = zodToJsonSchema(schema);
    const props = json['properties'] as Record<string, Record<string, unknown>>;
    expect(props['value']?.['type']).toEqual(['string', 'null']);
  });
});

describe('jsonSchemaToZod', () => {
  it('converts a simple object schema', () => {
    const json = {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path' },
        count: { type: 'integer' },
      },
      required: ['path'],
    };
    const schema = jsonSchemaToZod(json);
    const result = schema.safeParse({ path: '/tmp/file' });
    expect(result.success).toBe(true);
  });

  it('makes non-required fields optional', () => {
    const json = {
      type: 'object',
      properties: {
        optional_field: { type: 'string' },
      },
      required: [],
    };
    const schema = jsonSchemaToZod(json);
    const result = schema.safeParse({});
    expect(result.success).toBe(true);
  });

  it('converts enums', () => {
    const json = {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['read', 'write'] },
      },
      required: ['mode'],
    };
    const schema = jsonSchemaToZod(json);
    expect(schema.safeParse({ mode: 'read' }).success).toBe(true);
    expect(schema.safeParse({ mode: 'delete' }).success).toBe(false);
  });

  it('converts nested objects', () => {
    const json = {
      type: 'object',
      properties: {
        nested: {
          type: 'object',
          properties: { value: { type: 'number' } },
          required: ['value'],
        },
      },
      required: ['nested'],
    };
    const schema = jsonSchemaToZod(json);
    expect(schema.safeParse({ nested: { value: 42 } }).success).toBe(true);
    expect(schema.safeParse({ nested: {} }).success).toBe(false);
  });

  it('round-trips through zodToJsonSchema', () => {
    const original = z.object({
      name: z.string(),
      age: z.number().int().optional(),
    });
    const json = zodToJsonSchema(original);
    const recovered = jsonSchemaToZod(json);
    expect(recovered.safeParse({ name: 'test' }).success).toBe(true);
    expect(recovered.safeParse({}).success).toBe(false);
  });
});
