import { MIDDLE, measure, PITCH, pointOn, ROWS, wires, type Layout, type Plane, type Point, type Wire } from './layout';
import { baseName, STATE_LABEL, type CodeLine, type NightFile } from './night';

/**
 * The dashboard's picture of a night: a tilted surface with a deep opening in it, and the server at its bottom.
 * Files wait on the left. A light carries each one over the edge down to the server, back up through the two checks,
 * and on to the finished drafts on the right. It is drawn with plain elements in CSS 3D and three canvases for the
 * wires, so it needs no 3D library. NightScene.tsx puts it on a page.
 */

export type Mode = 'run' | 'done' | 'idle';
export interface SceneInput {
  mode: Mode;
  files: NightFile[];
  /** What stands on the left when nothing runs. */
  repositories: Array<{ id: string; name: string; ready: boolean }>;
}

type Tone = 'gold' | 'need';
type Check = 'tests' | 'sonar';

const RGB: Record<Tone, string> = { gold: '230,182,84', need: '255,130,80' };
const HOT = '255,240,205';

/** Small things Vigilante cleans up, floating at different depths: text, left, top, size, nearness. */
const BITS: Array<[string, number, number, number, number]> = [
  ['===', 0.03, 0.66, 30, 0.9],
  ['?.', 0.93, 0.8, 44, 1.3],
  ['import', 0.06, 0.82, 20, 0.5],
  ['parseInt()', 0.72, 0.84, 22, 0.7],
  ['{ }', 0.82, 0.62, 40, 1.2],
  ['const', 0.91, 0.64, 24, 0.6],
  ['=>', 0.7, 0.66, 34, 1],
];
const ONLY_WHEN_WIDE = ['import', 'parseInt()', '=>', '{ }'];

const DRAFT = '<path d="M7 1L13 7L7 13L1 7Z" fill="var(--fill)"/>';
const WAITING = '<circle cx="7" cy="7" r="5" fill="none" stroke="var(--soft)" stroke-width="1.5"/>';
const NEEDS = '<path d="M7 1L13.5 12.5H.5Z" fill="var(--need)"/>';
const READY = '<path d="M1.5 7.5L5.5 11.5L12.5 3" fill="none" stroke="var(--gold)" stroke-width="2.2"/>';

/** Files that end come first, then those at work, then those that wait. */
const turn = ({ state }: NightFile) => (state === 'draft' || state === 'needs' || state === 'skipped' ? 0 : state === 'waiting' ? 2 : 1);

export class Scene {
  private readonly calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  private readonly part: Record<string, HTMLElement> = {};
  private readonly pens: Record<Plane, CanvasRenderingContext2D>;
  private readonly bits: Array<{ el: HTMLElement; near: number; text: string }> = [];
  private readonly observers: Array<{ disconnect(): void }> = [];
  private readonly leaving = new AbortController();
  private at: Layout;
  private view = new DOMMatrix();
  /** Lifts the picture, because its tilt moves the top edge down. */
  private lift = 0;

  private mode: Mode = 'idle';
  /** What the picture shows. It can be behind the newest input while a file is still on its way. */
  private shown = new Map<string, NightFile>();
  private waiting: Array<{ id: string; el: HTMLElement; y: number }> = [];
  private places: Array<{ id: string; el: HTMLElement; tone: Tone } | null> = Array(ROWS).fill(null);
  private inputs: SceneInput[] = [];
  private playing = false;
  /** The change that the server box shows, to show it once and not twice. */
  private openCode?: string;
  /** A new number ends the slide show of the night's changes. */
  private round = 0;
  private retry = false;

  private lights: Array<{ wire: Wire; ms: number; tone: Tone; t: number; end: () => void }> = [];
  private sparks: Array<{ x: number; y: number; tone: Tone; angle: number; reach: number; age: number; life: number }> = [];
  private rings: Array<{ x: number; y: number; r: number; tone: Tone; age: number }> = [];
  private timers: Array<{ left: number; end: () => void }> = [];
  /** How far the wires have grown, and the server's glow after something happened. Both from 0 to 1. */
  private grown: number;
  private beat = 0;
  private pointer: Point = [0, 0];
  private soft: Point = [0, 0];
  private onScreen = true;
  private last = 0;
  private frameId = 0;
  private over = false;

