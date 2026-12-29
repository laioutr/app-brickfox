import { BrickfoxError } from './brickfoxError';

/** brickfox took too long, which a smaller page may avoid. */
export class BrickfoxTimeout extends BrickfoxError {
  override name = 'BrickfoxTimeout';
}
