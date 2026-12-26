import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { jarvisCliPath, signInCommand } from './cliProbes';

const ДОМ = '/Users/t/Library/Application Support/Rujarvis';
const NODE = path.join(ДОМ, 'node', 'bin', 'node');

describe('команда входа, которую человек набирает сам', () => {
  it('CLI стоит у человека — коротко, по имени', () => {
    expect(signInCommand('claude', 'darwin', ДОМ, () => true, '/opt/homebrew/bin/claude')).toBe('claude auth login');
    expect(signInCommand('codex', 'win32', ДОМ, () => true, jarvisCliPath('codex', ДОМ, 'win32'))).toBe('codex login');
  });

  it('мак, CLI в папке Джарвиса — полным путём, Codex ещё и через Node оттуда же', () => {
    const claude = jarvisCliPath('claude', ДОМ, 'darwin');
    const codex = jarvisCliPath('codex', ДОМ, 'darwin');
    expect(signInCommand('claude', 'darwin', ДОМ, () => true, claude)).toBe(`"${claude}" auth login`);
    expect(signInCommand('codex', 'darwin', ДОМ, (ф) => ф === NODE, codex)).toBe(`"${NODE}" "${codex}" login`);
    expect(signInCommand('codex', 'darwin', ДОМ, () => false, codex)).toBe(`"${codex}" login`);
  });
});