  constructor(private readonly root: HTMLElement) {
    for (const el of root.querySelectorAll<HTMLElement>('[data-part]')) this.part[el.dataset.part!] = el;
    const pen = (name: string) => (this.part[name] as HTMLCanvasElement).getContext('2d')!;
    this.pens = { surface: pen('wires'), wall: pen('far'), ground: pen('ground') };
    this.grown = this.calm ? 1 : 0;
    for (const [text, left, top, size, near] of BITS) {
      const el = document.createElement('span');
      el.className = 'bit';
      el.textContent = text;
      el.style.cssText = `left:${left * 100}%;top:${top * 100}%;font-size:${size}px;opacity:${0.1 + near * 0.09};filter:blur(${Math.abs(near - 1) * 2.5}px)`;
      this.part.world.append(el);
      this.bits.push({ el, near, text });
    }
    this.at = measure(root.clientWidth);
    this.arrange();
    const sized = new ResizeObserver(() => {
      if (root.clientWidth !== this.at.width) this.arrange();
    });
    sized.observe(root);
    const seen = new IntersectionObserver(([entry]) => {
      this.onScreen = entry.isIntersecting;
    });
    seen.observe(root);
    this.observers.push(sized, seen);
    addEventListener(
      'pointermove',
      (e) => {
        this.pointer = [(e.clientX / innerWidth - 0.5) * 2, (e.clientY / innerHeight - 0.5) * 2];
      },
      { signal: this.leaving.signal, passive: true },
    );
    this.frameId = requestAnimationFrame(this.frame);
  }

  destroy(): void {
    this.over = true;
    this.round++;
    cancelAnimationFrame(this.frameId);
    this.leaving.abort();
    for (const observer of this.observers) observer.disconnect();
    for (const item of [...this.waiting, ...this.places, ...this.bits]) item?.el.remove();
  }

  /** Shows a new state of the night. What changed since the last one is played, one step after the other. */
  show(input: SceneInput): void {
    this.inputs.push(input);
    if (!this.playing) void this.play();
  }

  private async play(): Promise<void> {
    this.playing = true;
    while (this.inputs.length > 0 && !this.over) {
      // Far behind, or nobody was looking: go on from the newest state
      if (this.inputs.length > 2 || document.hidden) this.inputs = this.inputs.slice(-1);
      const input = this.inputs.shift()!;
      const sameNight = input.files.some((file) => this.shown.has(file.id));
      if (input.mode === 'run' && this.mode === 'run' && sameNight && !document.hidden) await this.playSteps(input);
      else this.jump(input, sameNight && input.mode !== 'idle');
    }
    this.playing = false;
  }

  /* From one state to the next */

  private jump(input: SceneInput, sameNight: boolean): void {
    this.round++;
    this.mode = input.mode;
    this.retry = false;
    if (!sameNight) {
      this.grown = this.calm ? 1 : 0;
      for (const item of [...this.waiting, ...this.places]) item?.el.remove();
      this.waiting = [];
      this.places = Array(ROWS).fill(null);
    }
    this.shown = new Map(input.files.map((file) => [file.id, file]));
    this.fillWaiting(input.repositories);
    this.fillPlaces();
    this.heads();
    if (input.mode === 'done') {
      const count = (state: NightFile['state']) => input.files.filter((file) => file.state === state).length;
      const [drafts, failed] = [count('draft'), count('needs')];
      this.check('tests', '', [drafts && `${drafts} passed`, failed && `${failed} failed`].filter(Boolean).join(', '));
      this.check('sonar', '', drafts ? `${drafts} passed` : '');
      if (!sameNight) this.places.forEach((place, i) => place && this.burst(this.at.out[i], place.tone, 7, 10));
      void this.goThroughChanges();
      return;
    }
    const busy = input.files.find((file) => ['fixing', 'testing', 'checking'].includes(file.state));
    const running = (name: Check, on: boolean) => this.check(name, on ? 'on' : '', on ? 'Running' : '');
    running('tests', busy?.state === 'testing');
    running('sonar', busy?.state === 'checking');
    if (busy) this.open(busy, STATE_LABEL[busy.state]);
    else if (input.mode === 'idle') this.empty('No shift running', 'Idle');
    else this.empty(input.files.length > 0 ? 'Between two files' : 'Looking for files to fix', 'Working');
  }

  private async playSteps(input: SceneInput): Promise<void> {
    this.round++;
    const changed = input.files
      .map((now) => ({ now, before: this.shown.get(now.id) ?? { ...now, state: 'waiting' as const } }))
      .filter(({ now, before }) => !this.shown.has(now.id) || before.state !== now.state || before.tries !== now.tries)
      .sort((a, b) => turn(a.now) - turn(b.now));
    for (const { now, before } of changed) {
      if (this.over) return;
      await this.step(before, now);
    }
    for (const file of input.files) this.shown.set(file.id, file);
    this.heads();
  }

