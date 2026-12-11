// DRIVE-CASE-1 (FR-82): test-changed.mjs runs vitest from a root with an upper-case drive letter on Windows, so a
// session whose cwd became c:\... (after a worktree switch) no longer fails every file with "failed to find the runner".
import { describe, expect, it } from 'vitest';
import { upperDrive } from '../test-changed.mjs';

describe('upperDrive', () => {
  it('upper-cases a lower-case drive letter on win32', () => {
    expect(upperDrive('c:\\prosjekter\\repo', 'win32')).toBe('C:\\prosjekter\\repo');
    expect(upperDrive('d:/x/y', 'win32')).toBe('D:/x/y');
  });

  it('leaves an upper-case drive, a path without one and other platforms alone', () => {
    expect(upperDrive('C:\\prosjekter\\repo', 'win32')).toBe('C:\\prosjekter\\repo');
    expect(upperDrive('\\\\server\\share\\x', 'win32')).toBe('\\\\server\\share\\x');
    expect(upperDrive('c:/odd/but/posix', 'linux')).toBe('c:/odd/but/posix');
    expect(upperDrive('/home/x', 'darwin')).toBe('/home/x');
  });

  it('gives a non-string back unchanged', () => {
    expect(upperDrive(null, 'win32')).toBe(null);
    expect(upperDrive(undefined, 'win32')).toBe(undefined);
  });
});
