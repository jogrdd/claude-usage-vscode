// Writing files that several windows read at the same time. No `vscode` import.
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * Writes through a temporary file, so that no window ever reads half a file, creating the folder
 * if needed. Fails quietly.
 */
export function writeAtomic(file: string, content: string): void {
  // Random, not the pid: windows in different containers can have the same pid.
  const tmp = `${file}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, content);
    fs.renameSync(tmp, file);
  } catch {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* nothing to clean up */
    }
  }
}
