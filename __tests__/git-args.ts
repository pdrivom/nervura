/** What a git call asks for, without the `-c name=value` pairs src/git.ts puts first. */
export function gitCommand(args: unknown): string[] {
  let rest = Array.isArray(args) ? (args as string[]) : [];
  while (rest[0] === '-c') rest = rest.slice(2);
  return rest;
}
