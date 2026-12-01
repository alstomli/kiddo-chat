export function buildInvalidRecord<Declared>(record: unknown): Declared {
  return record as Declared;
}
