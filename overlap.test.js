const assert = require('node:assert/strict');
const { wcrOverlap, wcrSame } = require('./overlap.js');

const img = (name, level) => ({ key: name, pixels: new Array(64 * 64).fill(level), ratio: 0.5 });
const [a, b, c, d, e] = ['a', 'b', 'c', 'd', 'e'].map((n, i) => img(n, i * 40));

assert.equal(wcrOverlap([a, b, c], [d, e]), 0);
assert.equal(wcrOverlap([a, b, c], [c, d]), 1);
assert.equal(wcrOverlap([a, b, c], [b, c, d]), 2);
assert.equal(wcrOverlap([a, b], [a, b]), 2);
assert.equal(wcrOverlap([a, b, c], [a, e]), 0); // must be the end of the previous chapter
assert.equal(wcrOverlap([], [a]), 0);

// Same picture under a different address (e.g. re-encoded slightly) still matches.
assert.ok(wcrSame({ ...c, key: 'x' }, { ...img('y', 82), key: 'y' })); // 80 vs 82
assert.ok(!wcrSame(a, b));
// Without pixels, fall back to the address.
assert.ok(wcrSame({ key: 'p', pixels: null }, { key: 'p', pixels: null }));
assert.ok(!wcrSame({ key: 'p', pixels: null }, { key: 'q', pixels: null }));
console.log('ok');
