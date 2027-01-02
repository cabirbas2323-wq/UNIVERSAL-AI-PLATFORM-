/** Desktop-only transport for UAP's existing hardened local profile initializer.
 * The token is emitted once to the owning WinForms process over redirected
 * stdout; it is never written to profile files, logs or environment variables. */
import { initializeLocalOwnerProfile } from '../app/scripts/local-owner-profile.mjs';

try {
  const args = process.argv.slice(2);
  if (args.length !== 2 || args[0] !== '--init') throw new Error();
  const { token } = initializeLocalOwnerProfile(args[1]);
  process.stdout.write(token + '\n');
} catch {
  process.stderr.write('UAP_DESKTOP_PROFILE_INIT_FAILED\n');
  process.exitCode = 1;
}
