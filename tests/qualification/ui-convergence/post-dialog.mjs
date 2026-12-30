import assert from 'node:assert/strict';

// A busy Playwright process can miss the entire interval between its first
// visible sample and its deadline. Time the response and removal on one clock
// in the page, even when the test receives the result after the deadline.
export async function checkPostDialog(dialog, path, name, submit) {
  const observation = await dialog.evaluateHandle((modal, path) => {
    const url = new URL(path, location.href).href;
    const since = performance.now();
    let observer;
    const removed = new Promise(resolve => {
      observer = new MutationObserver(() => {
        if (modal.isConnected) return;
        resolve(performance.now());
        observer.disconnect();
      });
      observer.observe(document.body, {childList: true, subtree: true});
    });
    return {
      async elapsed(limit) {
        const receipts = performance.getEntriesByName(url, 'resource')
          .filter(entry => entry.startTime >= since).map(entry => entry.responseEnd);
        if (receipts.length !== 1 || !receipts[0]) throw new Error(`Expected one completed request to ${path}.`);
        // The receipt can arrive before the dialog's refresh finishes.
        // Only the remainder of the original five seconds is available.
        const [received] = receipts;
        let timer;
        const deadline = new Promise(resolve => {
          timer = setTimeout(() => resolve(null), Math.max(0, received + limit - performance.now()));
        });
        const closed = await Promise.race([removed, deadline]);
        clearTimeout(timer);
        return closed === null ? null : closed - received;
      },
      stop() { observer.disconnect(); },
    };
  }, path);
  const page = dialog.page();
  let submissions = 0;
  const count = request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === path) submissions++;
  };
  page.on('request', count);
  try {
    const result = await submit();
    const limit = 5000;
    const elapsed = await observation.evaluate((watch, ms) => watch.elapsed(ms), limit);
    assert.notEqual(elapsed, null, `${name} dialog still open five seconds after the response.`);
    assert.ok(elapsed >= 0 && elapsed <= limit,
      `${name} dialog must close within five seconds after the response (${elapsed} ms).`);
    assert.ok(await dialog.isHidden(), `${name} dialog stayed closed.`);
    assert.equal(submissions, 1, `${name} submitted exactly once.`);
    console.log(`${name} dialog closed ${Math.round(elapsed)} ms after the response.`);
    return result;
  } finally {
    page.off('request', count);
    await observation.evaluate(watch => watch.stop());
    await observation.dispose();
  }
}
