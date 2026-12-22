import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { expect, it } from 'vitest';

// A hidden source file works on the machine that has it and is missing everywhere else.
it.skipIf(!existsSync('.git'))('no source file is hidden from the repository by an ignore rule', () => {
  const hidden = execFileSync('git', [
    'ls-files',
    '-oi',
    '--exclude-standard',
    'src',
    'scripts',
    'db',
    'tests',
    'public',
  ]);
  expect(hidden.toString().trim()).toBe('');
});