  /** Plays the way of one file, also when it went several steps since the last look. */
  private async step(before: NightFile, now: NightFile): Promise<void> {
    let state = before.state;
    const reach = (next: NightFile['state']) => {
      state = next;
      this.shown.set(now.id, { ...now, state: next });
      this.fillWaiting([]);
      this.heads();
    };
    const fix = async () => {
      this.beat = 1;
      this.open(now, now.tries > 0 ? 'Second try' : 'Fixing');
      await this.wait(700);
    };
    const test = async () => {
      this.burst([this.at.outlet, this.at.hole[1]], 'gold', 8, 6);
      this.say('Testing');
      await this.fly(wires.toTests(this.at), 750);
      this.check('tests', 'on', 'Running');
      this.burst(this.at.tests, 'gold', 12, 38);
      reach('testing');
      await this.wait(500);
    };
    const analyse = async () => {
      this.check('tests', '', 'Passed');
      this.say('Checking');
      await this.fly(wires.toSonar(this.at), 520);
      this.check('sonar', 'on', 'Running');
      this.burst(this.at.sonar, 'gold', 12, 38);
      reach('checking');
      await this.wait(500);
    };
    const refuse = async () => {
      const place: Check = state === 'checking' ? 'sonar' : 'tests';
      this.check(place, 'bad', 'Failed');
      this.say('Not good enough');
      this.burst(this.at[place], 'need', 16, 38);
      await this.wait(700);
    };
    const clear = () => {
      this.check('tests');
      this.check('sonar');
    };

    if (now.state === 'waiting' || now.state === 'skipped') {
      reach(now.state);
      clear();
      if (before.state !== 'waiting') this.empty('Between two files', 'Working');
      return;
    }
    if (state === 'waiting') {
      const wire = wires.toServer(this.at, this.placeOf(now.id));
      reach('fixing');
      await this.fly(wire, 1050);
      this.burst([this.at.inlet, this.at.hole[1]], 'gold', 14, 8);
      await fix();
    } else if (now.tries > before.tries && now.state !== 'needs') {
      await refuse();
      this.retry = true;
      await this.fly(wires.back(this.at), 1000, 'need');
      this.retry = false;
      clear();
      reach('fixing');
      await fix();
    }
    if (now.state === 'fixing') return;
    if (state === 'fixing') await test();
    if (now.state === 'testing') return;
    if (now.state === 'needs') {
      await refuse();
      const wire = state === 'checking' ? wires.toDraft : wires.toNeedsYou;
      reach('needs');
      await this.arrive(now.id, wire, 'need');
    } else {
      if (state === 'testing') await analyse();
      if (now.state === 'checking') return;
      this.check('sonar', '', 'Passed');
      if (now.code?.length && this.openCode === JSON.stringify(now.code)) this.say('Draft ready');
      else this.open(now, 'Draft ready');
      reach('draft');
      await this.arrive(now.id, wires.toDraft, 'gold');
    }
    await this.wait(now.code?.length ? 2200 : 700);
    clear();
  }

  private async arrive(id: string, wire: (at: Layout, i: number) => Wire, tone: Tone): Promise<void> {
    this.fillPlaces(id);
    const i = this.places.findIndex((place) => place?.id === id);
    if (i < 0) return;
    await this.fly(wire(this.at, i), 900, tone);
    this.places[i]?.el.classList.remove('none');
    this.burst(this.at.out[i], tone, 20, 12);
  }

  /** In the morning the server box goes through the night's changes, one after the other. */
  private async goThroughChanges(): Promise<void> {
    const mine = this.round;
    const changes = [...this.shown.values()].filter((file) => file.state === 'draft' && file.code?.length);
    if (changes.length === 0) {
      this.empty('All files are done', 'Finished');
      return;
    }
    for (let i = 0; this.round === mine; i = (i + 1) % changes.length) {
      const el = this.places.find((place) => place?.id === changes[i].id)?.el;
      this.open(changes[i], `Change ${i + 1} of ${changes.length}`);
      el?.classList.add('lit');
      if (this.calm) return;
      await this.wait(4200);
      el?.classList.remove('lit');
    }
  }

  /* The lists */

