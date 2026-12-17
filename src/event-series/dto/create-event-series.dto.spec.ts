import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateEventSeriesDto } from './create-event-series.dto';
import { UpdateEventSeriesDto } from './update-event-series.dto';

const base = {
  name: 'Waterfront Wednesdays',
  recurrenceRule: { frequency: 'WEEKLY', interval: 1 },
  templateEventSlug: 'my-template-event',
};

const slugErrors = async (
  cls: new () => object,
  slug: unknown,
): Promise<string[]> => {
  const dto = plainToInstance(cls, { ...base, slug });
  const errors = await validate(dto);
  return errors.filter((e) => e.property === 'slug').map((e) => e.property);
};

describe.each([
  ['CreateEventSeriesDto', CreateEventSeriesDto],
  ['UpdateEventSeriesDto', UpdateEventSeriesDto],
])('%s slug', (_name, cls) => {
  it.each([
    'waterfront-wednesdays',
    'Waterfront_Wednesdays-2025',
    'abc',
    'a'.repeat(100),
  ])('should accept %s', async (slug) => {
    expect(await slugErrors(cls as any, slug)).toEqual([]);
  });

  it('should accept a missing slug', async () => {
    const dto = plainToInstance(cls as any, { ...base });
    const errors = await validate(dto as object);
    expect(errors.filter((e) => e.property === 'slug')).toEqual([]);
  });

  it.each([
    [`a<b>"c'&d`],
    ['a/b'],
    ['a b'],
    ['a"b'],
    ['a<b'],
    ['-leading-hyphen'],
    ['ab'],
    [''],
    ['a'.repeat(101)],
    ['a%22b'],
  ])('should reject %j', async (slug) => {
    expect(await slugErrors(cls as any, slug)).toEqual(['slug']);
  });
});
