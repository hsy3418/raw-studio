// Standalone test-harness diagnostic; real loopback HTTP, not product behavior.
const { firefox, chromium } = require('../../e2e/node_modules/playwright');
const http = require('node:http');
const fs = require('node:fs');
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const bounded = (p, ms = 5000) => Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error('bounded probe timeout')), ms).unref())]);
(async () => {
  const server = http.createServer((req, res) => { res.setHeader('Content-Type', req.url === '/' ? 'text/html' : 'text/plain'); res.end(req.url === '/' ? '<title>route lifecycle probe</title>' : 'real response '+req.url); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  const results=[];
  try {
    for (const [name, type] of [['firefox',firefox], ['chromium',chromium]]) {
      for (const drainFirst of [false,true]) {
        const browser=await type.launch({headless:true});
        const page=await browser.newPage();
        const hold=deferred(), bypass=deferred(), heldReady=deferred(), bypassReady=deferred(), heldDone=deferred(), bypassDone=deferred();
        const events=[], errors=[]; let unroute;
        try {
          await page.goto(url);
          await page.route('**/api/**',async route => {
            if (route.request().url().endsWith('/held')) {
              try { const response=await route.fetch(); heldReady.resolve();events.push('held fetched'); await hold.promise;events.push('held fulfill');await route.fulfill({response});events.push('held fulfilled'); }
              catch(e) {errors.push(e.message);events.push('held threw');}
              finally {heldDone.resolve();}
            } else {
              try {bypassReady.resolve();await bypass.promise;await route.continue();events.push('bypass continued');}
              catch(e) {errors.push(e.message);}
              finally {bypassDone.resolve();}
            }
          });
          await page.evaluate(() => { void fetch('/api/held').catch(()=>{}); }); await bounded(heldReady.promise);
          await page.evaluate(() => { void fetch('/api/bypass').catch(()=>{}); }); await bounded(bypassReady.promise);
          if (!drainFirst) {
            const implicit=page.waitForResponse(r=>r.url().endsWith('/api/held'),{timeout:3000}).then(()=>true,()=>false);
            events.push('unroute starts with held callback pending');
            unroute=page.unrouteAll({behavior:'wait'});
            bypass.resolve();await bounded(bypassDone.promise);
            events.push('held implicitly released before gate='+await implicit);
            hold.resolve();try {await bounded(unroute);} catch(e) {errors.push('unroute wait: '+e.message);}
          } else {
            hold.resolve();await bounded(heldDone.promise);bypass.resolve();
            events.push('unroute starts after held callback settles');await page.unrouteAll({behavior:'wait'});
          }
          results.push({browser:name,version:browser.version(),drainFirst,events,errors});
        } finally {console.log(JSON.stringify({browser:name,drainFirst,events,errors}));hold.resolve();bypass.resolve();await browser.close();}
      }
    }
  } finally {await new Promise(r=>server.close(r));}
  fs.writeFileSync(process.argv[2] || '/tmp/raw-mask-route-drain-repro.json',JSON.stringify(results,null,2));
  const assert = require('node:assert/strict');
  for (const name of ['firefox','chromium']) {
    assert(results.find(r=>r.browser===name&&!r.drainFirst).errors.some(e=>e.includes('Route is already handled')));
    assert.deepEqual(results.find(r=>r.browser===name&&r.drainFirst).errors,[]);
  }
  console.log(JSON.stringify(results,null,2));
})().catch(e=>{console.error(e);process.exitCode=1});