  private chip(id: string, shape: string, text: string, look: string): HTMLElement {
    const el = document.createElement('div');
    el.className = `file ${look}`;
    el.dataset.file = id;
    el.innerHTML = `<svg width="14" height="14" viewBox="0 0 14 14">${shape}</svg>`;
    const name = document.createElement('span');
    name.textContent = text;
    el.append(name);
    this.part.world.append(el);
    if (!this.calm) el.animate([{ opacity: 0, scale: 0.5 }, { scale: 1 }], { duration: 500, easing: 'cubic-bezier(.3,1.6,.5,1)' });
    return el;
  }

  private fillWaiting(repositories: SceneInput['repositories']): void {
    const rows = (
      this.mode === 'idle'
        ? repositories.map(({ id, name, ready }) => ({ id, name, shape: ready ? READY : NEEDS, look: ready ? '' : 'need' }))
        : [...this.shown.values()].filter((file) => file.state === 'waiting').map(({ id, path }) => ({ id, name: baseName(path), shape: WAITING, look: 'in' }))
    ).slice(0, ROWS);
    const old = new Map(this.waiting.map((item) => [item.id, item]));
    for (const { id, el } of this.waiting) {
      if (rows.some((row) => row.id === id)) continue;
      el.classList.add('gone');
      setTimeout(() => el.remove(), 600);
    }
    this.waiting = rows.map(({ id, name, shape, look }, i) => old.get(id) ?? { id, el: this.chip(id, shape, name, look), y: this.rowOf(i, rows.length) });
    this.putWaiting();
  }

  /** Gives finished files a place on the right. The one that is still on its way stays unseen. */
  private fillPlaces(onItsWay?: string): void {
    const finished = [...this.shown.values()].filter(({ state }) => state === 'draft' || state === 'needs');
    // When there are more than places, the newest stay
    const kept = new Set(finished.slice(-ROWS).map(({ id }) => id));
    if (onItsWay && !kept.has(onItsWay)) {
      kept.delete(finished.slice(-ROWS)[0].id);
      kept.add(onItsWay);
    }
    this.places = this.places.map((place) => {
      if (place && kept.has(place.id)) return place;
      place?.el.remove();
      return null;
    });
    for (const { id, path, state } of finished) {
      if (!kept.has(id) || this.places.some((place) => place?.id === id)) continue;
      const need = state === 'needs';
      const el = this.chip(id, need ? NEEDS : DRAFT, baseName(path), `${need ? 'need' : ''} ${id === onItsWay ? 'none' : ''}`);
      this.places[this.places.indexOf(null)] = { id, el, tone: need ? 'need' : 'gold' };
    }
    this.putPlaces();
  }

  private heads(): void {
    const idle = this.mode === 'idle';
    const head = (part: string, text: string, state: NightFile['state']) => {
      this.part[part].textContent = text;
      if (idle) return;
      const count = document.createElement('b');
      count.textContent = String([...this.shown.values()].filter((file) => file.state === state).length);
      this.part[part].append(count);
    };
    head('waitingHead', idle ? 'Your repositories' : 'Waiting', 'waiting');
    head('draftsHead', 'Drafts', 'draft');
    this.part.hint.textContent = idle ? 'The next drafts appear here.' : '';
  }

  private rowOf(i: number, count: number): number {
    if (this.at.small) return 46 + Math.floor(i / 3) * 30;
    return MIDDLE + (i - (count - 1) / 2) * (this.mode === 'idle' ? 46 : PITCH);
  }
  /** Where the wire of a waiting file begins. */
  private placeOf(id: string): Point {
    const i = this.waiting.findIndex((item) => item.id === id);
    if (i < 0) return this.at.small ? [65, 60] : [this.at.listWidth, MIDDLE];
    return [this.at.small ? 13 + (i % 3) * 26 : this.at.listWidth, this.waiting[i].y];
  }
  private put(el: HTMLElement, x: number, y: number): void {
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
  }
  private putWaiting(): void {
    const { small, listWidth } = this.at;
    this.waiting.forEach((item, i) => {
      if (small) item.y = this.rowOf(i, this.waiting.length);
      this.put(item.el, small ? this.placeOf(item.id)[0] - 11 : 0, item.y - (small ? 11 : 13));
      item.el.style.width = `${listWidth}px`;
    });
  }
  private putPlaces(): void {
    const { small, listWidth, out } = this.at;
    this.places.forEach((place, i) => {
      if (!place) return;
      this.put(place.el, small ? out[i][0] - 11 : out[i][0], out[i][1] - (small ? 11 : 13));
      place.el.style.width = `${listWidth}px`;
    });
  }

  /* The server box and the two checks */

  private say(text: string): void {
    this.part.say.textContent = text;
  }

