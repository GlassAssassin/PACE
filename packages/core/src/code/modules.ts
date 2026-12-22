// How the files of a level's project of several files find one another in the JavaScript and
// TypeScript runner (`apps/sandbox/src/workers/js.worker.ts`). It is here, and not in the worker,
// so that it can be tested without starting an interpreter. It imports nothing.

/**
 * Which of a project's files an `import` names, or why none.
 *
 * A file is named by its own name, with or without "./" in front: "./helpers.js", "helpers.js".
 * The ending may be left off ("./helpers"), and in TypeScript "./helpers.js" also finds helpers.ts,
 * as the TypeScript compiler allows. Anything with a folder in it finds nothing: a project has no
 * folders, and nothing outside its own files exists in the runner.
 */
export function resolveProjectImport(requested: string, names: ReadonlySet<string>, language: 'javascript' | 'typescript'): { value: string } | { error: Error } {
  const plain = requested.replace(/^\.\//, '');
  const ending = language === 'typescript' ? '.ts' : '.js';
  const tries = [plain, `${plain}${ending}`, ...(language === 'typescript' && plain.endsWith('.js') ? [`${plain.slice(0, -3)}.ts`] : [])];
  const found = /[\\/]|^\.\.?$/.test(plain) ? undefined : tries.find((name) => names.has(name));
  if (found) return { value: found };
  const asked = requested.length > 80 ? `${requested.slice(0, 80)}…` : requested;
  const all = [...names];
  return { error: new Error(`"${asked}" is not one of this project's files. A file can import only the other files of the project, by name, for example "./${all[0] ?? `helpers${ending}`}". The files are: ${all.join(', ')}.`) };
}
