import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { nextGlide, windowEnded } from '../src/glide.ts';

const still = (at: number) => ({ target: at, current: at, glide: null });
/** Going from 20 % to 60 %, halfway. */
const moving = { target: 60, current: 40, glide: { from: 20, elapsed: 1000 } };

describe('nextGlide', () => {
  it('leaves from the position drawn', () => {
    assert.deepEqual(nextGlide(still(20), 60), { from: 20, elapsed: 0 });
    assert.deepEqual(nextGlide(still(90), 0), { from: 90, elapsed: 0 });
  });

  it('is null when the position does not change', () => {
    assert.equal(nextGlide(still(20), 20), null);
  });

  it('goes on when the page is drawn again with the same target, or nearly', () => {
    assert.equal(nextGlide(moving, 60), moving.glide);
    assert.equal(nextGlide(moving, 60.2), moving.glide);
  });

  it('starts over from where it is on screen when the target changes', () => {
    assert.deepEqual(nextGlide(moving, 75), { from: 40, elapsed: 0 });
  });
});

describe('windowEnded', () => {
  const reset = Date.parse('2026-12-07T18:00:00Z');
  const HOUR = 3_600_000;

  it('is true when the reset time moves to the one of the next window', () => {
    assert.equal(windowEnded(reset, reset + 5 * HOUR), true);
  });

  it('is true when the window has no reset time any more, as a session not started', () => {
    assert.equal(windowEnded(reset, null), true);
  });

  it('is false within a window, whose reset time may move by a minute', () => {
    assert.equal(windowEnded(reset, reset), false);
    assert.equal(windowEnded(reset, reset + 60_000), false);
  });

  it('is false in the preview, where the time left goes down faster than the clock', () => {
    assert.equal(windowEnded(reset, reset - HOUR), false);
  });

  it('is false when a window starts after none', () => {
    assert.equal(windowEnded(null, reset), false);
    assert.equal(windowEnded(null, null), false);
  });
});