  private check(name: Check, look: 'on' | 'bad' | '' = '', text = ''): void {
    this.part[name].className = `stage ${look}`;
    this.part[`${name}Text`].textContent = text;
  }

  private empty(file: string, state: string): void {
    this.openCode = undefined;
    this.part.hub.className = 'hub empty';
    this.part.hubFile.textContent = file;
    this.part.hubLines.innerHTML = [62, 80, 48, 70, 30].map((w) => `<b style="width:${w}%"></b>`).join('');
    this.say(state);
  }

  /** The change of a file when it is known, and until then what SonarQube asks for. */
  private open(file: NightFile, state: string): void {
    const known = Boolean(file.code?.length);
    this.openCode = JSON.stringify(file.code);
    this.part.hub.className = `hub ${known ? '' : 'asks'}`;
    this.part.hubFile.textContent = baseName(file.path);
    this.say(state);
    const lines: CodeLine[] = known ? file.code! : file.what.split('., ').slice(0, 3).map((text) => ({ kind: ' ', text }));
    const rows = lines.map(({ kind, text }, i) => {
      const row = document.createElement('div');
      row.className = `ln ${kind === '-' ? 'del' : kind === '+' ? 'add' : ''}`;
      row.style.setProperty('--i', String(i));
      const sign = document.createElement('s');
      sign.textContent = kind.trim();
      const code = document.createElement('code');
      code.textContent = text || ' ';
      row.append(sign, code);
      return row;
    });
    const scan = document.createElement('i');
    scan.className = 'scan';
    this.part.hubLines.replaceChildren(...rows, scan);
    if (known && !this.calm) void this.write(rows);
  }

  /** The old lines are struck out, then the new ones are typed. */
  private async write(rows: HTMLElement[]): Promise<void> {
    const replaced = () => this.over || !rows[0].isConnected;
    const { classList } = this.part.hub;
    classList.add('before');
    await this.wait(500);
    if (replaced()) return;
    classList.add('strike');
    await this.wait(420);
    if (replaced()) return;
    classList.remove('before', 'strike');
    const added = rows.filter((row) => row.classList.contains('add')).map((row) => row.lastElementChild!);
    const texts = added.map((code) => code.textContent ?? '');
    for (const code of added) code.textContent = '';
    for (const [i, code] of added.entries()) {
      const step = Math.max(2, Math.ceil(texts[i].length / 18));
      code.classList.add('typing');
      for (let k = step; k < texts[i].length + step; k += step) {
        code.textContent = texts[i].slice(0, k);
        await this.wait(30);
        if (replaced()) return;
      }
      code.classList.remove('typing');
    }
  }

  /* The view. The surface and everything below it share one camera. What lies below is drawn from back to front, in the
     order of the page, and is cut off exactly at the edge of the opening. */

  private arrange(): void {
    const { root, part } = this;
    this.at = measure(root.clientWidth);
    const { small, width, height, listWidth, box, hole: [, , hw, hh], depth, tilt } = this.at;
    root.classList.toggle('dots', small);
    const size = (name: string, w: number, h: number) => {
      part[name].style.width = `${w}px`;
      part[name].style.height = `${h}px`;
    };
    size('wallLeft', depth, hh);
    size('wallRight', depth, hh);
    size('flankLeft', box.thick, box.height);
    size('flankRight', box.thick, box.height);
    size('front', box.width, box.thick);
    size('hub', box.width, box.height);
    const sharp = Math.min(2, devicePixelRatio);
    const canvas = (name: string, plane: Plane, w: number, h: number) => {
      const el = part[name] as HTMLCanvasElement;
      el.width = w * sharp;
      el.height = h * sharp;
      size(name, w, h);
      this.pens[plane].setTransform(sharp, 0, 0, sharp, 0, 0);
    };
    canvas('wires', 'surface', width, height);
    canvas('far', 'wall', hw, depth);
    canvas('ground', 'ground', hw, hh);
    this.put(part.tests, ...this.at.tests);
    this.put(part.sonar, ...this.at.sonar);
    this.put(part.waitingHead, 0, 0);
    this.put(part.draftsHead, small ? 0 : width - listWidth, small ? 468 : 0);
    this.put(part.hint, width - listWidth, MIDDLE - 24);
    part.hint.style.width = `${listWidth}px`;
    part.world.style.height = `${height}px`;
    for (const { el, text } of this.bits) el.hidden = width < 1100 && ONLY_WHEN_WIDE.includes(text);
    this.waiting.forEach((item, i) => (item.y = this.rowOf(i, this.waiting.length)));
    this.putWaiting();
    this.putPlaces();
    this.lift = 0;
    this.lean(tilt, 0);
    this.lift = -this.project(width / 2, 0)[1] - (small ? 0 : 6);
    this.lean(tilt, 0);
    root.style.height = `${Math.ceil(this.project(width / 2, height)[1])}px`;
  }

