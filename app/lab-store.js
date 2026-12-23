// What: keeps the test lab away from the normal page's settings (?lab=).
// Never: change anything without ?lab=, or load after another file of app/.
/* The test lab's settings (?lab=..., item WEBKIT-LAB): the page sees an empty localStorage and its writes stay in memory (only
   the lab's own key is real), so a test that kills the tab never changes the settings of the normal page.
   First of the page's files: the others read their settings as soon as they load. app.js opens the lab itself (lab.js). */
'use strict';

const LAB = /[?&]lab=/.test(location.search);

function settingsInMemory() {
  const P = Storage.prototype,
    { getItem, setItem, removeItem } = P,
    ls = localStorage,
    mem = new Map();
  const real = (t, k) => t !== ls || String(k) === 'inkshell-lab';
  P.getItem = function (k) {
    return real(this, k) ? getItem.call(this, k) : mem.has(String(k)) ? mem.get(String(k)) : null;
  };
  P.setItem = function (k, v) {
    if (real(this, k)) setItem.call(this, k, v);
    else mem.set(String(k), String(v));
  };
  P.removeItem = function (k) {
    if (real(this, k)) removeItem.call(this, k);
    else mem.delete(String(k));
  };
}
if (LAB)
  try {
    settingsInMemory();
  } catch (e) {}
