import { RefusedError } from "@lth/data";

/**
 * Arguments come from a model: they are data, not types. This layer checks
 * shape only — missing fields and wrong JSON kinds. Whether a text is empty
 * enough to fail the method is the rule that owns the field's meaning, so it
 * decides there (`plan_needs_purpose`, `check_stem_missing`), and the model
 * gets a code it can act on instead of a shrug about its JSON.
 */
export type Args = Record<string, unknown>;

function bad(field: string, what: string): never {
  throw new RefusedError("bad_args", `поле «${field}»: ${what}`);
}

function present(args: Args, field: string): boolean {
  return args[field] !== undefined && args[field] !== null;
}

export function requiredText(args: Args, field: string): string {
  const value = args[field];
  if (!present(args, field)) return bad(field, "нужно заполнить");
  if (typeof value !== "string") return bad(field, "нужна строка");
  return value;
}

export function optionalText(args: Args, field: string): string | undefined {
  if (!present(args, field)) return undefined;
  return requiredText(args, field);
}

export function requiredChoice<T extends readonly string[]>(args: Args, field: string, allowed: T): T[number] {
  const value = requiredText(args, field);
  if (!(allowed as readonly string[]).includes(value)) {
    return bad(field, `нужно одно из: ${allowed.join(", ")}`);
  }
  return value as T[number];
}

export function requiredIndex(args: Args, field: string, count: number): number {
  const value = args[field];
  if (!present(args, field)) return bad(field, "нужно указать номер варианта");
  if (typeof value !== "number" || !Number.isInteger(value)) return bad(field, "нужно целое число");
  if (value < 0 || value >= count) return bad(field, `вариант вне диапазона 0..${count - 1}`);
  return value;
}

/** Objects the server will re-check against its own rules; shape only here. */
export function requiredObjects(args: Args, field: string): Record<string, unknown>[] {
  const value = args[field];
  if (!present(args, field)) return bad(field, "нужен список");
  if (!Array.isArray(value) || value.length === 0) return bad(field, "нужен непустой список");
  return value.map((item, index) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return bad(field, `элемент ${index} — не объект`);
    return item as Record<string, unknown>;
  });
}

export function optionalFlag(args: Args, field: string): boolean {
  const value = args[field];
  if (!present(args, field)) return false;
  if (typeof value !== "boolean") return bad(field, "нужно да или нет");
  return value;
}

export function optionalList(args: Args, field: string): string[] {
  return present(args, field) ? requiredList(args, field) : [];
}

export function requiredList(args: Args, field: string): string[] {
  const value = args[field];
  if (!present(args, field)) return bad(field, "нужен список");
  if (!Array.isArray(value) || value.length === 0) return bad(field, "нужен непустой список");
  return value.map((item, index) => {
    if (typeof item !== "string") return bad(field, `элемент ${index} — не строка`);
    return item;
  });
}