  private lean(x: number, y: number): void {
    const { width, height, hole: [hx, hy, hw, hh], depth, box, gap, distance } = this.at;
    const eye = height * 0.8;
    const mid = width / 2;
    const world = `translate(${mid}px,${height * 0.3 + this.lift}px) rotateX(${x}deg) rotateY(${y}deg) scale3d(.955,.955,.955) translate(${-mid}px,${-height * 0.3}px)`;
    this.view = new DOMMatrix(`translate(${mid}px,${eye}px) perspective(${distance}px) translate(${-mid}px,${-eye}px) ${world}`);
    for (const layer of [this.part.below, this.part.surface]) {
      layer.style.perspective = `${distance}px`;
      layer.style.perspectiveOrigin = `50% ${eye}px`;
    }
    this.part.world.style.transform = world;
    const set = (name: string, a: number, b: number, c: number, turned = '') => {
      this.part[name].style.transform = `${world} translate3d(${a}px,${b}px,${c}px) ${turned}`;
    };
    const top = -depth + box.thick + this.beat * 12;
    const boxTop = hy + gap;
    set('ground', hx, hy, -depth);
    set('far', hx, hy, 0, 'rotateX(-90deg)');
    set('wallLeft', hx, hy, 0, 'rotateY(90deg)');
    set('wallRight', hx + hw, hy, 0, 'rotateY(90deg)');
    set('flankLeft', box.left, boxTop, top, 'rotateY(90deg)');
    set('flankRight', box.left + box.width, boxTop, top, 'rotateY(90deg)');
    set('front', box.left, boxTop + box.height, top, 'rotateX(-90deg)');
    set('hub', box.left, boxTop, top);
    const corners: Point[] = [[hx, hy], [hx + hw, hy], [hx + hw, hy + hh], [hx, hy + hh]];
    const edge = corners.map((corner) => this.project(...corner).map((v) => `${v.toFixed(1)}px`).join(' '));
    this.part.below.style.clipPath = `polygon(${edge.join(',')})`;
  }

  /** Where a place on the surface shows on the page. */
  private project(x: number, y: number): Point {
    const p = this.view.transformPoint(new DOMPoint(x, y, 0));
    return [p.x / p.w, p.y / p.w];
  }

  /* Drawing */

  /** The place after a share of the way, and the pen of the plane it lies on. */
  private along(wire: Wire, t: number): [CanvasRenderingContext2D, number, number] {
    let left = t;
    let piece = wire[0];
    for (piece of wire) {
      if (left <= piece.share) break;
      if (piece !== wire[wire.length - 1]) left -= piece.share;
    }
    return [this.pens[piece.plane], ...pointOn(piece.curve, Math.min(1, left / piece.share))];
  }

