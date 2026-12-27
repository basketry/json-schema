import { readFileSync } from 'fs';
import { join } from 'path';

import { ReturnValue, validate } from 'basketry';
import parser from '.';
import { loadSnapshot, parseService } from './snapshot/test-utils';

const absoluteSourcePath = '/test/path.ext';

describe('parser', () => {
  it('recreates a valid exhaustive snapshot', async () => {
    // ARRANGE
    const snapshot = loadSnapshot();

    // ACT
    const service = JSON.parse(JSON.stringify(await parseService()));

    // ASSERT
    expect(service).toStrictEqual(snapshot);
  });

  it('creates a type for every local typeName', async () => {
    // ARRANGE

    const sourcePath = join('src', 'snapshot', 'schema.json');
    const sourceContent = readFileSync(sourcePath).toString();

    // ACT
    const result = (await parser(sourceContent, absoluteSourcePath)).service;

    // ASSERT
    const fromMethodParameters = new Set(
      result.interfaces
        .map((i) => i.methods)
        .reduce((a, b) => a.concat(b), [])
        .map((i) => i.parameters)
        .reduce((a, b) => a.concat(b), [])
        .filter((p) => p.value.kind === 'ComplexValue')
        .map((p) => p.value.typeName.value),
    );

    const fromMethodReturnValues = new Set(
      result.interfaces
        .map((i) => i.methods)
        .reduce((a, b) => a.concat(b), [])
        .map((i) => i.returns)
        .filter((t): t is ReturnValue => !!t)
        .filter((p) => p.value.kind === 'ComplexValue')
        .map((p) => p.value.typeName.value),
    );

    const fromTypes = new Set(
      result.types
        .map((t) => t.properties)
        .reduce((a, b) => a.concat(b), [])
        .filter((p) => p.value.kind === 'ComplexValue')
        .map((p) => p.value.typeName.value),
    );

    const typeNames = new Set([
      ...result.types.map((t) => t.name.value),
      ...result.enums.map((e) => e.name.value),
    ]);

    for (const localTypeName of [
      ...fromMethodParameters,
      ...fromMethodReturnValues,
      ...fromTypes,
    ]) {
      expect(typeNames.has(localTypeName)).toEqual(true);
    }
  });

  it('creates types with unique names', async () => {
    // ARRANGE

    const sourcePath = join('src', 'snapshot', 'schema.json');
    const sourceContent = readFileSync(sourcePath).toString();

    // ACT
    const result = (await parser(sourceContent, absoluteSourcePath)).service;

    // ASSERT
    const typeNames = result.types.map((t) => t.name);

    expect(typeNames.length).toEqual(new Set(typeNames).size);
  });

  it('creates a valid service', async () => {
    // ARRANGE
    const sourcePath = join('src', 'snapshot', 'schema.json');
    const sourceContent = readFileSync(sourcePath).toString();

    const service = (await parser(sourceContent, absoluteSourcePath)).service;

    // ACT
    const errors = validate(service).errors;

    // ASSERT
    expect(errors).toEqual([]);
  });

  it('keeps nullable properties typed independently of requiredness', async () => {
    const schema = {
      title: 'Person',
      type: 'object',
      required: ['alias'],
      properties: {
        alias: { type: ['string', 'null'], minLength: 2 },
        count: { type: ['null', 'integer'], format: 'int64' },
      },
    };

    const { service } = await parser(
      JSON.stringify(schema),
      absoluteSourcePath,
    );
    const [alias, count] = service.types[0].properties;

    expect(alias.value).toMatchObject({
      typeName: { value: 'string' },
      isNullable: { kind: 'TrueLiteral', value: true },
      rules: [{ id: 'StringMinLength', length: { value: 2 } }],
    });
    expect(alias.value.isOptional).toBeUndefined();
    expect(count.value).toMatchObject({
      typeName: { value: 'long' },
      isNullable: { value: true },
      isOptional: { value: true },
    });
    expect(validate(service).errors).toEqual([]);
  });

  it('parses nullable objects and arrays without losing their shape', async () => {
    const schema = {
      title: 'Person',
      type: 'object',
      properties: {
        address: {
          type: ['object', 'null'],
          properties: { city: { type: 'string' } },
        },
        tags: { type: ['null', 'array'], items: { type: 'string' } },
      },
    };

    const { service } = await parser(
      JSON.stringify(schema),
      absoluteSourcePath,
    );
    const person = service.types.find((t) => t.name.value === 'Person')!;
    const address = service.types.find(
      (t) => t.name.value === 'Person_address',
    );

    expect(person.properties[0].value).toMatchObject({
      kind: 'ComplexValue',
      typeName: { value: 'Person_address' },
      isNullable: { value: true },
    });
    expect(address?.properties[0].name.value).toBe('city');
    expect(person.properties[1].value).toMatchObject({
      typeName: { value: 'string' },
      isArray: { value: true },
      isNullable: { value: true },
    });
    expect(validate(service).errors).toEqual([]);
  });

  it('does not infer nullable containers or narrow wider unions', async () => {
    const schema = {
      title: 'Example',
      type: 'object',
      properties: {
        items: { type: 'array', items: { type: ['string', 'null'] } },
        mode: { type: ['string', 'null'], enum: ['on', 'off'] },
        mixed: { type: ['string', 'number', 'null'] },
      },
    };

    const { service } = await parser(
      JSON.stringify(schema),
      absoluteSourcePath,
    );
    const [items, mode, mixed] = service.types[0].properties;

    expect(items.value.isArray?.value).toBe(true);
    expect(items.value.isNullable).toBeUndefined();
    expect(mode.value.kind).toBe('ComplexValue');
    expect(mode.value.isNullable).toBeUndefined();
    expect(mixed.value.typeName.value).toBe('untyped');
  });

  it('falls back to untyped when only null is allowed', async () => {
    const type = ['string', 'null'];
    const schema = {
      title: 'Example',
      type: 'object',
      properties: {
        fixed: { type, const: null },
        choice: { type, enum: [null] },
        status: { type, enum: ['on', null] },
      },
    };

    const { service } = await parser(
      JSON.stringify(schema),
      absoluteSourcePath,
    );
    const [fixed, choice, status] = service.types[0].properties;

    expect(fixed.value.typeName.value).toBe('untyped');
    expect(choice.value.typeName.value).toBe('untyped');
    expect(status.value.isNullable?.value).toBe(true);
    expect(service.enums).toHaveLength(1);
    expect(service.enums[0].members).toHaveLength(1);
  });

  it('parses a schema with a circular reference', async () => {
    // ARRANGE
    const schema = {
      $schema: 'http://json-schema.org/draft-07/schema#',
      $id: 'https://example.com/mutual.schema.json',
      $ref: '#/definitions/A',
      definitions: {
        A: {
          type: 'object',
          properties: {
            b: {
              $ref: '#/definitions/B',
            },
          },
        },
        B: {
          type: 'object',
          properties: {
            a: {
              $ref: '#/definitions/A',
            },
          },
        },
      },
    };

    const sourceContent = JSON.stringify(schema);

    // ACT
    const service = (await parser(sourceContent, absoluteSourcePath)).service;

    // ASSERT
    expect(service).toBeTruthy();
  });
});
