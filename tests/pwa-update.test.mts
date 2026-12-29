/* One tap, one reload, however many deploys were missed.

   The page half of the update path, driven against a stand-in registration.
   Each case needs a fresh copy of the module, since it keeps its state at
   module level, hence the query string on the import. */

const ROOT = new URL('../src', import.meta.url).href;

let fails = 0;
const check = (name: string, cond: boolean, extra = '') => {
  if (cond) console.log(`ok   ${name}`);
  else { fails++; console.log(`FAIL ${name} ${extra}`); }
};
const tick = () => new Promise((r) => setTimeout(r, 5));

class Worker_ extends EventTarget {
  posted = 0;
  state: string;
  constructor(state: string) { super(); this.state = state; }
  postMessage() { this.posted++; }
  to(state: string) { this.state = state; this.dispatchEvent(new Event('statechange')); }
}

let n = 0;
async function boot(onTap: (reg: any) => Promise<void>) {
  const old = new Worker_('installed');
  let tapped = false;
  const reg: any = Object.assign(new EventTarget(), {
    waiting: old,
    installing: null,
    update: () => (tapped ? onTap(reg) : Promise.resolve()),
  });
  const container = Object.assign(new EventTarget(), {
    controller: {},
    register: () => Promise.resolve(reg),
  });
  const win: any = Object.assign(new EventTarget(), {
    reloads: 0,
    location: { reload: () => { win.reloads++; } },
  });
  const def = (k: string, value: unknown) =>
    Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  def('navigator', { serviceWorker: container });
  def('window', win);
  def('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));

  const mod = await import(`${ROOT}/pwa/update.ts?case=${n++}`);
  mod.registerServiceWorker();
  win.dispatchEvent(new Event('load'));
  await tick();
  return { old, reg, win, container, tap: () => { tapped = true; void mod.applyUpdate(); } };
}

/* ── nothing newer ── */
{
  const t = await boot(async () => {});
  t.tap();
  await tick();
  check('with one build waiting, that one is taken', t.old.posted === 1);
  t.container.dispatchEvent(new Event('controllerchange'));
  check('and the page reloads once', t.win.reloads === 1);
}

/* ── the offered build has been superseded ── */
{
  const newer = new Worker_('installing');
  const t = await boot(async (reg) => { reg.installing = newer; });
  t.tap();
  await tick();
  check('a newer build still downloading is waited for', t.old.posted === 0 && newer.posted === 0);
  t.reg.installing = null;
  t.reg.waiting = newer;
  t.old.to('redundant');
  newer.to('installed');
  await tick();
  check('and taken instead of the one offered', newer.posted === 1 && t.old.posted === 0);
}

/* ── the newer build fails to install ── */
{
  const broken = new Worker_('installing');
  const t = await boot(async (reg) => { reg.installing = broken; });
  t.tap();
  await tick();
  t.reg.installing = null;
  broken.to('redundant');
  await tick();
  check('a newer build that fails leaves the offered one to take', t.old.posted === 1);
}

/* ── offline ── */
{
  const t = await boot(() => Promise.reject(new Error('offline')));
  t.tap();
  await tick();
  check('offline, the build in hand is taken', t.old.posted === 1);
}

/* ── another tab got there first ── */
{
  const t = await boot(async (reg) => { reg.waiting = null; });
  t.tap();
  await tick();
  check('with nothing left waiting, the page just reloads', t.win.reloads === 1);
}

console.log(fails === 0 ? '\nALL PASS' : `\n${fails} FAILURES`);
process.exit(fails ? 1 : 0);