  private glow(c: CanvasRenderingContext2D, x: number, y: number, r: number, rgb: string, a: number): void {
    const g = c.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(${rgb},${a})`);
    g.addColorStop(0.35, `rgba(${rgb},${a * 0.35})`);
    g.addColorStop(1, `rgba(${rgb},0)`);
    c.fillStyle = g;
    c.fillRect(x - r, y - r, 2 * r, 2 * r);
  }

  private line(wire: Wire, color: string, width: number, upTo: number, dash: number[] = []): void {
    for (const { plane, curve } of wire) {
      const c = this.pens[plane];
      c.beginPath();
      c.setLineDash(dash);
      c.strokeStyle = color;
      c.lineWidth = plane === 'surface' ? width : width * 1.5;
      for (let i = 0; i <= 60; i++) c[i ? 'lineTo' : 'moveTo'](...pointOn(curve, (i / 60) * upTo));
      c.stroke();
      c.setLineDash([]);
    }
  }

  /** The opening: its far wall and ground, a grid that runs down into the dark, and the light of the server on them. */
  private drawOpening(dark: boolean, shown: number, edge: string): void {
    const { surface, wall, ground } = this.pens;
    const { hole: [hx, hy, hw, hh], depth, width, height } = this.at;
    const idle = this.mode === 'idle';
    const lit = idle ? 0.1 : 0.34 + this.beat * 0.4;
    const tones = dark ? ['#2a2112', '#120d06', '#090602'] : ['#efe4cb', '#cdbb92', '#b8a477'];
    let g = wall.createLinearGradient(0, 0, 0, depth);
    tones.forEach((tone, i) => g.addColorStop(i / 2, tone));
    wall.fillStyle = g;
    wall.fillRect(0, 0, hw, depth);
    g = wall.createLinearGradient(0, depth, 0, depth * 0.15);
    g.addColorStop(0, `rgba(${RGB.gold},${lit})`);
    g.addColorStop(1, `rgba(${RGB.gold},0)`);
    wall.fillStyle = g;
    wall.fillRect(0, 0, hw, depth);
    ground.fillStyle = tones[2];
    ground.fillRect(0, 0, hw, hh);
    this.glow(ground, hw / 2, hh * 0.45, hw * 0.62, RGB.gold, lit * 1.3);
    const step = hw / Math.round(hw / 44);
    wall.fillStyle = dark ? 'rgba(237,190,94,.16)' : 'rgba(90,62,14,.2)';
    ground.fillStyle = wall.fillStyle;
    for (let x = step; x < hw - 1; x += step) {
      wall.fillRect(x, 0, 1, depth);
      ground.fillRect(x, 0, 1, hh);
    }
    for (let y = 50; y < depth; y += 50) wall.fillRect(0, y, hw, 1);
    for (let y = 44; y < hh; y += 44) ground.fillRect(0, y, hw, 1);
    for (const name of ['wallLeft', 'wallRight']) this.part[name].style.setProperty('--lit', String(lit * shown));

    // The surface: a faint grid with the opening cut out, and a lit edge round it
    surface.save();
    surface.beginPath();
    surface.rect(0, 0, width, height);
    surface.rect(hx, hy, hw, hh);
    surface.clip('evenodd');
    surface.fillStyle = dark ? 'rgba(237,190,94,.055)' : 'rgba(90,62,14,.07)';
    for (let x = hx % step; x < width; x += step) surface.fillRect(x, 0, 1, height);
    for (let y = hy % 44; y < height; y += 44) surface.fillRect(0, y, width, 1);
    if (!idle) {
      surface.shadowColor = `rgba(${RGB.gold},${0.5 + this.beat * 0.5})`;
      surface.shadowBlur = 40 + this.beat * 30;
      surface.fillStyle = '#000';
      surface.fillRect(hx, hy, hw, hh);
    }
    surface.restore();
    surface.strokeStyle = edge;
    surface.lineWidth = 2;
    surface.strokeRect(hx, hy, hw, hh);
  }

  private paint(now: number, dt: number): void {
    const { at } = this;
    const c = this.pens.surface;
    const dark = document.documentElement.dataset.theme !== 'light';
    const ink = dark
      ? { page: '#000', wire: '#4a4130', done: '#a07b31', need: '#b0654a' }
      : { page: '#fff', wire: '#d2cbb9', done: '#d9a441', need: '#c9694a' };
    const grown = this.grown * this.grown * (3 - 2 * this.grown);
    const idle = this.mode === 'idle';
    const main = this.mode === 'run' ? ink.done : ink.wire;
    const dash = idle ? [3, 8] : [];
    c.clearRect(0, 0, at.width, at.height);
    this.drawOpening(dark, grown, idle ? ink.wire : ink.done);

    for (const { id } of this.waiting) this.line(wires.toServer(at, this.placeOf(id)), ink.wire, 1.5, grown, dash);
    this.places.forEach((place, i) => {
      if (!place) this.line(wires.toDraft(at, i), ink.wire, 1, grown, idle ? dash : [2, 7]);
      else if (place.tone === 'need') this.line(wires.toNeedsYou(at, i), ink.need, 1.8, grown);
      else this.line(wires.toDraft(at, i), ink.done, 1.8, grown);
    });
    this.line(wires.toTests(at), main, 1.8, grown, dash);
    this.line(wires.toSonar(at), main, 1.8, grown, dash);
    if (this.retry) this.line(wires.back(at), ink.need, 1.6, 1, [5, 6]);
    for (const x of [at.inlet, at.outlet]) { // where the wires pass through the surface
      c.beginPath();
      c.arc(x, at.hole[1], 5.5, 0, 7);
      c.fillStyle = ink.page;
      c.fill();
      c.strokeStyle = main;
      c.lineWidth = 2;
      c.stroke();
    }
    if (this.calm) return;

    if (dark) for (const pen of Object.values(this.pens)) pen.globalCompositeOperation = 'lighter';
    // Finished drafts keep a slow pulse on their wire
    if (this.mode === 'done') {
      this.places.forEach((place, i) => {
        if (place?.tone === 'gold') this.glow(...this.along(wires.toDraft(at, i), (now / 3200 + i * 0.137) % 1), 13, RGB.gold, 0.8);
      });
    }
    for (const { wire, tone, t } of this.lights) {
      const k = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      for (let j = 16; j >= 0; j--) this.glow(...this.along(wire, Math.max(0, k - j * 0.018)), 20 - j * 0.8, RGB[tone], 0.5 * (1 - j / 17));
      const here = this.along(wire, k);
      const deep = here[0] === c ? 1 : 1.5;
      this.glow(...here, 46 * deep, RGB[tone], 0.6);
      this.glow(...here, 11 * deep, dark ? HOT : RGB[tone], 1);
    }
    this.sparks = this.sparks.filter((s) => {
      s.age += dt;
      const k = s.age / s.life;
      if (k >= 1) return false;
      const r = s.reach * (1 - (1 - k) ** 3);
      this.glow(c, s.x + Math.cos(s.angle) * r, s.y + Math.sin(s.angle) * r + 26 * k * k, 7 * (1 - k) + 1, RGB[s.tone], 1 - k);
      return true;
    });
    this.rings = this.rings.filter((ring) => {
      ring.age += dt;
      const k = ring.age / 900;
      if (k >= 1) return false;
      c.beginPath();
      c.strokeStyle = `rgba(${RGB[ring.tone]},${(1 - k) * 0.9})`;
      c.lineWidth = 3 * (1 - k) + 0.4;
      c.arc(ring.x, ring.y, ring.r + 70 * (1 - (1 - k) ** 3), 0, 7);
      c.stroke();
      return true;
    });
    for (const pen of Object.values(this.pens)) pen.globalCompositeOperation = 'source-over';
  }

  private burst([x, y]: Point, tone: Tone, count: number, r: number): void {
    if (this.calm) return;
    this.rings.push({ x, y, r, tone, age: 0 });
    for (let i = 0; i < count; i++) {
      this.sparks.push({ x, y, tone, angle: (i / count) * 6.28 + Math.random() * 0.4, reach: 45 + Math.random() * 60, age: 0, life: 600 + Math.random() * 500 });
    }
  }

  /* One clock for everything that moves. Waiting is counted in frames shown, so a hidden tab pauses the picture. */

  private wait(ms: number): Promise<void> {
    if (this.over) return Promise.resolve();
    return new Promise((end) => this.timers.push({ left: ms, end }));
  }

  private fly(wire: Wire, ms: number, tone: Tone = 'gold'): Promise<void> {
    if (this.over || this.calm) return Promise.resolve();
    return new Promise((end) => this.lights.push({ wire, ms, tone, t: 0, end }));
  }

  private frame = (now: number): void => {
    const dt = Math.min(50, now - this.last || 16);
    this.last = now;
    for (const timer of this.timers) timer.left -= dt;
    for (const light of this.lights) light.t = Math.min(1, light.t + dt / light.ms);
    const ended = [...this.timers.filter(({ left }) => left <= 0), ...this.lights.filter(({ t }) => t === 1)];
    this.grown = Math.min(1, this.grown + dt / 1100);
    this.beat *= 0.965;
    // The waiting files close up around the middle as the list gets shorter
    if (!this.at.small) {
      this.waiting.forEach((item, i) => {
        const way = this.rowOf(i, this.waiting.length) - item.y;
        if (Math.abs(way) < 0.3) return;
        item.y += this.calm ? way : way * 0.12;
        item.el.style.top = `${item.y - 13}px`;
      });
    }
    if (this.onScreen) {
      if (!this.calm) {
        // The surface follows the pointer, so near and deep things shift against each other
        for (const k of [0, 1] as const) this.soft[k] += (this.pointer[k] - this.soft[k]) * 0.06;
        for (const { el, near } of this.bits) {
          el.style.transform = `translate3d(0,${Math.sin(now / 1900 + near * 9) * 9 * near}px,${20 + near * 50}px) rotate(${Math.sin(now / 2700 + near * 5) * 5}deg)`;
        }
      }
      this.lean(this.at.tilt - this.soft[1] * 3, this.soft[0] * 4.5);
      this.paint(now, dt);
    }
    this.timers = this.timers.filter(({ left }) => left > 0);
    this.lights = this.lights.filter(({ t }) => t < 1);
    for (const { end } of ended) end();
    this.frameId = requestAnimationFrame(this.frame);
  };
}
