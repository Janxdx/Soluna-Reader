/* How a store tells sync that a reading session has just ended.

   Separate from `soluna:changed`, which fires on every page turn and is
   debounced for that reason. The end of a session is the moment you put one
   device down, possibly to pick up another, so it is not made to wait. An
   event rather than a call because sync imports the stores already. */

export const SESSION_ENDED = 'soluna:session-ended';

export function sessionEnded(): void {
  dispatchEvent(new CustomEvent(SESSION_ENDED));
}
