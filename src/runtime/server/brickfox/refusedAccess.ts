import type { BrickfoxAccess } from './client';

/**
 * Remembers an access brickfox refused, so the retries of a run and other runs of the same server do not send it again. A
 * server that has nothing to do is stopped, so a later scheduled run does try it once more.
 */
export class RefusedAccess {
  private readonly refused = new Set<string>();
  private readonly keyOf = ({ email, password }: BrickfoxAccess) => JSON.stringify([email, password]);

  has = (access: BrickfoxAccess) => this.refused.has(this.keyOf(access));
  add = (access: BrickfoxAccess) => {
    this.refused.add(this.keyOf(access));
  };
  /** For a person who checks again: the access may have been put right at brickfox. */
  forget = (access: BrickfoxAccess) => {
    this.refused.delete(this.keyOf(access));
  };
}
