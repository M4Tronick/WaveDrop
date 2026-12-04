'use strict';

// Checks on main.js, which runs only inside Electron and has no unit tests.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');

test('the clipboard is read through readClipboard only (in Electron 44 readText gives a Promise)', () => {
  // A bare clipboard.readText().trim() threw, and right-click on a device
  // showed no menu at all.
  assert.match(main, /const readClipboard = \(\) => Promise\.resolve\(clipboard\.readText\(\)\)/);
  assert.equal((main.match(/clipboard\.readText\(/g) || []).length, 1, 'no other direct reads');
  assert.match(main, /ipcMain\.handle\('peer:menu', async /);
  assert.match(main, /await readClipboard\(\)/);
});
