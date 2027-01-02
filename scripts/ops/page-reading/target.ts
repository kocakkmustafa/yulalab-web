/**
 * Where the reading run may send requests: this computer, or the public site under the one name written here.
 * There is no option and no variable for an address.
 */
export const PUBLIC_ORIGIN = "https://yulalab.com";
export const SENTENCE = "I send reading traffic to yulalab.com now";
const CI_VARIABLES = ["CI", "CONTINUOUS_INTEGRATION", "GITHUB_ACTIONS", "BUILD_NUMBER", "RUN_ID"] as const;

export type Target = Readonly<{ origin: string; public: boolean }>;
const made = new WeakSet<Target>();
const give = (origin: string, isPublic: boolean): Target => {
  const target = Object.freeze({ origin, public: isPublic });
  made.add(target);
  return target;
};
export class RefusedError extends Error {
  constructor(reason: string) {
    super(`page reading: refused (${reason})`);
    this.name = "RefusedError";
  }
}

export function localTarget(port: number): Target {
  if (!Number.isInteger(port) || port < 1024 || port > 65_535) throw new RefusedError("a local run names a port from 1024");
  return give(`http://127.0.0.1:${port}`, false);
}

type Keyboard = { env: Readonly<Record<string, string | undefined>>; isTerminal: boolean; ask: (question: string) => Promise<string> };
/** Only for a person at a terminal who types the sentence; never in an automated job. */
export async function publicTarget({ env, isTerminal, ask }: Keyboard): Promise<Target> {
  const found = CI_VARIABLES.find((name) => env[name] !== undefined);
  if (found) throw new RefusedError(`the variable ${found} says this is an automated job`);
  if (!isTerminal) throw new RefusedError("no terminal, so nobody is at the keyboard");
  const typed = await ask(`This sends reading traffic to the public site.\nTo go on, type: ${SENTENCE}\n> `);
  if (typed !== SENTENCE) throw new RefusedError("the sentence was not typed");
  return give(PUBLIC_ORIGIN, true);
}

/** Every request goes through this: a target that was not made above is not one. */
export function checked(target: Target): URL {
  if (!made.has(target)) throw new RefusedError("not a target of this tool");
  return new URL(target.origin);
}
