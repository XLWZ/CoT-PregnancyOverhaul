import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');

function loadDeps() {
	const candidates = [
		process.env.COT_TEST_DEPS,
		path.join(ROOT, 'node_modules')
	].filter(Boolean);
	const errors = [];
	for (const dir of candidates) {
		try {
			const req = createRequire(path.join(dir, 'noop.cjs'));
			const jsdom = req('jsdom');
			const jqueryFactory = req('jquery');
			return { JSDOM: jsdom.JSDOM, jqueryFactory };
		} catch (e) {
			errors.push(dir + ': ' + e.message);
		}
	}
	throw new Error('Unable to load jsdom/jquery. Tried:\n' + errors.join('\n'));
}

const { JSDOM, jqueryFactory } = loadDeps();
const MOD_SOURCE = await readFile(path.join(ROOT, 'src', 'pregnancy-overhaul.js'), 'utf8');
const CSS_SOURCE = await readFile(path.join(ROOT, 'style', 'pregnancy-overhaul.css'), 'utf8');
const BOOT = JSON.parse(await readFile(path.join(ROOT, 'boot.json'), 'utf8'));
const PKG = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8'));

const DEFAULT_MISCITEMS = {
	'cheap condom': { price: 32, 'purchase quantity': 24, fertilityMultiplier: 0.075, breakRate: 0.04, pleasureMultiplier: 0.9 },
	'premium condom': { price: 24, 'purchase quantity': 12, fertilityMultiplier: 0.05, breakRate: 0.02, pleasureMultiplier: 0.9 },
	'spermicide condom': { price: 24, 'purchase quantity': 10, fertilityMultiplier: 0.025, breakRate: 0.02, pleasureMultiplier: 0.9 },
	'ultra thin condom': { price: 28, 'purchase quantity': 10, fertilityMultiplier: 0.05, breakRate: 0.02, pleasureMultiplier: 0.95 },
	'custom thin condom': { price: 28, 'purchase quantity': 10, fertilityMultiplier: 0.05, breakRate: 0.85, pleasureMultiplier: 0.95, name: 'Custom Thin Condom', cn_name: '自定义超薄套' },
	'custom thin': { fertilityMultiplier: 0.03, breakRate: 0.01, pleasureMultiplier: 0.98 },
	'gel shield': { fertilityMultiplier: 0.02, breakRate: 0.03, pleasureMultiplier: 0.9, spermicide: true },
	'total shield': { fertilityMultiplier: 0, breakRate: 0, pleasureMultiplier: 1 }
};

const OVULATION_DIST = [[11, 0.03], [12, 0.12], [13, 0.26], [14, 0.33], [15, 0.18], [16, 0.06], [17, 0.02]];

let failures = 0;
let checks = 0;
function assert(cond, msg) {
	checks++;
	if (cond) console.log('  ok  ' + msg);
	else { failures++; console.error('  FAIL ' + msg); }
}
function close(actual, expected, tol, msg) {
	const ok = typeof actual === 'number' && isFinite(actual) && Math.abs(actual - expected) <= tol;
	checks++;
	if (ok) console.log('  ok  ' + msg + ' (' + actual.toFixed(5) + ')');
	else { failures++; console.error('  FAIL ' + msg + ' expected ' + expected + ' ± ' + tol + ', got ' + actual); }
}
function section(name) { console.log('\n== ' + name + ' =='); }

/* ------------------------------------------------------------------ */
/* 模拟游戏世界                                                         */
/* ------------------------------------------------------------------ */

function makeEntity(name, o = {}) {
	const person = o.person || name;
	return {
		person,
		name,
		is_pc: !!o.is_pc,
		_parts: (o.parts || ['penis']).slice(),
		_age: o.age == null ? 22 : o.age,
		age: o.age == null ? 22 : o.age,
		body_parts: (o.parts || ['penis']).slice(),
		condom: o.condom,
		condom_broke: !!o.condom_broke,
		orgasms: o.orgasms,
		equals(other) {
			if (other == null) return false;
			if (typeof other === 'string') {
				if (other === 'PC') return this.person === 'PC';
				return other === this.person || other === this.name;
			}
			if (typeof other === 'object') return other.person === this.person || other.name === this.name;
			return false;
		},
		has_part(part) { return this._parts.indexOf(part) !== -1; },
		using_condom() { return this.condom || false; }
	};
}

function makeWorld(opts = {}) {
	const dom = new JSDOM(
		'<!DOCTYPE html><html><body><div id="ui-dialog"><div id="ui-dialog-body"></div></div></body></html>',
		{ runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost/' }
	);
	const window = dom.window;
	const document = window.document;
	const jQuery = jqueryFactory(window);
	window.jQuery = jQuery;
	window.$ = jQuery;

	if (opts.modI18N === true) window.modI18N = {};
	else if (opts.modI18N === 'loader') {
		window.modSC2DataManager = {
			getModLoader() {
				return {
					getModByNameOne(name) { return name === 'ModI18N' ? {} : null; },
					getModZip() { return null; }
				};
			}
		};
	} else if (opts.modI18N === 'zip') {
		window.modSC2DataManager = {
			getModLoader() {
				return {
					getModByNameOne() { return null; },
					getModZip(name) { return name === 'ModI18N' ? {} : null; }
				};
			}
		};
	}

	const V = {
		gameday: opts.gameday == null ? 100 : opts.gameday,
		hour: opts.hour == null ? 12 : opts.hour,
		optfertility: opts.optfertility == null ? 1 : opts.optfertility,
		cheatsenabled: opts.cheatsenabled !== false,
		pc: null,
		people: {},
		pccyclestart: opts.pccyclestart == null ? 1 : opts.pccyclestart,
		pcname: 'Player',
		pcage: opts.pcAge == null ? 22 : opts.pcAge
	};
	V.day = ((V.gameday - 1) % 28) + 1;
	if (opts.optpregoverhauldebug !== undefined) V.optpregoverhauldebug = opts.optpregoverhauldebug;
	if (opts.bcpillstaken) V.bcpillstaken = opts.bcpillstaken.slice();
	if (opts.lastmorningafterpill) V.lastmorningafterpill = opts.lastmorningafterpill;

	const pc = makeEntity('PC', {
		person: 'PC',
		is_pc: true,
		parts: opts.pcParts || ['vagina'],
		age: V.pcage,
		condom: opts.pcCondom,
		condom_broke: opts.pcCondomBroke,
		orgasms: opts.pcOrgasms
	});
	pc.iud = !!opts.iud;
	pc.bcimplant = opts.bcimplant;
	pc.vasectomy = !!opts.pcVasectomy;
	V.pc = pc;

	function isPCRef(ref) {
		if (ref === 'PC') return true;
		if (ref && typeof ref === 'object' && (ref.is_pc || ref.person === 'PC')) return true;
		try { return !!(V.pc && typeof V.pc.equals === 'function' && V.pc.equals(ref)); } catch (e) { return false; }
	}
	function getPersonData(ref) {
		if (isPCRef(ref)) return null;
		const name = people.get_name(ref);
		return V.people[name];
	}
	function addPerson(name, o = {}) {
		V.people[name] = {
			_parts: (o.parts || ['vagina']).slice(),
			_age: o.age,
			_archetypeAgeMean: o.archetypeAgeMean,
			_vasectomyRoll: o.vasectomyRoll,
			_onPill: !!o.onPill,
			_iud: !!o.iud,
			_vasectomy: o.vasectomy,
			_rememberedBirthControl: o.rememberedBirthControl,
			_type: o.type || 'student',
			_inclinations: (o.inclinations || []).slice(),
			cycleStart: o.cycleStart == null ? 1 : o.cycleStart,
			displayname: o.displayname || name,
			pregnant: undefined,
			lastmorningafterpill: 0,
			lastcreampietaken: undefined,
			lastcreampiegiven: undefined,
			lastcreampietakenfrom: undefined,
			lastcreampiegivento: undefined
		};
		return V.people[name];
	}
	if (opts.people) {
		for (const [name, o] of Object.entries(opts.people)) addPerson(name, o);
	}
	const npcCount = opts.npcCount || 0;
	for (let i = 0; i < npcCount; i++) {
		const name = 'NPC' + String(i).padStart(3, '0');
		if (!V.people[name]) addPerson(name, { parts: ['vagina'], age: 22 });
	}

	let randomQueue = null;
	let randomIndex = 0;
	let randomFn = null;
	let randomCalls = 0;
	function nextRandom() {
		randomCalls++;
		if (randomFn) return randomFn();
		if (randomQueue) {
			if (randomIndex < randomQueue.length) return randomQueue[randomIndex++];
			return 0.5;
		}
		return 0.5;
	}
	function setRandomSeq(seq) {
		randomQueue = (seq || []).slice();
		randomIndex = 0;
		randomFn = null;
		randomCalls = 0;
	}
	function setRandomFn(fn) {
		randomFn = fn;
		randomQueue = null;
		randomIndex = 0;
		randomCalls = 0;
	}
	nextRandom();
	randomCalls = 0;

	const State = {
		random() { return nextRandom(); },
		setVar(name, value) {
			const key = String(name).replace(/^\$/, '');
			V[key] = value;
		}
	};

	const setup = {
		kinkcontent_has(tag) {
			if (opts.kink === false) return false;
			return tag === 'pregnancy' || tag === 'breeding';
		},
		miscitems: {},
		people_db() { return V.people; },
		people: null
	};
	for (const [k, v] of Object.entries(DEFAULT_MISCITEMS)) setup.miscitems[k] = Object.assign({}, v);
	if (opts.miscitems) {
		for (const [k, v] of Object.entries(opts.miscitems)) {
			setup.miscitems[k] = Object.assign({}, setup.miscitems[k] || {}, v);
		}
	}

	const people = {
		get_name(ref) {
			if (ref == null) return null;
			if (typeof ref === 'string') return ref;
			if (typeof ref === 'number') return String(ref);
			return ref.person || ref.name || String(ref);
		},
		get_person(ref) { return getPersonData(ref); },
		get_display_name(ref) {
			const name = people.get_name(ref);
			const pd = V.people[name];
			return (pd && pd.displayname) || name;
		},
		has_part(ref, part) {
			return people.body_parts(ref).indexOf(part) !== -1;
		},
		body_parts(ref) {
			if (isPCRef(ref)) return V.pc._parts.slice();
			// 对齐原版: typeof name == "object" 时直接返回 name.body_parts
			if (ref && typeof ref === 'object' && Array.isArray(ref.body_parts)) return ref.body_parts.slice();
			const pd = getPersonData(ref);
			return pd ? (pd._parts || []).slice() : [];
		},
		get_age(ref) {
			if (isPCRef(ref)) return V.pc._age;
			// 对齐原版: typeof name == "object" && name.age 时返回 name.age
			if (ref && typeof ref === 'object' && typeof ref.age === 'number' && isFinite(ref.age)) return ref.age;
			const pd = getPersonData(ref);
			if (pd && typeof pd._age === 'number') return pd._age;
			if (pd && typeof pd._archetypeAgeMean === 'number') return pd._archetypeAgeMean;
			return 22;
		},
		get_type(ref) {
			if (isPCRef(ref)) return 'student';
			const pd = getPersonData(ref);
			return (pd && pd._type) || 'student';
		},
		has_inclination(ref, inc) {
			const pd = getPersonData(ref);
			return !!(pd && (pd._inclinations || []).indexOf(inc) !== -1);
		},
		has_any_inclination(ref, arr) {
			const pd = getPersonData(ref);
			const list = (pd && pd._inclinations) || [];
			return (arr || []).some((x) => list.indexOf(x) !== -1);
		},
		get_attitude() { return 0; },
		moods_for_pc() { return []; },
		is_bad_partner() { return false; },
		desired_relationship() { return 'friend'; }
	};
	setup.people = people;

	const calls = { initiate: 0, removes: 0, rolls: 0, daily: 0, advances: 0 };
	const P = {
		mpreg: false,
		baseDuration: 168,
		_calls: calls,
		can_get_pregnant(npc) { return people.has_part(npc, 'vagina') || this.mpreg; },
		can_get_someone_pregnant(npc) { return people.has_part(npc, 'penis'); },
		is_fertile(npc, raw = false) {
			if (setup.kinkcontent_has('pregnancy') === false) return false;
			if (this.is_pregnant(npc) && !raw) return 0;
			const age = people.get_age(npc);
			if (this.can_get_pregnant(npc)) return age < 30 ? 1 : (age < 50 ? 0.5 : 0);
			return age < 50 ? 1 : (age < 70 ? 0.8 : 0.5);
		},
		on_birth_control(npc) {
			if (isPCRef(npc)) return this.pills_missed() < 7;
			const pd = getPersonData(npc);
			return !!(pd && pd._onPill);
		},
		pills_missed() {
			if (!V.bcpillstaken || V.bcpillstaken.length === 0) return 7;
			let retval = 0;
			if (!V.bcpillstaken.includes(V.gameday - 3)) retval++;
			if (!V.bcpillstaken.includes(V.gameday - 2)) retval++;
			if (!V.bcpillstaken.includes(V.gameday - 1)) retval++;
			return retval;
		},
		remembered_birth_control(npc) {
			const pd = getPersonData(npc);
			if (pd && typeof pd._rememberedBirthControl === 'boolean') return pd._rememberedBirthControl;
			return true;
		},
		has_iud(npc) {
			if (isPCRef(npc)) return !!(V.pc.iud || this.has_implant(npc));
			const pd = getPersonData(npc);
			return !!(pd && pd._iud);
		},
		has_implant(npc) {
			if (!isPCRef(npc)) return false;
			if (!V.pc.bcimplant) return false;
			const dayssince = V.gameday - V.pc.bcimplant[0];
			return dayssince <= V.pc.bcimplant[1];
		},
		has_vasectomy(npc) {
			if (isPCRef(npc)) return !!V.pc.vasectomy;
			const pd = getPersonData(npc);
			if (pd && pd._vasectomy !== undefined) return !!pd._vasectomy;
			const age = people.get_age(npc);
			let retval;
			if (age < 20) retval = 0.005;
			else if (age < 25) retval = 0.01;
			else if (age < 30) retval = 0.1;
			else if (age < 35) retval = 0.2;
			else if (age < 40) retval = 0.3;
			else retval = 0.15;
			const roll = (pd && typeof pd._vasectomyRoll === 'number') ? pd._vasectomyRoll : 1;
			return roll < retval;
		},
		cycle_start(npc) {
			if (isPCRef(npc) && V.pccyclestart) return V.pccyclestart;
			const pd = getPersonData(npc);
			if (pd && pd.cycleStart) return pd.cycleStart;
			return 1;
		},
		override_cycle_start(npc, startday) {
			if (isPCRef(npc)) V.pccyclestart = startday;
			else {
				const pd = getPersonData(npc);
				if (pd) pd.cycleStart = startday;
			}
		},
		reset_cycle(npc) { return this.override_cycle_start(npc, V.day); },
		cycle_day(npc, day = V.gameday, cyclestartday = null) {
			const start = cyclestartday || this.cycle_start(npc);
			return ((((day - start) % 28) + 28) % 28) + 1;
		},
		is_pregnant(npc) {
			if (!setup.kinkcontent_has('pregnancy')) return false;
			if (isPCRef(npc)) return !!V.pc.pregnant;
			const pd = getPersonData(npc);
			return !!(pd && pd.pregnant);
		},
		get_pregnancy_info(npc) {
			if (isPCRef(npc)) return V.pc.pregnant;
			const pd = getPersonData(npc);
			return pd && pd.pregnant;
		},
		days_pregnant(npc) {
			const info = this.get_pregnancy_info(npc);
			return info && typeof info.days === 'number' ? info.days : 0;
		},
		trimester(npc) {
			const info = this.get_pregnancy_info(npc);
			return info ? info.trimester : 0;
		},
		duration() { return 168; },
		initiate_pregnancy(donor, receiver) {
			calls.initiate++;
			const donorName = isPCRef(donor) ? 'PC' : people.get_name(donor);
			const preg = {
				donor: donorName,
				start: V.gameday,
				progress: 0,
				days: 0,
				trimester: 1,
				known: false,
				knownbydonor: false,
				due: false,
				wanted: false
			};
			if (isPCRef(receiver)) V.pc.pregnant = preg;
			else {
				const pd = getPersonData(receiver);
				if (pd) pd.pregnant = preg;
			}
			return preg;
		},
		remove_pregnancy(npc) {
			calls.removes++;
			if (isPCRef(npc)) delete V.pc.pregnant;
			else {
				const pd = getPersonData(npc);
				if (pd) delete pd.pregnant;
			}
			this.reset_cycle(npc);
		},
		remove_pregnancy_if_birthed(npc) {
			if (!this.is_pregnant(npc)) return;
			if (this.get_pregnancy_info(npc).born) this.remove_pregnancy(npc);
		},
		advance_day(npc) {
			const preg = this.get_pregnancy_info(npc);
			if (!preg) return;
			preg.days++;
			preg.progress += 1 / this.duration();
			if (preg.progress >= 0.667) preg.trimester = 3;
			else if (preg.progress >= 0.333) preg.trimester = 2;
			if (preg.progress >= 1) { preg.progress = 1; preg.due = true; }
			calls.advances++;
		},
		daily_tick() {
			calls.daily++;
			if (opts.noopDailyTick) return;
			if (!setup.kinkcontent_has('pregnancy')) return;
			if (this.is_pregnant('PC')) {
				this.remove_pregnancy_if_birthed('PC');
				if (this.is_pregnant('PC')) this.advance_day('PC');
			}
			for (const npc of Object.keys(V.people)) {
				if (this.is_pregnant(npc)) {
					this.remove_pregnancy_if_birthed(npc);
					if (this.is_pregnant(npc)) this.advance_day(npc);
				}
			}
		},
		take_morning_after_pill(npc) {
			if (isPCRef(npc)) V.lastmorningafterpill = V.gameday;
			else {
				const pd = getPersonData(npc);
				if (pd) pd.lastmorningafterpill = V.gameday;
			}
			if (this.is_pregnant(npc) && this.days_pregnant(npc) < 3) this.remove_pregnancy(npc);
		},
		last_morning_after_pill(npc) {
			if (isPCRef(npc)) return V.lastmorningafterpill || 0;
			const pd = getPersonData(npc);
			return (pd && pd.lastmorningafterpill) || 0;
		},
		register_creampie_given(npc, givento) {
			if (isPCRef(npc)) V.lastcreampiegiven = V.gameday;
			else {
				const pd = getPersonData(npc);
				if (pd) pd.lastcreampiegiven = V.gameday;
			}
			if (givento) {
				const target = isPCRef(givento) ? V : getPersonData(givento);
				if (target) target.lastcreampietakenfrom = target.lastcreampietakenfrom || {};
			}
		},
		register_creampie_taken(npc, takenfrom) {
			if (isPCRef(npc)) V.lastcreampietaken = V.gameday;
			else {
				const pd = getPersonData(npc);
				if (pd) pd.lastcreampietaken = V.gameday;
			}
			if (takenfrom) {
				const target = isPCRef(takenfrom) ? V : getPersonData(takenfrom);
				if (target) target.lastcreampiegivento = target.lastcreampiegivento || {};
			}
		},
		wants_pregnancy() { return false; },
		wants_condom() { return false; },
		wants_risky_load() { return false; },
		carries_condom() { return false; },
		fertility_today(npc, day = V.gameday, raw = false) {
			if (V.optfertility == undefined) V.optfertility = 1;
			if (!this.is_fertile(npc, raw)) return 0;
			if (this.can_get_pregnant(npc)) {
				if (this.has_iud(npc) && !raw) return 0;
				const cycleday = this.cycle_day(npc, day);
				let odds;
				if (cycleday <= 7) return 0;
				else if (cycleday <= 9) odds = 0.05;
				else if (cycleday <= 10) odds = 0.1;
				else if (cycleday <= 11) odds = 0.15;
				else if (cycleday <= 12) odds = 0.2;
				else if (cycleday <= 13) odds = 0.3;
				else if (cycleday <= 14) odds = 0.25;
				else if (cycleday <= 15) odds = 0.05;
				else odds = 0.002;
				if (raw) return odds;
				odds *= V.optfertility * this.is_fertile(npc);
				if (this.on_birth_control(npc)) {
					if (isPCRef(npc)) {
						const missed = this.pills_missed();
						if (missed === 0) odds *= 0.02;
						else if (missed === 1) odds *= 0.4;
					} else {
						odds *= this.remembered_birth_control(npc) ? 0.02 : 0.4;
					}
				}
				return odds;
			} else if (this.has_vasectomy(npc)) {
				return 0;
			} else {
				return this.is_fertile(npc);
			}
		},
		will_become_pregnant(donor, receiver) {
			const donorF = this.fertility_today(donor);
			const receiverF = this.fertility_today(receiver);
			if (!donorF || !receiverF) return;
			let dF = donorF;
			const uses = donor && typeof donor.using_condom === 'function' && donor.using_condom();
			if (uses && !donor.condom_broke) {
				const ci = setup.miscitems[donor.condom];
				if (ci && typeof ci.fertilityMultiplier === 'number') dF *= ci.fertilityMultiplier;
			}
			return State.random() < dF && State.random() < receiverF;
		},
		inseminated(donor, receiver) {
			calls.rolls++;
			if (this.will_become_pregnant(donor, receiver)) this.initiate_pregnancy(donor, receiver);
		},
		simulate_npc_sex(npc1, npc2) {
			let donor, receiver;
			if (this.can_get_pregnant(npc1) && !this.can_get_pregnant(npc2)) { donor = npc2; receiver = npc1; }
			else if (this.can_get_pregnant(npc2) && !this.can_get_pregnant(npc1)) { donor = npc1; receiver = npc2; }
			else if (this.mpreg && people.has_part(npc1, 'penis') && this.can_get_pregnant(npc2)) { donor = npc1; receiver = npc2; }
			else return;
			if (!this.is_fertile(donor) || !this.is_fertile(receiver)) return;
			const trying = this.wants_pregnancy(donor, receiver) && this.wants_pregnancy(receiver, donor);
			if (!trying) {
				const condomchance = (this.carries_condom(donor) || this.carries_condom(receiver)) ? 0.95 : 0.8;
				const condom = State.random() < condomchance;
				if (condom && State.random() > 0.02) return;
				else if (!condom && State.random() > 0.2) return;
			}
			this.register_creampie_given(donor, receiver);
			this.register_creampie_taken(receiver, donor);
			const donorF = this.fertility_today(donor);
			const receiverF = this.fertility_today(receiver);
			if (State.random() < donorF && State.random() < receiverF) this.initiate_pregnancy(donor, receiver);
		}
	};
	if (typeof opts.setupPregnancy === 'function') opts.setupPregnancy(P, setup, V, State);
	setup.Pregnancy = P;

	const sandbox = {
		window, document, jQuery, $: jQuery,
		setup, State, V,
		console: opts.quiet ? { log() {}, warn() {}, error() {} } : console,
		setTimeout: window.setTimeout.bind(window),
		clearTimeout: window.clearTimeout.bind(window),
		MutationObserver: window.MutationObserver,
		Date, Math, JSON, Object, Array, String, Number, Boolean, Error, RegExp,
		isFinite, isNaN, parseInt, parseFloat, Infinity, NaN, undefined
	};
	sandbox.globalThis = sandbox;
	vm.createContext(sandbox);

	const source = opts.modSource !== undefined ? opts.modSource : MOD_SOURCE;
	if (source) vm.runInContext(source, sandbox, { filename: 'pregnancy-overhaul.js' });

	const api = window.CoTPregnancyOverhaul;

	function updateDay() {
		V.day = ((V.gameday - 1) % 28) + 1;
	}
	function advanceDays(n = 1) {
		for (let i = 0; i < n; i++) {
			V.gameday += 1;
			V.hour = 12;
			updateDay();
			P.daily_tick();
		}
	}
	function tickOnce(seq) {
		if (seq !== undefined) setRandomSeq(seq);
		advanceDays(1);
	}
	function setPlanned(name, cycleDay) {
		if (!api) throw new Error('API missing');
		const st = api.prepareCycle(name, V.gameday);
		if (!st) throw new Error('No state for ' + name);
		st.plannedOvulationDay = cycleDay;
		return st;
	}
	function makeDonor(name, o = {}) {
		if (!V.people[name]) addPerson(name, { parts: o.parts || ['penis'], age: o.age == null ? 22 : o.age, vasectomy: o.vasectomy });
		return makeEntity(name, Object.assign({ person: name, parts: o.parts || ['penis'], age: o.age == null ? 22 : o.age }, o));
	}

	return {
		window, document, jQuery, setup, State, V, P, pc, calls, sandbox, api,
		addPerson, makeDonor, makeEntity,
		setRandomSeq, setRandomFn, randomCalls: () => randomCalls,
		advanceDays, tickOnce, setPlanned, updateDay
	};
}

/* ------------------------------------------------------------------ */
/* 工具                                                                 */
/* ------------------------------------------------------------------ */

function mulberry32(seed) {
	let a = seed >>> 0;
	return function () {
		a |= 0; a = (a + 0x6D2B79F5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

function poolTotal(world, name) {
	const api = world.api || world.window.CoTPregnancyOverhaul;
	if (!api) return 0;
	const st = api.getState(name);
	return st ? api.totalSperm(st.spermPool) : 0;
}

function freshInsem(opts, donorOpts, receiverName = 'PC') {
	const world = makeWorld(opts);
	const receiver = receiverName === 'PC' ? world.pc : receiverName;
	if (receiverName !== 'PC' && !world.V.people[receiverName]) {
		world.addPerson(receiverName, { parts: ['vagina'] });
	}
	const donor = world.makeDonor('Donor', donorOpts || { parts: ['penis'] });
	const before = world.P.is_pregnant(receiver);
	const res = world.P.inseminated(donor, receiver);
	const after = world.P.is_pregnant(receiver);
	const st = world.api.getState(receiverName);
	return {
		world, donor, res, before, after, st,
		amount: poolTotal(world, receiverName),
		pool: st ? st.spermPool : [],
		initiate: world.calls.initiate
	};
}

const SEED_LIST = [];

async function main() {
	/* -------------------------------------------------------------- */
	section('1. 注入不即时怀孕 + 原版判定返回 false');
	{
		const w = makeWorld({ gameday: 94 });
		const donor = w.makeDonor('Donor', { parts: ['penis'] });
		w.setRandomFn(() => 0); // 旧逻辑下必中
		w.P.inseminated(donor, w.pc);
		assert(w.P.is_pregnant(w.pc) === false, 'injection does not immediately set pregnancy');
		assert(w.calls.initiate === 0, 'initiate_pregnancy not called during insemination');
		assert(w.P.will_become_pregnant(donor, w.pc) === false, 'will_become_pregnant returns false');
		const st = w.api.getState('PC');
		assert(!!st && st.spermPool.length === 1, 'PC state created with one sperm batch');
		close(w.api.totalSperm(st.spermPool), 100, 1e-9, 'unprotected first ejaculation injects 100 (million)');
		assert(st.spermPool[0].donor === 'Donor' && st.spermPool[0].ageDays === 0, 'sperm entry stores donor and age 0');

		// 模拟 NPC 性行为：不即时怀孕，仅注入
		const w2 = makeWorld({ gameday: 94, people: { Alice: { parts: ['vagina'] }, Bob: { parts: ['penis'] } } });
		w2.setRandomSeq([0.9, 0.1]); // 无套 + 拔出失败
		w2.P.simulate_npc_sex('Alice', 'Bob');
		assert(w2.P.is_pregnant('Alice') === false && w2.calls.initiate === 0, 'simulate_npc_sex injects without immediate pregnancy');
		close(poolTotal(w2, 'Alice'), 100, 1e-9, 'simulate_npc_sex injects full sperm amount');
		assert(w2.V.people.Alice.lastcreampietaken === 94, 'simulate_npc_sex still registers creampie');

		// 模拟 NPC 性行为：戴套未破则无注入
		const w3 = makeWorld({ gameday: 94, people: { Alice: { parts: ['vagina'] }, Bob: { parts: ['penis'] } } });
		w3.setRandomSeq([0.5, 0.9]); // 选套 + 未破
		w3.P.simulate_npc_sex('Alice', 'Bob');
		assert(!w3.api.getState('Alice'), 'intact simulated condom creates no sperm pool entry');
	}

	/* -------------------------------------------------------------- */
	section('2. 睡眠换日：排卵、受精与 5 天衰亡');
	{
		const w = makeWorld({ gameday: 94 }); // cycle day 10, anchor day 85
		const donor = w.makeDonor('Donor', { parts: ['penis'] });
		w.P.inseminated(donor, w.pc);
		const st = w.setPlanned('PC', 14); // 让第 14 天排卵
		assert(st.lastSettledDay === 93, 'state records last settled day before current open day');
		close(poolTotal(w, 'PC'), 100, 1e-9, 'day 94 pool = 100 before sleep');

		w.tickOnce([0.999]);
		assert(w.V.gameday === 95 && w.P.is_pregnant('PC') === false, 'day 94 settle: no ovulation yet');
		close(poolTotal(w, 'PC'), 55, 1e-6, 'day 94 settle decays sperm x0.55');
		assert(st.spermPool[0].ageDays === 1, 'day 94 settle increments age to 1');

		w.tickOnce([0.999]);
		w.tickOnce([0.999]);
		w.tickOnce([0.999]);
		assert(w.V.gameday === 98 && w.P.is_pregnant('PC') === false, 'no conception before ovulation day');
		// gameday 99 => settle day 98 (cycle day 14)
		const beforeOv = poolTotal(w, 'PC');
		close(beforeOv, 100 * Math.pow(0.55, 4), 1e-6, 'pool before ovulation = 100 * 0.55^4');
		w.tickOnce([0.0, 0.5]); // 受孕掷点成功 + 生父选择
		assert(w.V.gameday === 99, 'settled ovulation day 98 at new day 99');
		assert(w.P.is_pregnant('PC') === true, 'conception occurs on planned ovulation day roll');
		assert(w.calls.initiate === 1, 'initiate_pregnancy called once');
		const preg = w.P.get_pregnancy_info('PC');
		assert(preg && preg.donor === 'Donor', 'pregnancy records winning donor');
		assert(st.spermPool.length === 0, 'sperm pool cleared after conception');
		assert(st.lastSettle.conceived === true && st.lastSettle.ovulation === true, 'lastSettle records ovulation + conception');
		const expectedProb = 1 - Math.exp(-w.api.constants.K_BASE * beforeOv);
		close(st.lastSettle.probability, expectedProb, 1e-9, 'conception probability matches exponential saturation');

		// 不中奖时精子按天衰亡，6 次结算后清除
		const w2 = makeWorld({ gameday: 94 });
		const donor2 = w2.makeDonor('Donor', { parts: ['penis'] });
		w2.P.inseminated(donor2, w2.pc);
		const st2 = w2.setPlanned('PC', 20); // 排卵远在精子死亡之后
		for (let i = 0; i < 5; i++) w2.tickOnce([0.999]);
		assert(w2.V.gameday === 99, 'advanced 5 days');
		close(poolTotal(w2, 'PC'), 100 * Math.pow(0.55, 5), 1e-6, 'age-5 sperm still present after 5 settles');
		assert(st2.spermPool.length === 1 && st2.spermPool[0].ageDays === 5, 'age 5 entry exists');
		w2.tickOnce([0.999]);
		assert(st2.spermPool.length === 0, 'sperm removed after exceeding 5-day survival');
		assert(st2.lastSettle.note === 'sperm-expired', 'lastSettle notes sperm expiration');
		assert(w2.P.is_pregnant('PC') === false, 'no pregnancy after sperm expiry');
	}

	/* -------------------------------------------------------------- */
	section('3. 多供体精子竞争与加权生父选择');
	{
		const w = makeWorld({ gameday: 94 });
		const donorA = w.makeDonor('DonorA', { parts: ['penis'], condom: 'cheap condom' }); // 7.5
		const donorB = w.makeDonor('DonorB', { parts: ['penis'] }); // 100
		w.P.inseminated(donorA, w.pc);
		w.P.inseminated(donorB, w.pc);
		const st = w.setPlanned('PC', 10); // 当天排卵
		close(w.api.totalSperm(st.spermPool), 107.5, 1e-9, 'two donors coexist in pool (7.5 + 100)');
		w.tickOnce([0.0, 0.9]); // 受孕成功，随机数 0.9 落在 B
		assert(w.P.is_pregnant('PC') === true, 'multi-donor conception succeeds on combined total sperm');
		assert(w.P.get_pregnancy_info('PC').donor === 'DonorB', 'higher-weight donor B wins with roll 0.9');
		assert(st.spermPool.length === 0, 'pool cleared after multi-donor conception');

		const w2 = makeWorld({ gameday: 94 });
		const a2 = w2.makeDonor('DonorA', { parts: ['penis'], condom: 'cheap condom' });
		const b2 = w2.makeDonor('DonorB', { parts: ['penis'] });
		w2.P.inseminated(a2, w2.pc);
		w2.P.inseminated(b2, w2.pc);
		w2.setPlanned('PC', 10);
		w2.tickOnce([0.0, 0.01]);
		assert(w2.P.get_pregnancy_info('PC').donor === 'DonorA', 'low-weight donor A wins with roll 0.01');

		// 统计加权
		const w3 = makeWorld({ gameday: 94 });
		w3.setRandomFn(mulberry32(424242));
		const pool = [{ donor: 'A', count: 20, ageDays: 0 }, { donor: 'B', count: 80, ageDays: 0 }];
		let countA = 0;
		const trials = 4000;
		for (let i = 0; i < trials; i++) if (w3.api.pickWeightedDonor(pool) === 'A') countA++;
		const fracA = countA / trials;
		close(fracA, 0.2, 0.03, 'weighted donor selection is ~20% for 20 vs 80 sperm');
	}

	/* -------------------------------------------------------------- */
	section('4. 避孕套 / 结扎 / 多次射精');
	{
		const cases = [
			{ name: 'cheap condom intact', donorOpts: { condom: 'cheap condom' }, expected: 100 * 0.075, spermicide: false },
			{ name: 'premium condom intact', donorOpts: { condom: 'premium condom' }, expected: 5, spermicide: false },
			{ name: 'ultra thin condom intact', donorOpts: { condom: 'ultra thin condom' }, expected: 5, spermicide: false },
			{ name: 'custom third-party condom', donorOpts: { condom: 'custom thin condom' }, expected: 5, spermicide: false },
			{ name: 'custom thin condom', donorOpts: { condom: 'custom thin' }, expected: 3, spermicide: false },
			{ name: 'unknown condom default multiplier', donorOpts: { condom: 'mystery condom' }, expected: 5, spermicide: false },
			{ name: 'broken cheap condom full load', donorOpts: { condom: 'cheap condom', condom_broke: true }, expected: 100, spermicide: false },
			{ name: 'spermicide condom intact', donorOpts: { condom: 'spermicide condom' }, expected: 100 * 0.025 * 0.5, spermicide: true },
			{ name: 'spermicide condom broken still kills 50%', donorOpts: { condom: 'spermicide condom', condom_broke: true }, expected: 50, spermicide: true },
			{ name: 'custom spermicide flag condom broken', donorOpts: { condom: 'gel shield', condom_broke: true }, expected: 50, spermicide: true }
		];
		for (const c of cases) {
			const r = freshInsem({ gameday: 94 }, Object.assign({ parts: ['penis'] }, c.donorOpts));
			close(r.amount, c.expected, 1e-9, c.name + ' -> effective sperm');
			if (r.pool.length) {
				assert(!!r.pool[0].spermicide === c.spermicide, c.name + ': spermicide flag=' + c.spermicide);
			}
			assert(r.initiate === 0, c.name + ': no immediate pregnancy');
		}

		// 杀精批次加速衰减
		const w = makeWorld({ gameday: 94 });
		const donor = w.makeDonor('Donor', { parts: ['penis'], condom: 'spermicide condom', condom_broke: true });
		w.P.inseminated(donor, w.pc);
		w.setPlanned('PC', 20);
		w.tickOnce([0.999]);
		close(poolTotal(w, 'PC'), 50 * 0.55 * 0.5, 1e-6, 'spermicide batch decays x0.55x0.5 on first settle');
		assert(w.api.getState('PC').spermPool[0].spermicide === true, 'spermicide batch keeps flag after settle');

		// 结扎
		const v1 = freshInsem({ gameday: 94 }, { parts: ['penis'], vasectomy: true });
		assert(v1.amount === 0 && v1.pool.length === 0 && v1.initiate === 0, 'vasectomy donor injects zero sperm');
		const wv = makeWorld({ gameday: 94, pcVasectomy: true, pcParts: ['penis'] });
		wv.addPerson('Alice', { parts: ['vagina'] });
		const pcDonor = wv.pc;
		const resPC = wv.P.inseminated(pcDonor, 'Alice');
		assert(poolTotal(wv, 'Alice') === 0, 'PC vasectomy donor injects zero sperm');
		assert(wv.P.fertility_today(pcDonor) === 0, 'PC vasectomy fertility_today is 0');

		// 多次射精衰减
		for (const [org, expected] of [[1, 100], [2, 75], [3, 55], [5, 55]]) {
			const r = freshInsem({ gameday: 94 }, { parts: ['penis'], orgasms: org });
			close(r.amount, expected, 1e-9, 'ejaculation #' + org + ' -> ' + expected + '% sperm');
		}
		const rCombo = freshInsem({ gameday: 94 }, { parts: ['penis'], orgasms: 2, condom: 'cheap condom' });
		close(rCombo.amount, 100 * 0.075 * 0.75, 1e-9, 'second ejaculation + cheap condom combines multipliers');

		// 合并同一供体同日同属性批次
		const wm = makeWorld({ gameday: 94 });
		const dm = wm.makeDonor('Donor', { parts: ['penis'], orgasms: 1 });
		wm.P.inseminated(dm, wm.pc);
		dm.orgasms = 2;
		wm.P.inseminated(dm, wm.pc);
		const stm = wm.api.getState('PC');
		assert(stm.spermPool.length === 1, 'same-day same-donor batches merge into one entry');
		close(wm.api.totalSperm(stm.spermPool), 175, 1e-9, 'merged same-day donor total = 100 + 75');
	}

	/* -------------------------------------------------------------- */
	section('5. 口服避孕药（0 / 1 / 2+ 漏服）');
	{
		// 0 漏服
		const w0 = makeWorld({ gameday: 94, bcpillstaken: [91, 92, 93] });
		const c0 = w0.api.getContraception('PC');
		assert(c0.methods.length === 1 && c0.methods[0].type === 'pill' && c0.methods[0].missed === 0, 'compliant pill: missed 0');
		close(c0.pSuppress, 0.95, 1e-12, 'compliant pill: 95% ovulation suppression');
		close(c0.factor, 0.40, 1e-12, 'compliant pill: mucus factor 0.40');
		close(c0.residual, 0.02, 1e-12, 'compliant pill: combined residual x0.02');
		const raw0 = w0.P.fertility_today('PC', 94, true);
		const f0 = w0.P.fertility_today('PC', 94, false);
		const manual0 = w0.api.expectedCycleProbability(10, 0.55, 0.40) * 0.05;
		close(f0, manual0, 1e-12, 'compliant pill: fertility_today uses exact expected model');
		assert(f0 < raw0 * 0.03 && f0 > raw0 * 0.015, 'compliant pill: net protection ~98%');
		assert(w0.P.fertility_today('PC', 94, true) === raw0, 'raw fertility ignores contraception');

		// 1 漏服
		const w1 = makeWorld({ gameday: 94, bcpillstaken: [91, 92] });
		const c1 = w1.api.getContraception('PC');
		assert(c1.methods[0].missed === 1, 'one missed pill detected');
		close(c1.pSuppress, 0.40, 1e-12, 'one missed pill: 40% ovulation suppression');
		close(c1.factor, 0.667, 1e-12, 'one missed pill: mucus factor 0.667');
		close(c1.residual, 0.6 * 0.667, 1e-12, 'one missed pill: combined residual ~0.40');
		const manual1 = w1.api.expectedCycleProbability(10, 0.55, 0.667) * 0.6;
		close(w1.P.fertility_today('PC', 94, false), manual1, 1e-12, 'one missed pill: fertility_today exact');

		// 2 漏服
		const w2 = makeWorld({ gameday: 94, bcpillstaken: [91] });
		const c2 = w2.api.getContraception('PC');
		assert(c2.methods[0].missed === 2, 'two missed pills detected');
		close(c2.pSuppress, 0, 1e-12, 'two missed pills: no ovulation suppression');
		close(c2.factor, 1, 1e-12, 'two missed pills: factor 1.0');
		const raw2 = w2.P.fertility_today('PC', 94, true);
		close(w2.P.fertility_today('PC', 94, false), raw2, 1e-12, 'two missed pills: fertility back to raw');

		// 从未服药 / 超过 7 天
		const w3 = makeWorld({ gameday: 94 });
		const c3 = w3.api.getContraception('PC');
		assert(c3.methods.length === 0, 'no pill history -> no pill method');

		// 实际排卵抑制分支：0.01 < 0.95 抑制；0.99 > 0.95 不抑制
		const ws = makeWorld({ gameday: 94, bcpillstaken: [91, 92, 93] });
		ws.setPlanned('PC', 10);
		ws.tickOnce([0.01]);
		const sts = ws.api.getState('PC');
		assert(sts.lastSettle.suppressed === true && sts.lastSettle.suppressedReason === 'contraception', 'compliant pill suppresses ovulation on low roll');
		assert(sts.ovulatedCycleKey === null, 'suppressed cycle has no ovulation');

		const wn = makeWorld({ gameday: 94, bcpillstaken: [91, 92, 93] });
		wn.setPlanned('PC', 10);
		wn.tickOnce([0.99]);
		const stn = wn.api.getState('PC');
		assert(stn.lastSettle.ovulation === true && stn.lastSettle.suppressed === false, 'compliant pill allows ovulation on high roll (5%)');

		// NPC 依从 / 不依从
		const wnpc = makeWorld({ gameday: 94, people: { Alice: { parts: ['vagina'], onPill: true, rememberedBirthControl: true }, Bea: { parts: ['vagina'], onPill: true, rememberedBirthControl: false } } });
		const cA = wnpc.api.getContraception('Alice');
		const cB = wnpc.api.getContraception('Bea');
		assert(cA.methods[0].missed === 0 && cB.methods[0].missed === 1, 'NPC pill compliance maps to 0 / 1 missed');
		close(cA.residual, 0.02, 1e-12, 'NPC compliant residual 0.02');
		close(cB.residual, 0.4002, 1e-12, 'NPC non-compliant residual 0.4002');
	}

	/* -------------------------------------------------------------- */
	section('6. 皮下埋植（有效 / 过期）与 IUD（PC / NPC）');
	{
		const w = makeWorld({ gameday: 94, bcimplant: [84, 90], iud: true });
		assert(w.P.has_implant('PC') === true, 'active implant detected');
		const c = w.api.getContraception('PC');
		assert(c.methods.some((m) => m.type === 'implant') && !c.methods.some((m) => m.type === 'iud'), 'PC implant takes precedence over IUD flag');
		close(c.pSuppress, 0.995, 1e-12, 'implant suppresses ovulation 99.5%');
		close(c.factor, 0.10, 1e-12, 'implant mucus factor 0.10');
		close(c.residual, 0.0005, 1e-12, 'implant combined residual 0.0005 (>=99.9% protection)');
		const raww = w.P.fertility_today('PC', 94, true);
		const fw = w.P.fertility_today('PC', 94, false);
		assert(fw < raww * 0.002, 'active implant fertility_today tiny');

		const wx = makeWorld({ gameday: 94, bcimplant: [0, 90] });
		assert(wx.P.has_implant('PC') === false, 'expired implant detected as inactive');
		const cx = wx.api.getContraception('PC');
		assert(cx.methods.length === 0, 'expired implant no longer contributes contraception');
		close(wx.P.fertility_today('PC', 94, false), wx.P.fertility_today('PC', 94, true), 1e-12, 'expired implant restores baseline fertility');

		// PC IUD：不抑制排卵 + 强受精抑制 + 精子加速失活
		const wi = makeWorld({ gameday: 94, iud: true });
		const ci = wi.api.getContraception('PC');
		assert(ci.methods.length === 1 && ci.methods[0].type === 'iud', 'PC IUD reported as iud');
		close(ci.pSuppress, 0, 1e-12, 'PC IUD does not suppress ovulation');
		close(ci.factor, 0.002, 1e-12, 'PC IUD fertilization factor 0.002');
		assert(ci.iudDecay === true, 'PC IUD accelerates sperm decay');
		const manualIud = wi.api.expectedCycleProbability(10, 0.25, 0.002);
		close(wi.P.fertility_today('PC', 94, false), manualIud, 1e-12, 'PC IUD fertility_today uses x0.25 survival and x0.002 factor');

		const wiTick = makeWorld({ gameday: 94, iud: true });
		const d = wiTick.makeDonor('Donor', { parts: ['penis'] });
		wiTick.P.inseminated(d, wiTick.pc);
		const sti = wiTick.setPlanned('PC', 10);
		wiTick.tickOnce([0.999]);
		assert(sti.lastSettle.ovulation === true, 'PC IUD still ovulates on schedule');
		close(poolTotal(wiTick, 'PC'), 25, 1e-9, 'PC IUD sperm decays x0.25 on first settle');
		const expectedIudProb = 1 - Math.exp(-w.api.constants.K_BASE * 100 * 0.002);
		close(sti.lastSettle.probability, expectedIudProb, 1e-12, 'PC IUD conception probability tiny on ovulation day');

		// NPC has_iud（合并 IUD / 埋植）
		const wn = makeWorld({ gameday: 94, people: { Alice: { parts: ['vagina'], iud: true } } });
		const cn = wn.api.getContraception('Alice');
		assert(cn.methods.some((m) => m.type === 'larc'), 'NPC IUD uses combined LARC protection');
		close(cn.pSuppress, 0.995, 1e-12, 'NPC LARC ovulation suppression 99.5%');
		close(cn.factor, 0.10, 1e-12, 'NPC LARC factor 0.10');
		close(cn.residual, 0.0005, 1e-12, 'NPC LARC net residual 0.0005 (>=99.5% protection)');
		assert(cn.iudDecay === false, 'NPC LARC uses combined high-efficacy model');
	}

	/* -------------------------------------------------------------- */
	section('7. 紧急避孕药：推迟排卵 + 3 天不利环境 + 着床前阻断');
	{
		const w = makeWorld({ gameday: 93 });
		const donor = w.makeDonor('Donor', { parts: ['penis'] });
		w.P.inseminated(donor, w.pc);
		const st = w.setPlanned('PC', 14);
		w.setRandomSeq([0.2]); // delay 4
		w.P.take_morning_after_pill(w.pc);
		assert(w.V.lastmorningafterpill === 93, 'lastmorningafterpill record kept as gameday');
		assert(st.plannedOvulationDay === 18, 'emergency pill delays planned ovulation by 4 days (roll 0.2)');
		assert(st.suppressUntil === 96, 'ovulation suppression window covers openDay..openDay+3 (4 days inclusive)');
		assert(st.hostileUntil === 95, 'hostile window covers 3 days (gameday..gameday+2)');
		assert(st.lastEcDay === 93, 'same-day EC marker recorded');

		w.setRandomFn(() => 0.999);
		w.advanceDays(10); // 93 -> 103, settles through day 102 (planned cycle day 18)
		assert(w.P.is_pregnant('PC') === false, 'sperm dies before delayed ovulation; no pregnancy');
		assert(poolTotal(w, 'PC') === 0, 'sperm pool empty after hostile accelerated decay');
		assert(st.ovulationDay === 102, 'delayed ovulation eventually occurs on day 18 (day 102)');
		assert(st.lastSettle.day === 102 && st.lastSettle.ovulation === true, 'settlement reached delayed ovulation day');

		// delay 5 with roll 0.9
		const w5 = makeWorld({ gameday: 93 });
		const st5 = w5.setPlanned('PC', 14);
		w5.setRandomSeq([0.9]);
		w5.P.take_morning_after_pill('PC');
		assert(st5.plannedOvulationDay === 19, 'emergency pill delays planned ovulation by 5 days (roll 0.9)');

		// 抑制窗口覆盖计划排卵日：不排卵
		const ws = makeWorld({ gameday: 94 });
		const sts = ws.setPlanned('PC', 14);
		sts.suppressUntil = 98; // day 98 is cycle day 14
		for (let i = 0; i < 4; i++) ws.tickOnce([0.999]);
		assert(ws.V.gameday === 98, 'advanced to day before new cycle-day-14 settle');
		ws.tickOnce([0.999]); // settle day 98
		assert(sts.lastSettle.day === 98, 'settled day 98');
		assert(sts.lastSettle.suppressed === true && sts.lastSettle.suppressedReason === 'ec', 'ovulation suppressed by EC window');
		assert(sts.ovulatedCycleKey === null, 'no ovulation under EC window');
		assert(sts.lastSettle.note === 'suppressed-ec', 'lastSettle reason suppressed-ec');

		// 已排卵后服紧急避孕药：不推迟计划排卵日
		const wa = makeWorld({ gameday: 94 });
		const sta = wa.setPlanned('PC', 10);
		wa.tickOnce([0.999]); // settle day 94, ovulation day 10
		assert(sta.ovulatedCycleKey !== null, 'ovulated on day 94');
		wa.setRandomSeq([0.2]);
		wa.P.take_morning_after_pill('PC');
		assert(sta.plannedOvulationDay === 10, 'EC after ovulation does not delay planned day');
		assert(sta.suppressUntil === 0, 'EC after ovulation sets no ovulation suppression window');
		assert(sta.hostileUntil === 97, 'EC after ovulation still sets hostile 3-day window (gameday 95 + 2)');

		// 3 天内着床前阻断
		const wp = makeWorld({ gameday: 100 });
		wp.V.pc.pregnant = { donor: 'Donor', start: 98, days: 2, progress: 0.01, trimester: 1, known: false, due: false };
		wp.setRandomFn(() => 0.2);
		wp.P.take_morning_after_pill('PC');
		assert(wp.P.is_pregnant('PC') === false, 'EC within 3 days removes pregnancy (pre-implantation block)');
		assert(wp.calls.removes === 1, 'remove_pregnancy called for <3 days pregnancy');
		assert(wp.V.lastmorningafterpill === 100, 'lastmorningafterpill updated');

		const wp3 = makeWorld({ gameday: 100 });
		wp3.V.pc.pregnant = { donor: 'Donor', start: 97, days: 3, progress: 0.02, trimester: 1, known: false, due: false };
		wp3.P.take_morning_after_pill('PC');
		assert(wp3.P.is_pregnant('PC') === true, 'EC at day 3 does not remove established pregnancy');
		assert(wp3.calls.removes === 0, 'remove_pregnancy not called at day 3');

		// NPC 紧急避孕
		const wn = makeWorld({ gameday: 94, people: { Alice: { parts: ['vagina'] } } });
		const stn = wn.setPlanned('Alice', 14);
		wn.setRandomSeq([0.2]);
		wn.P.take_morning_after_pill('Alice');
		assert(wn.V.people.Alice.lastmorningafterpill === 94, 'NPC lastmorningafterpill recorded');
		assert(stn.plannedOvulationDay === 18 && stn.hostileUntil === 96, 'NPC EC delays ovulation and sets hostile window');
	}

	/* -------------------------------------------------------------- */
	section('8. 数学期望校准与蒙特卡洛对比');
	{
		const w = makeWorld({ gameday: 100 });
		const model = w.api.modelAnalysis();
		close(model.randomDay, 0.04261, 0.0005, 'analytic random-day expected ~4.26% (vanilla 4.20%)');
		close(model.peakDay13, 0.26266, 0.001, 'analytic peak day 13 ~26.27% (two-day egg window)');
		close(model.day12, 0.20895, 0.001, 'analytic day 12 ~20.89%');
		close(model.day14, 0.24126, 0.0007, 'analytic day 14 ~24.13%');
		close(model.every3Days, 0.36966, 0.001, 'analytic every-3-days single cycle ~36.97%');
		close(model.daily, 0.75975, 0.001, 'analytic daily single cycle ~75.97%');
		assert(model.randomDay >= 0.041 && model.randomDay <= 0.043, 'random-day within 4.1%-4.3% target');
		assert(model.day12 >= 0.20 && model.day12 <= 0.22, 'day 12 within 20%-22% target');
		assert(model.peakDay13 >= 0.26 && model.peakDay13 <= 0.28, 'peak day 13 within 26%-28% target');
		assert(model.day14 >= 0.23 && model.day14 <= 0.25, 'day 14 within 23%-25% target');
		assert(model.every3Days >= 0.35 && model.every3Days <= 0.38, 'every-3-days within 35%-38% target');
		assert(model.daily >= 0.74 && model.daily <= 0.77, 'daily within 74%-77% target');

		// O+1 新鲜内射与第 18 天（对应 O=17 的次日）非零期望
		const C8 = w.api.constants;
		const oPlus1Prob = 1 - Math.exp(-C8.K_BASE * C8.EGG_VIABILITY[1] * C8.BASE_SPERM);
		close(oPlus1Prob, 0.10416, 0.0005, 'O+1 fresh insemination ~10.42% within 9%-12% target');
		assert(oPlus1Prob >= 0.09 && oPlus1Prob <= 0.12, 'O+1 fresh insemination within 9%-12% target');
		const day18 = w.api.expectedCycleProbability(18, C8.DAILY_SURVIVAL, 1);
		close(day18, 0.02 * oPlus1Prob, 1e-12, 'day 18 = 2% O=17 * residual-egg conception');
		assert(day18 > 0, 'day 18 expectation is nonzero');
		assert(w.api.expectedCycleProbability(19, C8.DAILY_SURVIVAL, 1) === 0, 'day 19 expectation is zero');

		// 原版解析值（对照）
		const vanillaDay = (d) => {
			if (d <= 7) return 0;
			if (d <= 9) return 0.05;
			if (d <= 10) return 0.1;
			if (d <= 11) return 0.15;
			if (d <= 12) return 0.2;
			if (d <= 13) return 0.3;
			if (d <= 14) return 0.25;
			if (d <= 15) return 0.05;
			return 0.002;
		};
		let vanillaRandom = 0;
		for (let d = 1; d <= 28; d++) vanillaRandom += vanillaDay(d) / 28;
		close(vanillaRandom, 0.042, 1e-9, 'vanilla random-day 4.20%');
		let vanillaEvery3 = 0;
		for (let phase = 1; phase <= 3; phase++) {
			let surv = 1;
			for (let d = phase; d <= 28; d += 3) surv *= (1 - vanillaDay(d));
			vanillaEvery3 += (1 - surv) / 3;
		}
		close(vanillaEvery3, 0.353, 0.001, 'vanilla every-3-days 35.3%');
		let vanillaDaily = 1;
		for (let d = 1; d <= 28; d++) vanillaDaily *= (1 - vanillaDay(d));
		vanillaDaily = 1 - vanillaDaily;
		close(vanillaDaily, 0.732, 0.001, 'vanilla daily 73.2%');
		assert(Math.abs(model.peakDay13 - 0.30) < 0.05, 'model peak close to vanilla peak');
		assert(Math.abs(model.daily - vanillaDaily) < 0.05, 'model daily close to vanilla daily');

		// 蒙特卡洛（独立于游戏状态）
		const rand = mulberry32(987654321);
		const pickOvulation = () => {
			const u = rand();
			let acc = 0;
			for (const [day, p] of OVULATION_DIST) {
				acc += p;
				if (u < acc) return day;
			}
			return 17;
		};
		const C = w.api.constants;
		const eggSurvProb = (O, days) => {
			let survNo = 1;
			for (let off = 0; off <= C.MAX_EGG_AGE; off++) {
				const eggDay = O + off;
				let sperm = 0;
				for (const d of days) {
					const age = eggDay - d;
					if (age < 0 || age > C.MAX_SPERM_AGE) continue;
					const amount = C.BASE_SPERM * Math.pow(C.DAILY_SURVIVAL, age);
					if (amount < C.MIN_SPERM) continue;
					sperm += amount;
				}
				if (sperm > 0) survNo *= Math.exp(-C.K_BASE * C.EGG_VIABILITY[off] * sperm);
			}
			return 1 - survNo;
		};
		const N = 40000;
		let mcRandom = 0, mcPeak = 0, mcDay12 = 0, mcDay14 = 0, mcDay18 = 0, mcEvery3 = 0, mcDaily = 0;
		for (let i = 0; i < N; i++) {
			// single random day
			const O = pickOvulation();
			const dRand = 1 + Math.floor(rand() * 28);
			if (rand() < eggSurvProb(O, [dRand])) mcRandom++;
			// peak day 13
			if (rand() < eggSurvProb(O, [13])) mcPeak++;
			// day 12
			if (rand() < eggSurvProb(O, [12])) mcDay12++;
			// day 14
			if (rand() < eggSurvProb(O, [14])) mcDay14++;
			// day 18 (O=17 residual egg)
			if (rand() < eggSurvProb(O, [18])) mcDay18++;
			// every 3 days, phase randomly shifted
			const phase = 1 + Math.floor(rand() * 3);
			const days3 = [];
			for (let d = phase; d <= 28; d += 3) days3.push(d);
			if (rand() < eggSurvProb(O, days3)) mcEvery3++;
			// daily
			const daysD = [];
			for (let d = 1; d <= 28; d++) daysD.push(d);
			if (rand() < eggSurvProb(O, daysD)) mcDaily++;
		}
		const mc = {
			randomDay: mcRandom / N,
			peakDay13: mcPeak / N,
			day12: mcDay12 / N,
			day14: mcDay14 / N,
			day18: mcDay18 / N,
			every3Days: mcEvery3 / N,
			daily: mcDaily / N
		};
		close(mc.randomDay, model.randomDay, 0.006, 'MC random-day matches analytic');
		close(mc.peakDay13, model.peakDay13, 0.012, 'MC peak day 13 matches analytic');
		close(mc.day12, model.day12, 0.012, 'MC day 12 matches analytic');
		close(mc.day14, model.day14, 0.012, 'MC day 14 matches analytic');
		close(mc.day18, day18, 0.001, 'MC day 18 matches analytic nonzero expectation');
		close(mc.every3Days, model.every3Days, 0.015, 'MC every-3-days matches analytic');
		close(mc.daily, model.daily, 0.015, 'MC daily matches analytic');

		// 实际每日 tick 的蒙特卡洛（验证真实结算路径：每周期每天内射）
		const wmc = makeWorld({ gameday: 85 });
		wmc.setRandomFn(mulberry32(555111));
		const mcCycles = 2000;
		let mcDailyConceptions = 0;
		for (let c = 0; c < mcCycles; c++) {
			wmc.V.gameday = 85 + c * 28;
			wmc.updateDay();
			wmc.V.hour = 12;
			delete wmc.V.pc.pregnant;
			if (wmc.V.cotPregOverhaul && wmc.V.cotPregOverhaul.states) delete wmc.V.cotPregOverhaul.states.PC;
			let conceived = false;
			for (let d = 0; d < 28; d++) {
				const dd = wmc.makeDonor('Donor', { parts: ['penis'], orgasms: 1 });
				wmc.P.inseminated(dd, wmc.pc);
				wmc.advanceDays(1);
				if (wmc.P.is_pregnant('PC')) { conceived = true; break; }
			}
			if (conceived) mcDailyConceptions++;
		}
		const mcDailyIntegrated = mcDailyConceptions / mcCycles;
		close(mcDailyIntegrated, model.daily, 0.03, 'integrated daily-tick MC (' + mcCycles + ' cycles) matches analytic ~76.0%');
	}

	/* -------------------------------------------------------------- */
	section('9. 200 NPC 性能、多日跳过与空闲清理');
	{
		const w = makeWorld({ gameday: 100, npcCount: 200 });
		assert(Object.keys(w.V.people).length === 200, '200 NPCs created');
		assert(Object.keys(w.V.cotPregOverhaul.states).join(',') === 'PC', 'only PC tracked initially (no NPC scan)');
		const donor = w.makeDonor('Donor', { parts: ['penis'] });
		for (const name of ['NPC000', 'NPC001', 'NPC002']) {
			w.P.inseminated(donor, name);
		}
		const keysBefore = Object.keys(w.V.cotPregOverhaul.states).sort();
		assert(keysBefore.length === 4, 'only inseminated NPCs + PC have state records');
		w.setRandomFn(() => 0.999);
		const t0 = Date.now();
		w.advanceDays(10);
		const elapsed = Date.now() - t0;
		const keysAfter = Object.keys(w.V.cotPregOverhaul.states);
		assert(keysAfter.length === 1 && keysAfter[0] === 'PC', 'idle NPC states pruned after sperm expiry');
		assert(elapsed < 3000, '10 days over 200 NPCs completes quickly (' + elapsed + ' ms)');
		assert(w.V.cotPregOverhaul.states.NPC000 === undefined, 'pruned NPC state removed from save object');

		// 不遍历 V.people 的严格验证：把原版 daily_tick 置空并代理 V.people
		const w2 = makeWorld({ gameday: 100, npcCount: 200, noopDailyTick: true });
		const d2 = w2.makeDonor('Donor', { parts: ['penis'] });
		w2.P.inseminated(d2, 'NPC005');
		let ownKeysCalls = 0;
		w2.V.people = new Proxy(w2.V.people, {
			ownKeys(target) { ownKeysCalls++; return Reflect.ownKeys(target); }
		});
		w2.setRandomFn(() => 0.999);
		w2.advanceDays(5);
		assert(ownKeysCalls === 0, 'overhaul never calls Object.keys(V.people) during settlement');

		// 多日跳转 5 天：逐日结算
		const w3 = makeWorld({ gameday: 94 });
		const d3 = w3.makeDonor('Donor', { parts: ['penis'] });
		w3.P.inseminated(d3, w3.pc);
		const st3 = w3.setPlanned('PC', 20);
		w3.V.gameday = 99;
		w3.updateDay();
		w3.setRandomFn(() => 0.999);
		w3.P.daily_tick();
		assert(st3.lastSettledDay === 98, '5-day gap settled day-by-day through day 98');
		close(poolTotal(w3, 'PC'), 100 * Math.pow(0.55, 5), 1e-6, '5-day gap applies 5 decay steps');
		assert(st3.lastSettle.day === 98 && !st3.lastSettle.skipped, 'lastSettle reflects day 98');

		// 超长跳过 > 14 天：直接清空精子池
		const w4 = makeWorld({ gameday: 94 });
		const d4 = w4.makeDonor('Donor', { parts: ['penis'] });
		w4.P.inseminated(d4, w4.pc);
		const st4 = w4.setPlanned('PC', 20);
		w4.V.gameday = 120;
		w4.updateDay();
		w4.setRandomFn(() => 0.999);
		w4.P.daily_tick();
		assert(st4.spermPool.length === 0, 'gap > 14 days clears sperm pool');
		assert(st4.lastSettle.skipped === true && st4.lastSettle.note === 'long-gap', 'long gap recorded');
		assert(st4.lastSettledDay === 119, 'lastSettledDay fast-forwarded to target day');
		w4.advanceDays(1);
		assert(w4.V.gameday === 121, 'normal ticks resume after long gap');
	}

	/* -------------------------------------------------------------- */
	section('10. 旧存档 / JSON 序列化 / 双加载与 ASI');
	{
		const w = makeWorld({ gameday: 100 });
		delete w.V.cotPregOverhaul;
		w.setRandomFn(() => 0.999);
		w.P.daily_tick();
		assert(!!w.V.cotPregOverhaul && typeof w.V.cotPregOverhaul === 'object', 'old save lazily initializes root');
		assert(!!w.V.cotPregOverhaul.states.PC, 'PC state lazily created on first tick');
		assert(w.V.cotPregOverhaul.states.PC.lastSettledDay === 99, 'fresh PC state settles day 99');

		const d = w.makeDonor('Donor', { parts: ['penis'] });
		w.V.gameday = 101;
		w.updateDay();
		w.P.inseminated(d, w.pc);
		w.setPlanned('PC', 12);
		w.tickOnce([0.999]);
		const json = JSON.stringify(w.V.cotPregOverhaul);
		assert(json.indexOf('"states"') !== -1 && json.indexOf('"spermPool"') !== -1, 'state serializes to JSON');
		const parsed = JSON.parse(json);
		let badType = false;
		const walk = (obj) => {
			if (obj === null) return;
			if (typeof obj === 'function' || typeof obj === 'symbol' || typeof obj === 'undefined') { badType = true; return; }
			if (typeof obj === 'number' && !isFinite(obj)) { badType = true; return; }
			if (typeof obj === 'object') {
				for (const k of Object.keys(obj)) walk(obj[k]);
			}
		};
		walk(parsed);
		assert(!badType, 'state contains only JSON-serializable primitives');
		w.V.cotPregOverhaul = parsed;
		w.tickOnce([0.999]);
		assert(!!w.api.getState('PC'), 'state continues working after JSON round-trip');

		// 遗留的最小状态（缺字段）也能被规范化
		const wl = makeWorld({ gameday: 95 });
		wl.V.cotPregOverhaul = { states: { PC: { spermPool: [{ donor: 'Donor', count: 50 }] } } };
		wl.setRandomFn(() => 0.999);
		wl.P.daily_tick();
		const stl = wl.api.getState('PC');
		assert(!!stl && stl.spermPool.length === 1 && stl.spermPool[0].ageDays === 1, 'legacy partial state normalized and settled');
		assert(typeof wl.V.cotPregOverhaul.version === 'number', 'root version filled on legacy state');

		// 双加载幂等
		const wi = makeWorld({ gameday: 94 });
		const insemRef = wi.P.inseminated;
		const apiRef = wi.window.CoTPregnancyOverhaul;
		vm.runInContext(MOD_SOURCE, wi.sandbox, { filename: 'pregnancy-overhaul-again.js' });
		assert(wi.P.inseminated === insemRef, 'double load does not re-wrap inseminated');
		assert(wi.window.CoTPregnancyOverhaul === apiRef, 'double load keeps same API object');
		assert(wi.window.__cotPregnancyOverhaulLoaded === true, 'double-load guard flag set');

		const ui = wi.document.getElementById('ui-dialog');
		const host = wi.document.createElement('div');
		host.id = 'character-dialog';
		ui.appendChild(host);
		wi.api.injectCharacterPanel(ui);
		wi.api.injectCharacterPanel(ui);
		assert(host.querySelectorAll('.cot-pregov-panel').length === 1, 'repeated injection creates only one panel');

		// WhoIsHere ASI 拼接
		const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', { runScripts: 'outside-only' });
		const win = dom.window;
		const sb = {
			window: win, document: win.document, console: { log() {}, warn() {}, error() {} },
			setTimeout: win.setTimeout.bind(win), clearTimeout: win.clearTimeout.bind(win),
			Date, Math, JSON, Object, Array, String, Number, Boolean, Error, RegExp,
			isFinite, isNaN, parseInt, parseFloat, Infinity, NaN, undefined
		};
		sb.globalThis = sb;
		vm.createContext(sb);
		let asiError = null;
		try {
			vm.runInContext('window.who_is_here = function() { return "" }\n' + MOD_SOURCE, sb, { filename: 'asi-concat.js' });
		} catch (e) { asiError = e; }
		assert(asiError === null, 'WhoIsHere ASI concatenation does not throw');
		assert(win.__cotPregnancyOverhaulLoaded === true, 'mod loads after semicolon-less WhoIsHere stub');
		assert(typeof win.CoTPregnancyOverhaul === 'object' && win.CoTPregnancyOverhaul.version === '1.0.0', 'API still exposed without setup');
	}

	/* -------------------------------------------------------------- */
	section('11. 面板显示、双语、开关与 XSS');
	{
		const w = makeWorld({ gameday: 94, modI18N: true });
		const donor = w.makeDonor('Donor', { parts: ['penis'] });
		w.P.inseminated(donor, w.pc);
		w.setPlanned('PC', 14);
		w.tickOnce([0.999]); // settle day 94, creates lastSettle
		const htmlZh = w.api.buildPanelHtml();
		assert(htmlZh.indexOf('生理状态') !== -1, 'Chinese panel title');
		assert(htmlZh.indexOf('排卵状态') !== -1, 'Chinese panel has ovulation status');
		assert(htmlZh.indexOf('活跃精子池') !== -1, 'Chinese panel has sperm pool');
		assert(htmlZh.indexOf('上次换日结算') !== -1, 'Chinese panel has last settle');
		assert(htmlZh.indexOf('Physiology') === -1, 'Chinese panel has no English title');

		const ui = w.document.getElementById('ui-dialog');
		const host = w.document.createElement('div');
		host.id = 'character-dialog';
		ui.appendChild(host);
		w.api.scan();
		assert(host.querySelectorAll('.cot-pregov-panel').length === 1, 'character panel injected on scan');
		w.V.optpregoverhauldebug = false;
		w.api.scan();
		assert(host.querySelectorAll('.cot-pregov-panel').length === 0, 'debug toggle off removes cards');
		w.V.optpregoverhauldebug = true;
		w.V.cheatsenabled = false;
		w.api.scan();
		assert(host.querySelectorAll('.cot-pregov-panel').length === 0, 'cheats off hides cards (no spoilers)');
		assert(w.api.buildPanelHtml() === '', 'buildPanelHtml returns empty when cheats off');
		w.V.cheatsenabled = true;

		// 英文面板
		const we = makeWorld({ gameday: 94 });
		const de = we.makeDonor('Donor', { parts: ['penis'] });
		we.P.inseminated(de, we.pc);
		we.setPlanned('PC', 14);
		we.tickOnce([0.999]);
		const htmlEn = we.api.buildPanelHtml();
		assert(htmlEn.indexOf('Physiology') !== -1, 'English panel title');
		assert(htmlEn.indexOf('Ovulation') !== -1 && htmlEn.indexOf('Active sperm pool') !== -1, 'English panel rows');
		assert(htmlEn.indexOf('生理状态') === -1, 'English panel has no Chinese title');

		// ModI18N loader/zip 检测
		const wl = makeWorld({ gameday: 94, modI18N: 'loader' });
		assert(wl.api.isChinese() === true, 'ModI18N detected via getModByNameOne');
		const wz = makeWorld({ gameday: 94, modI18N: 'zip' });
		assert(wz.api.isChinese() === true, 'ModI18N detected via getModZip');

		// 作弊选项开关注入（EN 锚点）
		const wt = makeWorld({ gameday: 94 });
		const ui2 = wt.document.getElementById('ui-dialog');
		ui2.innerHTML = '<table class="options-table"><tr><td class="options-col-label">Cheat Toggles</td><td class="options-col-content">existing</td></tr></table>';
		wt.api.scan();
		const toggleRow = ui2.querySelector('.cot-pregov-toggle-row');
		assert(!!toggleRow, 'toggle row injected after Cheat Toggles (EN)');
		assert(toggleRow.querySelector('.options-col-label').textContent === 'Pregnancy Overhaul Debug', 'EN toggle label');
		const input = toggleRow.querySelector('.cot-pregov-toggle');
		assert(!!input && input.checked === true, 'toggle default checked');
		input.checked = false;
		input.dispatchEvent(new wt.window.Event('change'));
		assert(wt.V.optpregoverhauldebug === false, 'unchecking toggle stores false in story var');
		const ui3 = wt.document.getElementById('ui-dialog');
		ui3.innerHTML = '<table class="options-table"><tr><td class="options-col-label">作弊开关</td><td class="options-col-content">existing</td></tr></table>';
		wt.api.scan();
		assert(!!ui3.querySelector('.cot-pregov-toggle-row'), 'toggle row injected after 作弊开关 (ZH anchor)');
		assert(ui3.querySelector('.cot-pregov-toggle-row .options-col-label').textContent === 'Pregnancy Overhaul Debug', 'EN label still used when anchored on 作弊开关 without ModI18N');

		// 中文环境开关标签
		const wtz = makeWorld({ gameday: 94, modI18N: true });
		wtz.document.getElementById('ui-dialog').innerHTML = '<table class="options-table"><tr><td class="options-col-label">作弊开关</td><td class="options-col-content">existing</td></tr></table>';
		wtz.api.scan();
		assert(wtz.document.querySelector('.cot-pregov-toggle-row .options-col-label').textContent === '怀孕机制调试', 'ZH toggle label');

		// NPC 面板
		const wn = makeWorld({ gameday: 94, people: { Alice: { parts: ['vagina'], displayname: 'Alice' } } });
		const dn = wn.makeDonor('Donor', { parts: ['penis'] });
		wn.P.inseminated(dn, 'Alice');
		wn.setPlanned('Alice', 14);
		wn.tickOnce([0.999]);
		wn.V.npctodisplay = 'Alice';
		const body = wn.document.getElementById('ui-dialog-body');
		body.className = 'view-person';
		body.innerHTML = '<div class="npc-display-container"></div>';
		wn.api.scan();
		const npcPanel = body.querySelector('.cot-pregov-npc-panel');
		assert(!!npcPanel, 'NPC panel injected into view-person dialog');
		assert(npcPanel.textContent.indexOf('Alice') !== -1, 'NPC panel shows NPC display name');
		assert(npcPanel.textContent.indexOf('Active sperm pool') !== -1, 'NPC panel shows sperm pool');

		// XSS
		const wx = makeWorld({ gameday: 94 });
		const badName = '<img src=x onerror="window.__xss=1">';
		wx.addPerson(badName, { parts: ['penis'] });
		const badDonor = wx.makeDonor(badName, { parts: ['penis'] });
		wx.P.inseminated(badDonor, wx.pc);
		const htmlX = wx.api.buildPanelHtml();
		assert(htmlX.indexOf('<img') === -1, 'panel HTML does not contain raw <img from donor name');
		assert(htmlX.indexOf('&lt;img') !== -1, 'panel HTML escapes malicious donor name');
		const uiX = wx.document.getElementById('ui-dialog');
		const hostX = wx.document.createElement('div');
		hostX.id = 'character-dialog';
		uiX.appendChild(hostX);
		wx.api.scan();
		assert(hostX.querySelector('img') === null, 'injected panel creates no <img> element');
		assert(wx.window.__xss === undefined, 'XSS handler not executed');

		// 怀孕内容关闭
		const wk = makeWorld({ gameday: 94, kink: false });
		const dk = wk.makeDonor('Donor', { parts: ['penis'] });
		wk.P.inseminated(dk, wk.pc);
		assert(!wk.api.getState('PC') || wk.api.totalSperm(wk.api.getState('PC').spermPool) === 0, 'pregnancy content off: no sperm injected');
		const htmlK = wk.api.buildPanelHtml();
		assert(htmlK.indexOf('Pregnancy content is disabled') !== -1, 'panel explains pregnancy content disabled');
	}

	/* -------------------------------------------------------------- */
	section('12. CSS 前缀 / 无 fixed / 元数据');
	{
		const classTokens = CSS_SOURCE.match(/\.[a-zA-Z_][\w-]*/g) || [];
		const badTokens = classTokens.filter((t) => !t.startsWith('.cot-pregov-'));
		assert(classTokens.length > 5, 'CSS has custom selectors');
		assert(badTokens.length === 0, 'all CSS class selectors use .cot-pregov-* prefix' + (badTokens.length ? ' (' + badTokens.join(',') + ')' : ''));
		assert(!/position\s*:\s*fixed/i.test(CSS_SOURCE), 'CSS does not use position: fixed');
		assert(!/@keyframes\s+(?!cot-pregov-)/i.test(CSS_SOURCE), 'no unprefixed keyframes');

		assert(BOOT.name === 'CoT Pregnancy Overhaul', 'boot.json name');
		assert(BOOT.version === PKG.version && BOOT.version === '1.0.0', 'boot/package version consistent 1.0.0');
		assert(BOOT.scriptFileList.length === 1 && BOOT.scriptFileList[0] === 'src/pregnancy-overhaul.js', 'scriptFileList correct');
		assert(BOOT.styleFileList.length === 1 && BOOT.styleFileList[0] === 'style/pregnancy-overhaul.css', 'styleFileList correct');
		assert(Array.isArray(BOOT.tweeFileList) && BOOT.tweeFileList.length === 0, 'no twee replacements (zero intrusion)');
		assert(BOOT.additionFile.includes('README.md') && BOOT.additionFile.includes('LICENSE'), 'README and LICENSE listed');

		// 去掉前导注释/空白后第一个代码字符必须是分号
		let src = MOD_SOURCE.replace(/^\uFEFF/, '');
		let i = 0;
		while (i < src.length) {
			if (/\s/.test(src[i])) { i++; continue; }
			if (src.startsWith('/*', i)) { const end = src.indexOf('*/', i + 2); i = end === -1 ? src.length : end + 2; continue; }
			if (src.startsWith('//', i)) { const end = src.indexOf('\n', i + 2); i = end === -1 ? src.length : end + 1; continue; }
			break;
		}
		assert(src[i] === ';', 'script starts with defensive leading semicolon after comments');
		assert(src.indexOf('window.__cotPregnancyOverhaulLoaded') !== -1, 'double-load guard flag present');
		assert(typeof BOOT.nickName === 'object' && BOOT.nickName.cn && BOOT.nickName.en, 'bilingual nickName present');
	}

	/* -------------------------------------------------------------- */
	section('13. 杂项健壮性');
	{
		// 已怀孕时不再注入；怀孕天数先由原版 daily_tick 推进
		const w = makeWorld({ gameday: 94 });
		w.V.pc.pregnant = { donor: 'Old', start: 93, days: 0, progress: 0, trimester: 1, known: false, due: false };
		const d = w.makeDonor('Donor', { parts: ['penis'] });
		w.P.inseminated(d, w.pc);
		assert(poolTotal(w, 'PC') === 0, 'no sperm accepted while already pregnant');
		w.setRandomFn(() => 0.999);
		w.tickOnce();
		assert(w.P.get_pregnancy_info('PC').days === 1, 'original daily_tick advances existing pregnancy first');

		// 分娩后状态清理
		const wb = makeWorld({ gameday: 94 });
		wb.V.pc.pregnant = { donor: 'Old', start: 10, days: 160, progress: 0.99, trimester: 3, known: true, due: true, born: true };
		wb.setRandomFn(() => 0.999);
		wb.tickOnce();
		assert(wb.P.is_pregnant('PC') === false, 'born pregnancy removed by original daily_tick');
		assert(wb.api.getState('PC').spermPool.length === 0, 'cycle reset after birth clears pool');
		assert(wb.api.getState('PC').cycleKey === null, 'cycle reset after birth clears cycle key');

		// override_cycle_start / reset_cycle 同步
		const wr = makeWorld({ gameday: 94 });
		const st = wr.setPlanned('PC', 14);
		const dr = wr.makeDonor('Donor', { parts: ['penis'] });
		wr.P.inseminated(dr, wr.pc);
		wr.P.reset_cycle(wr.pc);
		assert(st.cycleKey === null && st.plannedOvulationDay === null, 'reset_cycle clears ovulation plan');
		assert(st.spermPool.length === 0, 'reset_cycle clears sperm pool');
		assert(st.lastSettledDay === wr.V.gameday - 1, 'reset_cycle resets lastSettledDay to current open day - 1');

		const wo = makeWorld({ gameday: 94 });
		const sto = wo.setPlanned('PC', 14);
		wo.P.override_cycle_start(wo.pc, 50);
		assert(wo.V.pccyclestart === 50, 'override_cycle_start delegates to vanilla state');
		assert(sto.cycleKey === null, 'override_cycle_start clears cycle plan state');

		// 没有可用随机数时也能安全退化
		const wno = makeWorld({ gameday: 94 });
		wno.State.random = () => { throw new Error('no rng'); };
		const dn = wno.makeDonor('Donor', { parts: ['penis'] });
		wno.P.inseminated(dn, wno.pc);
		let noThrow = true;
		try { wno.tickOnce([0.999]); } catch (e) { noThrow = false; }
		assert(noThrow, 'settlement survives a throwing State.random (falls back to Math.random)');

		// 面板在无状态 / 无 V.pc 时不报错
		const wempty = makeWorld({ gameday: 94, modSource: '/* noop */' });
		assert(wempty.window.CoTPregnancyOverhaul === undefined, 'noop world has no API');
	}

	/* -------------------------------------------------------------- */
	section('14. 验收回归：Person.age / 紧急避孕边界 / 零阻隔套');
	{
		// 14.1 54 岁绝经 Person 实例不得注入精子或受孕
		const w1 = makeWorld({ gameday: 94 });
		w1.addPerson('Elder', { parts: ['vagina'], archetypeAgeMean: 28.5 });
		const elder = w1.makeEntity('Elder', { person: 'Elder', parts: ['vagina'], age: 54 });
		assert(w1.P.is_fertile('Elder') === 1, 'string name falls back to prototype mean 28.5 (would look fertile)');
		assert(w1.P.is_fertile(elder) === 0, '54-year-old Person instance is infertile (age >= 50)');
		const elderDonor = w1.makeDonor('Donor', { parts: ['penis'], age: 22 });
		w1.setRandomFn(() => 0);
		w1.P.inseminated(elderDonor, elder);
		assert(poolTotal(w1, 'Elder') === 0, '54yo menopausal Person receives zero sperm');
		assert(w1.P.is_pregnant(elder) === false, '54yo Person not immediately pregnant');
		assert(!w1.api.getState('Elder'), 'infertile 54yo receiver gets no state record');
		w1.setRandomFn(() => 0);
		w1.advanceDays(20);
		assert(w1.P.is_pregnant('Elder') === false, '54yo Person remains not pregnant after 20 day settlements');

		// 14.2 31 岁已结扎男 Person 实例不得注入精子
		const w2 = makeWorld({ gameday: 94 });
		w2.addPerson('Man31', { parts: ['penis'], archetypeAgeMean: 28.5, vasectomyRoll: 0.15 });
		const man31 = w2.makeEntity('Man31', { person: 'Man31', parts: ['penis'], age: 31 });
		assert(w2.P.has_vasectomy('Man31') === false, 'string mean age 28.5 misses vasectomy threshold');
		assert(w2.P.has_vasectomy(man31) === true, '31yo Person instance detected as vasectomized');
		w2.setRandomFn(() => 0);
		w2.P.inseminated(man31, w2.pc);
		assert(poolTotal(w2, 'PC') === 0 && w2.calls.initiate === 0, '31yo vasectomized Person donor injects zero sperm');

		// 14.3 Person.age 缓存并在换日结算代理对象中保持
		const w3 = makeWorld({ gameday: 94 });
		w3.addPerson('Woman31', { parts: ['vagina'], archetypeAgeMean: 28.5 });
		const woman31 = w3.makeEntity('Woman31', { person: 'Woman31', parts: ['vagina'], age: 31 });
		const donor3 = w3.makeDonor('Donor', { parts: ['penis'], age: 22 });
		w3.P.inseminated(donor3, woman31);
		let st3 = w3.api.getState('Woman31');
		assert(!!st3 && w3.api.totalSperm(st3.spermPool) === 100, '31yo receiver (fertility 0.5) still receives sperm');
		assert(st3.cachedAge === 31, 'receiver Person.age stored as state.cachedAge');
		w3.api.prepareCycle('Woman31', 94);
		st3 = w3.api.getState('Woman31');
		st3.plannedOvulationDay = 10;
		w3.V.cotPregOverhaul = JSON.parse(JSON.stringify(w3.V.cotPregOverhaul));
		st3 = w3.api.getState('Woman31');
		const c3 = w3.api.getContraception('Woman31');
		assert(c3.methods.length === 0, 'proxy-based contraception lookup works after JSON round-trip');
		w3.setRandomSeq([0.35]);
		const st3Result = w3.api.settleDay('Woman31', 94);
		assert(st3Result && st3Result.ovulation === true, 'proxy settlement ovulates on planned day');
		assert(w3.P.is_pregnant('Woman31') === false, 'cached age 31 uses fertility 0.5 (roll 0.35 does not conceive)');
		close(st3Result.probability, 1 - Math.exp(-w3.api.constants.K_BASE * 100 * 0.5), 1e-12, 'settlement probability uses cached age 31 (x0.5)');

		const w3b = makeWorld({ gameday: 94 });
		w3b.addPerson('Woman25', { parts: ['vagina'], archetypeAgeMean: 28.5 });
		const woman25 = w3b.makeEntity('Woman25', { person: 'Woman25', parts: ['vagina'], age: 25 });
		const donor3b = w3b.makeDonor('Donor', { parts: ['penis'], age: 22 });
		w3b.P.inseminated(donor3b, woman25);
		w3b.setPlanned('PC', 10);
		w3b.setPlanned('Woman25', 10);
		w3b.tickOnce([0.35]);
		assert(w3b.P.is_pregnant('Woman25') === true, 'control: 25yo Person (fertility 1.0) conceives at roll 0.35');

		// 14.4 计划排卵日当天服事后药 delay=4：d+4 正常排卵，不被 suppressUntil 吞掉
		const w4 = makeWorld({ gameday: 98 });
		assert(w4.P.cycle_day('PC', 98) === 14, 'sanity: gameday 98 is cycle day 14');
		const st4 = w4.setPlanned('PC', 14);
		w4.setRandomSeq([0.2]);
		w4.P.take_morning_after_pill('PC');
		assert(st4.plannedOvulationDay === 18, 'EC on planned day 14 with delay 4 plans day 18');
		assert(st4.suppressUntil === 101, 'suppressUntil covers openDay..openDay+3 (4 days inclusive)');
		assert(st4.ovulationPastCycleKey === null, 'delayed day 18 still inside cycle');
		w4.setRandomFn(() => 0.999);
		w4.advanceDays(4);
		assert(st4.ovulationDay == null, 'no ovulation before delayed target');
		w4.advanceDays(1);
		assert(st4.ovulationDay === 102, 'delayed ovulation occurs on day 102 = openDay + 4');
		assert(st4.lastSettle.day === 102 && st4.lastSettle.ovulation === true && st4.lastSettle.suppressed === false,
			'delayed ovulation is not swallowed by suppressUntil');

		// 14.5 多次/后期服事后药推超第 28 天：本周期无排卵且 UI 不出现 >28
		const w5 = makeWorld({ gameday: 110, modI18N: true });
		assert(w5.P.cycle_day('PC', 110) === 26, 'sanity: gameday 110 is cycle day 26');
		const st5 = w5.setPlanned('PC', 26);
		w5.setRandomSeq([0.9]);
		w5.P.take_morning_after_pill('PC');
		assert(st5.ovulationPastCycleKey === st5.cycleKey, 'delay past day 28 marks cycle anovulatory');
		assert(st5.plannedOvulationDay === null, 'planned day cleared instead of showing 31');
		assert(st5.suppressUntil === 113 && st5.hostileUntil === 112, 'EC windows use openDay 110');
		const html5 = w5.api.buildPanelHtml();
		assert(html5.indexOf('本周期无排卵（紧急避孕推迟至周期外）') !== -1, 'Chinese UI shows deferred-past-cycle status');
		assert(!/第\s*(29|3[0-9])\s*天/.test(html5), 'Chinese UI never renders a planned day > 28');
		w5.setRandomSeq([0.2]);
		w5.P.take_morning_after_pill('PC');
		assert(st5.plannedOvulationDay === null && st5.ovulationPastCycleKey === st5.cycleKey, 'repeat EC keeps anovulatory state');
		w5.setRandomFn(() => 0.999);
		w5.advanceDays(3);
		assert(st5.ovulationDay == null, 'no ovulation for the rest of the cycle');
		assert(st5.lastSettle.note === 'deferred-past-cycle', 'lastSettle records deferred-past-cycle');
		assert(st5.lastSettle.plannedOvulationDay == null, 'lastSettle carries no >28 planned day');
		w5.tickOnce([0.999]);
		assert(st5.cycleKey === w5.api.getCycleAnchor('PC', 113), 'new cycle starts on day 113');
		assert(st5.ovulationPastCycleKey === null, 'past-cycle marker cleared on new cycle');
		assert(st5.plannedOvulationDay >= 11 && st5.plannedOvulationDay <= 17, 'new cycle samples valid planned day');

		const w5e = makeWorld({ gameday: 110 });
		const st5e = w5e.setPlanned('PC', 26);
		w5e.setRandomSeq([0.9]);
		w5e.P.take_morning_after_pill('PC');
		const html5e = w5e.api.buildPanelHtml();
		assert(html5e.indexOf('no ovulation this cycle (EC deferred beyond this cycle)') !== -1,
			'English UI shows deferred-past-cycle status');
		assert(!/planned day\s*(29|3[0-9])/i.test(html5e), 'English UI never renders a planned day > 28');
		assert(st5e.plannedOvulationDay === null, 'English world also has null planned day');

		// 旧版本遗留的 29..32 天状态在读取/换日时被规范化，并且 UI 不显示越界天数
		const w5l = makeWorld({ gameday: 110, modI18N: true });
		const st5l = w5l.api.prepareCycle('PC', 110);
		st5l.plannedOvulationDay = 31;
		w5l.api.getOrCreateState('PC');
		assert(st5l.plannedOvulationDay === null, 'legacy plannedOvulationDay > 28 normalized to null');
		assert(st5l.ovulationPastCycleKey === st5l.cycleKey, 'legacy >28 marked as deferred-past-cycle');
		const html5l = w5l.api.buildPanelHtml();
		assert(!/第\s*(29|3[0-9])\s*天/.test(html5l), 'legacy out-of-range state never rendered as a day > 28');
		assert(html5l.indexOf('本周期无排卵（紧急避孕推迟至周期外）') !== -1, 'legacy >28 state shows deferred-past-cycle text');

		// 14.6 custom condom fertilityMultiplier === 0 -> 0 sperm (no 0.05 fallback)
		const r0 = freshInsem({ gameday: 94 }, { parts: ['penis'], condom: 'total shield' });
		assert(r0.amount === 0 && r0.pool.length === 0 && r0.initiate === 0,
			'fertilityMultiplier 0 condom injects zero sperm (no 0.05 fallback)');

		// 14.7 凌晨 01:30 跨日边界服事后药：状态侧对齐 openDay，06:00 换日后推迟不丢失
		const w7 = makeWorld({ gameday: 113, hour: 1 });
		assert(w7.P.cycle_day('PC', 112) === 28, 'sanity: openDay 112 is cycle day 28');
		const st7 = w7.api.prepareCycle('PC', 112);
		st7.plannedOvulationDay = 28;
		st7.ovulatedCycleKey = null;
		st7.ovulationPastCycleKey = null;
		w7.setRandomSeq([0.2]);
		w7.P.take_morning_after_pill('PC');
		assert(w7.V.lastmorningafterpill === 113, 'original lastmorningafterpill record uses V.gameday 113');
		assert(st7.lastEcDay === 112, 'state-side EC day aligned to currentOpenDay 112');
		assert(st7.suppressUntil === 115 && st7.hostileUntil === 114, 'EC windows aligned to openDay 112');
		assert(st7.ovulationPastCycleKey === st7.cycleKey, 'day-28 delay 4 exceeds cycle and is recorded');
		assert(st7.plannedOvulationDay === null, 'day-28 EC clears planned day instead of 32');
		w7.V.hour = 6;
		w7.setRandomFn(() => 0.999);
		w7.P.daily_tick();
		assert(st7.lastSettle.day === 112, '06:00 tick settles openDay 112');
		assert(st7.ovulationPastCycleKey === st7.cycleKey, 'EC deferral state survives 06:00 tick');
		assert(st7.suppressUntil === 115 && st7.hostileUntil === 114, 'EC windows survive 06:00 tick');
		w7.advanceDays(1);
		assert(st7.cycleKey === w7.api.getCycleAnchor('PC', 113), 'next cycle anchored at 113');
		assert(st7.plannedOvulationDay >= 11 && st7.plannedOvulationDay <= 17, 'new cycle plan sampled after boundary');

		const w8 = makeWorld({ gameday: 114, hour: 1 });
		assert(w8.P.cycle_day('PC', 113) === 1, 'sanity: openDay 113 is cycle day 1');
		const st8 = w8.api.prepareCycle('PC', 113);
		st8.plannedOvulationDay = 14;
		w8.setRandomSeq([0.2]);
		w8.P.take_morning_after_pill('PC');
		assert(st8.plannedOvulationDay === 18 && st8.suppressUntil === 116, 'EC at 01:30 on cycle day 1 delays plan using openDay');
		w8.V.hour = 6;
		w8.setRandomFn(() => 0.999);
		w8.P.daily_tick();
		assert(st8.cycleKey === 113 && st8.plannedOvulationDay === 18, 'day-1 delay persists after 06:00 tick');
	}

	/* -------------------------------------------------------------- */
	section('15. 排卵后卵子有效存活窗口（O / O+1）');
	{
		const wc = makeWorld({ gameday: 100 });
		const C = wc.api.constants;
		assert(C.MAX_EGG_AGE === 1, 'MAX_EGG_AGE constant exposed = 1');
		assert(Array.isArray(C.EGG_VIABILITY) && C.EGG_VIABILITY.length === 2 &&
			C.EGG_VIABILITY[0] === 1.0 && C.EGG_VIABILITY[1] === 0.20,
			'EGG_VIABILITY constant exposed = [1.0, 0.20]');
		assert(C.EGG_DAY1_VIABILITY === 0.20, 'EGG_DAY1_VIABILITY alias exposed = 0.20');
		close(C.K_BASE, 0.0055, 1e-12, 'K_BASE recalibrated to 0.0055');

		const ovulateOn94 = (opts = {}) => {
			const w = makeWorld(Object.assign({ gameday: 94 }, opts));
			const st = w.setPlanned('PC', 10);
			w.tickOnce([0.999]);
			return { w, st };
		};

		// 15.1 O+1 首次注入新鲜精子可受孕，概率严格匹配衰减卵子公式
		{
			const { w, st } = ovulateOn94();
			assert(st.ovulationDay === 94 && st.lastSettle.ovulation === true, 'sanity: ovulated on day 94');
			assert(st.lastSettle.eggActive === true && st.lastSettle.eggAge === 0 &&
				st.lastSettle.eggViability === 1.0, 'O day settle records egg age 0, viability 1.0');
			const donor = w.makeDonor('Donor', { parts: ['penis'] });
			w.P.inseminated(donor, w.pc);
			close(poolTotal(w, 'PC'), 100, 1e-9, 'fresh sperm injected on O+1');
			w.tickOnce([0.0, 0.5]);
			const expected = 1 - Math.exp(-C.K_BASE * C.EGG_VIABILITY[1] * C.BASE_SPERM);
			assert(w.P.is_pregnant('PC') === true, 'fresh sperm on O+1 can conceive');
			assert(st.lastSettle.day === 95 && st.lastSettle.ovulation === false,
				'O+1 settle is not marked as ovulation');
			assert(st.lastSettle.eggActive === true && st.lastSettle.eggAge === 1 &&
				st.lastSettle.eggViability === 0.20, 'O+1 settle records residual egg (age 1, viability 0.20)');
			close(st.lastSettle.probability, expected, 1e-12,
				'O+1 conception probability = 1 - exp(-K * 0.2 * 100)');
			assert(expected >= 0.09 && expected <= 0.12, 'O+1 fresh conception chance within 9%-12%');

			const { w: wf, st: stf } = ovulateOn94();
			const df = wf.makeDonor('Donor', { parts: ['penis'] });
			wf.P.inseminated(df, wf.pc);
			wf.tickOnce([0.98]);
			assert(wf.P.is_pregnant('PC') === false, 'roll above O+1 probability does not conceive');
			close(stf.lastSettle.probability, expected, 1e-12,
				'failed O+1 settle still reports exact residual probability');
			assert(stf.lastSettle.eggActive === true && stf.lastSettle.eggAge === 1,
				'residual egg remains active during failed O+1 settle');
			close(poolTotal(wf, 'PC'), 55, 1e-6, 'failed O+1 settle decays fresh sperm x0.55');
		}

		// 15.2 O+2 卵子失活，注入精子不受孕
		{
			const { w, st } = ovulateOn94();
			w.tickOnce([0.999]); // settle day 95 (O+1) with empty pool
			assert(w.V.gameday === 96 && st.lastSettle.day === 95 &&
				st.lastSettle.eggActive === true && st.lastSettle.eggAge === 1,
				'day 95 settles as residual egg day');
			const donor = w.makeDonor('Donor', { parts: ['penis'] });
			w.P.inseminated(donor, w.pc);
			w.tickOnce([0.0, 0.5]); // settle day 96 (O+2)
			assert(w.P.is_pregnant('PC') === false, 'O+2 fresh sperm does not conceive (egg inactive)');
			assert(st.lastSettle.day === 96 && st.lastSettle.eggActive === false &&
				st.lastSettle.eggAge === null && st.lastSettle.eggViability === 0,
				'O+2 settle records no active egg');
			assert(st.lastSettle.probability === 0, 'O+2 conception probability is zero');
			close(poolTotal(w, 'PC'), 55, 1e-6, 'O+2 sperm still decays normally');
		}

		// 15.3 排卵前精子在 O 日未受孕后，于 O+1 获得衰减后的第二次机会
		{
			const w = makeWorld({ gameday: 94 });
			const donor = w.makeDonor('Donor', { parts: ['penis'] });
			w.P.inseminated(donor, w.pc);
			const st = w.setPlanned('PC', 10);
			w.tickOnce([0.99]); // settle O=day 94, fail
			const pO = 1 - Math.exp(-C.K_BASE * C.EGG_VIABILITY[0] * C.BASE_SPERM);
			assert(w.P.is_pregnant('PC') === false, 'pre-ovulation sperm fails on O day with high roll');
			close(st.lastSettle.probability, pO, 1e-12, 'O day probability uses viability 1.0');
			assert(st.lastSettle.ovulation === true && st.lastSettle.eggActive === true &&
				st.lastSettle.eggAge === 0, 'O day settle ovulation fields');
			close(poolTotal(w, 'PC'), 55, 1e-6, 'sperm decays to 55 after failed O day');
			w.tickOnce([0.05, 0.5]); // settle O+1, residual egg; p(O+1) ~5.87% > 0.05
			assert(w.P.is_pregnant('PC') === true, 'decayed pre-ovulation sperm gets second chance on O+1');
			assert(st.lastSettle.day === 95 && st.lastSettle.ovulation === false &&
				st.lastSettle.eggActive === true && st.lastSettle.eggAge === 1,
				'O+1 settle uses residual egg from pre-ovulation sperm');
			const pO1 = 1 - Math.exp(-C.K_BASE * C.EGG_VIABILITY[1] * C.BASE_SPERM * C.DAILY_SURVIVAL);
			close(st.lastSettle.probability, pO1, 1e-12,
				'O+1 probability uses age-1 sperm 100*0.55 and viability 0.20');
			const combinedAnalytic = 1 - Math.exp(-C.K_BASE *
				(C.BASE_SPERM + C.EGG_VIABILITY[1] * C.BASE_SPERM * C.DAILY_SURVIVAL));
			close(1 - (1 - pO) * (1 - pO1), combinedAnalytic, 1e-12,
				'two-day combined probability matches closed form');
			assert(combinedAnalytic > pO && combinedAnalytic < pO + 0.07,
				'residual day adds a small second-chance increment');
		}

		// 15.4 O+1 避孕机制：不再重掷排卵抑制，但药物/器械/紧急避孕系数生效
		{
			// 口服药黏液因子 0.40
			// 换日结算时 V.gameday 已推进到次日，取药记录需覆盖 92..95 才能保持两天均 0 漏服。
			const w = makeWorld({ gameday: 94, bcpillstaken: [91, 92, 93, 94, 95] });
			const st = w.setPlanned('PC', 10);
			w.tickOnce([0.99]); // 0.99 >= 0.95 -> rare ovulation allowed
			assert(st.lastSettle.ovulation === true && st.lastSettle.suppressed === false,
				'compliant pill allows rare ovulation on roll 0.99');
			const donor = w.makeDonor('Donor', { parts: ['penis'] });
			w.P.inseminated(donor, w.pc);
			w.tickOnce([0.0, 0.5]);
			assert(w.P.is_pregnant('PC') === true, 'O+1 sperm conceives despite pill mucus when roll 0');
			assert(st.lastSettle.ovulation === false && st.lastSettle.suppressed === false &&
				st.lastSettle.eggActive === true && st.lastSettle.eggAge === 1,
				'O+1 does not re-roll or report ovulation suppression');
			const expectedPill = 1 - Math.exp(-C.K_BASE * C.EGG_VIABILITY[1] * 0.40 * C.BASE_SPERM);
			close(st.lastSettle.probability, expectedPill, 1e-12, 'O+1 pill mucus factor 0.40 applies');
			assert(st.cycleSuppressionKey === w.api.getCycleAnchor('PC', 94) &&
				st.cycleSuppressed === false, 'cycle suppression cache from O day is preserved');
		}
		{
			// PC IUD 因子 0.002
			const w = makeWorld({ gameday: 94, iud: true });
			const st = w.setPlanned('PC', 10);
			w.tickOnce([0.999]);
			assert(st.lastSettle.ovulation === true, 'PC IUD ovulates on planned day');
			const donor = w.makeDonor('Donor', { parts: ['penis'] });
			w.P.inseminated(donor, w.pc);
			w.tickOnce([0.0, 0.5]);
			assert(w.P.is_pregnant('PC') === true, 'O+1 conception possible with IUD on roll 0');
			const expectedIud = 1 - Math.exp(-C.K_BASE * C.EGG_VIABILITY[1] * C.IUD_FACTOR * C.BASE_SPERM);
			close(st.lastSettle.probability, expectedIud, 1e-15, 'O+1 PC IUD factor 0.002 applies');
			assert(st.lastSettle.eggActive === true && st.lastSettle.eggAge === 1 &&
				st.lastSettle.ovulation === false, 'O+1 settle uses residual egg with IUD');
		}
		{
			// 紧急避孕不利环境 ×0.20（已排卵，不推迟、不抑制）
			const w = makeWorld({ gameday: 94 });
			const st = w.setPlanned('PC', 10);
			w.tickOnce([0.999]); // ovulate day 94
			w.P.take_morning_after_pill(w.pc); // openDay 95
			assert(st.plannedOvulationDay === 10 && st.suppressUntil === 0,
				'EC on O+1 does not re-delay or suppress ovulation');
			assert(st.hostileUntil === 97, 'EC on O+1 sets 3-day hostile window');
			const donor = w.makeDonor('Donor', { parts: ['penis'] });
			w.P.inseminated(donor, w.pc);
			w.tickOnce([0.0, 0.5]);
			assert(w.P.is_pregnant('PC') === true, 'O+1 conception with EC hostile env still possible on roll 0');
			const expectedEc = 1 - Math.exp(-C.K_BASE * C.EGG_VIABILITY[1] * C.EC_HOSTILE_FACTOR * C.BASE_SPERM);
			close(st.lastSettle.probability, expectedEc, 1e-12, 'O+1 EC hostile factor 0.20 applies');
			assert(st.lastSettle.eggActive === true && st.lastSettle.ovulation === false,
				'O+1 residual egg with EC hostile environment');
		}

		// 15.5 跨周期边界：EC 推迟至第 28 天排卵 -> 新周期第 1 天仍有 O+1 残余活性
		{
			const w = makeWorld({ gameday: 108, modI18N: true });
			assert(w.P.cycle_day('PC', 108) === 24, 'sanity: day 108 is cycle day 24');
			const st = w.setPlanned('PC', 24);
			w.setRandomSeq([0.2]);
			w.P.take_morning_after_pill('PC'); // openDay 108, delay 4 -> cycle day 28
			assert(st.plannedOvulationDay === 28, 'EC on day 24 with delay 4 plans ovulation on cycle day 28');
			assert(st.suppressUntil === 111, 'EC suppression window ends day 111 (cycle day 27)');
			w.setRandomFn(() => 0.999);
			w.advanceDays(4); // settle days 108..111
			assert(st.ovulationDay == null, 'no ovulation before delayed day 28');
			w.advanceDays(1); // settle day 112 (cycle day 28)
			assert(st.ovulationDay === 112, 'delayed ovulation occurs on cycle day 28 (day 112)');
			assert(st.lastSettle.day === 112 && st.lastSettle.ovulation === true &&
				st.lastSettle.eggActive === true && st.lastSettle.eggAge === 0,
				'O=112 settle records ovulation');
			assert(w.V.gameday === 113 && w.P.cycle_day('PC', 113) === 1,
				'next day 113 is new cycle day 1');
			// 新周期切换后仍处于 O+1 残余活性窗口
			w.setRandomFn(() => 0.999);
			const stAfterPrepare = w.api.prepareCycle('PC', 113);
			assert(stAfterPrepare === st, 'same state object across boundary');
			assert(st.cycleKey === 113 && st.ovulatedCycleKey === null &&
				st.ovulationPastCycleKey === null, 'new cycle resets independent cycle fields');
			assert(st.ovulationDay === 112, 'ovulationDay survives 28->1 cycle boundary');
			assert(st.plannedOvulationDay >= 11 && st.plannedOvulationDay <= 17,
				'new cycle samples a valid planned ovulation day');
			const htmlBoundary = w.api.buildPanelHtml();
			assert(htmlBoundary.indexOf('排卵状态') !== -1 &&
				htmlBoundary.indexOf('已于第 112 天排卵') !== -1 &&
				htmlBoundary.indexOf('卵子残余活性（排卵后第 1 天') !== -1,
				'panel shows residual egg on new cycle day 1');

			const donor = w.makeDonor('Donor', { parts: ['penis'] });
			w.P.inseminated(donor, w.pc);
			w.tickOnce([0.0, 0.5]);
			assert(w.P.is_pregnant('PC') === true, 'fresh sperm on new cycle day 1 conceives using residual egg');
			assert(st.lastSettle.day === 113 && st.lastSettle.cycleDay === 1 &&
				st.lastSettle.ovulation === false && st.lastSettle.eggActive === true &&
				st.lastSettle.eggAge === 1 && st.lastSettle.eggViability === 0.20,
				'settle day 113 (new cycle day 1) uses O=112 residual egg');
			const expected = 1 - Math.exp(-C.K_BASE * C.EGG_VIABILITY[1] * C.BASE_SPERM);
			close(st.lastSettle.probability, expected, 1e-12,
				'cross-boundary O+1 probability uses residual viability 0.20');
			assert(st.cycleKey === 113 && st.ovulatedCycleKey === null &&
				st.plannedOvulationDay >= 11 && st.plannedOvulationDay <= 17,
				'new cycle plan remains intact after residual-egg conception');

			// 第 2 天失活 + 新周期后续正常排卵
			const w2 = makeWorld({ gameday: 108 });
			const st2 = w2.setPlanned('PC', 24);
			w2.setRandomSeq([0.2]);
			w2.P.take_morning_after_pill('PC');
			w2.setRandomFn(() => 0.999);
			w2.advanceDays(5); // gameday 113, settled days 108..112
			assert(st2.ovulationDay === 112 && w2.V.gameday === 113,
				'sanity: second world ovulated day 112');
			w2.tickOnce([0.999]); // settle day 113 (new cycle day 1) with empty pool
			assert(w2.V.gameday === 114 && st2.cycleKey === 113 && st2.ovulationDay === 112,
				'day 113 settled into new cycle keeping ovulationDay');
			assert(st2.lastSettle.eggActive === true && st2.lastSettle.eggAge === 1,
				'day 113 residual egg recorded');
			const d2 = w2.makeDonor('Donor', { parts: ['penis'] });
			w2.P.inseminated(d2, w2.pc);
			w2.tickOnce([0.0, 0.5]); // settle day 114 (cycle day 2)
			assert(w2.P.is_pregnant('PC') === false, 'day 2 of new cycle has no residual egg (O+2 inactive)');
			assert(st2.lastSettle.day === 114 && st2.lastSettle.cycleDay === 2 &&
				st2.lastSettle.eggActive === false && st2.lastSettle.eggAge === null &&
				st2.lastSettle.probability === 0, 'new cycle day 2 settle records inactive egg');
			assert(st2.plannedOvulationDay >= 11 && st2.plannedOvulationDay <= 17,
				'new cycle planned day sampled after boundary');
			st2.plannedOvulationDay = 11;
			w2.setRandomFn(() => 0.999);
			w2.advanceDays(10); // settle through day 123 (new cycle day 11)
			assert(st2.cycleKey === 113 && st2.ovulationDay === 123 && st2.ovulatedCycleKey === 113,
				'new cycle ovulates normally on its planned day after boundary');
		}

		// 15.6 NPC 在 O 日排卵后状态不被提前 prune，O+1 可受孕，O+1 后正常清理
		{
			const w = makeWorld({ gameday: 94, people: { Alice: { parts: ['vagina'] } } });
			const stA = w.setPlanned('Alice', 10);
			w.tickOnce([0.999]); // settle day 94: Alice ovulates with empty pool
			assert(stA.ovulationDay === 94 && stA.lastSettle.ovulation === true,
				'NPC ovulates on O day with empty sperm pool');
			assert(!!w.api.getState('Alice'), 'NPC state kept after O day despite empty sperm pool');
			const donor = w.makeDonor('Donor', { parts: ['penis'] });
			w.P.inseminated(donor, 'Alice');
			close(poolTotal(w, 'Alice'), 100, 1e-9, 'fresh sperm injected into NPC on O+1');
			w.tickOnce([0.0, 0.5]); // settle day 95
			const expected = 1 - Math.exp(-C.K_BASE * C.EGG_VIABILITY[1] * C.BASE_SPERM);
			assert(w.P.is_pregnant('Alice') === true, 'NPC O+1 fresh sperm conceives from residual egg');
			close(stA.lastSettle.probability, expected, 1e-12,
				'NPC O+1 probability uses residual viability');
			assert(!w.api.getState('Alice'), 'pregnant NPC state pruned after O+1 settle');

			const wb = makeWorld({ gameday: 94, people: { Cara: { parts: ['vagina'] } } });
			const stC = wb.setPlanned('Cara', 10);
			wb.setRandomFn(() => 0.999);
			wb.tickOnce(); // day 94: ovulate, state kept
			assert(!!wb.api.getState('Cara') && stC.ovulationDay === 94,
				'Cara state kept after O day');
			wb.tickOnce(); // day 95: residual egg settle with empty pool
			assert(stC.lastSettle.day === 95 && stC.lastSettle.eggActive === true &&
				stC.lastSettle.eggAge === 1, 'Cara O+1 settle processed residual egg before pruning');
			assert(!wb.api.getState('Cara'),
				'Cara state pruned after O+1 settle with no sperm');
		}

		// 15.7 resetCycleState / long-gap 清除残余卵子状态
		{
			const w = makeWorld({ gameday: 94 });
			const st = w.setPlanned('PC', 10);
			w.tickOnce([0.999]); // ovulation day 94
			assert(st.ovulationDay === 94, 'sanity: ovulated day 94 before reset');
			w.P.reset_cycle(w.pc);
			assert(st.ovulationDay === null && st.ovulatedCycleKey === null && st.cycleKey === null,
				'reset_cycle clears residual egg and cycle state');
			w.setPlanned('PC', 20);
			const d = w.makeDonor('Donor', { parts: ['penis'] });
			w.P.inseminated(d, w.pc);
			w.tickOnce([0.0, 0.5]); // settle day 95
			assert(w.P.is_pregnant('PC') === false,
				'reset clears residual egg: O+1 sperm does not conceive');
			assert(st.lastSettle.eggActive === false && st.lastSettle.eggAge === null &&
				st.lastSettle.probability === 0, 'reset: settle day 95 has no active egg');

			const wl = makeWorld({ gameday: 94 });
			const stl = wl.setPlanned('PC', 10);
			wl.tickOnce([0.999]); // gameday 95, ovulationDay 94
			assert(stl.ovulationDay === 94 && !!wl.api.getState('PC'),
				'sanity: state before long gap');
			wl.V.gameday = 120;
			wl.V.hour = 12;
			wl.updateDay();
			wl.setRandomFn(() => 0.999);
			wl.P.daily_tick();
			assert(stl.ovulationDay === null && stl.ovulatedCycleKey === null &&
				stl.cycleKey === null && stl.plannedOvulationDay === null &&
				stl.cycleInitDay === null && stl.ovulationPastCycleKey === null,
				'long-gap clears residual egg and cycle state');
			assert(stl.lastSettle.skipped === true && stl.lastSettle.note === 'long-gap' &&
				stl.lastSettle.eggActive === false && stl.lastSettle.eggAge === null &&
				stl.lastSettle.eggViability === 0, 'long-gap settle record has no active egg');
			assert(wl.api.getState('PC') === stl, 'PC state remains after long-gap');
		}

		// 15.8 双语 UI：O+1 窗口期与结算后的文案
		{
			const wz = makeWorld({ gameday: 94, modI18N: true });
			const stz = wz.setPlanned('PC', 10);
			wz.tickOnce([0.999]); // gameday 95, ovulated day 94
			const htmlZhWindow = wz.api.buildPanelHtml();
			assert(htmlZhWindow.indexOf('已于第 94 天排卵') !== -1,
				'ZH panel: O+1 shows ovulation day');
			assert(htmlZhWindow.indexOf('卵子残余活性（排卵后第 1 天') !== -1,
				'ZH panel: O+1 shows residual egg viability');
			assert(htmlZhWindow.indexOf('活性 ×0.2') !== -1,
				'ZH panel: O+1 shows viability multiplier x0.2');
			const dz = wz.makeDonor('Donor', { parts: ['penis'] });
			wz.P.inseminated(dz, wz.pc);
			wz.tickOnce([0.99]); // settle day 95, fail
			const htmlZhSettled = wz.api.buildPanelHtml();
			assert(htmlZhSettled.indexOf('卵子残余活性（排卵后第 1 天）') !== -1,
				'ZH panel: lastSettle shows residual egg viability');
			assert(htmlZhSettled.indexOf('未排卵') === -1,
				'ZH panel: O+1 settle is not mislabeled as no ovulation');

			const we = makeWorld({ gameday: 94 });
			const ste = we.setPlanned('PC', 10);
			we.tickOnce([0.999]);
			const htmlEnWindow = we.api.buildPanelHtml();
			assert(htmlEnWindow.indexOf('ovulated on day 94') !== -1,
				'EN panel: O+1 shows ovulation day');
			assert(htmlEnWindow.indexOf('residual egg viability (1 day post-ovulation') !== -1,
				'EN panel: O+1 shows residual egg viability');
			const de = we.makeDonor('Donor', { parts: ['penis'] });
			we.P.inseminated(de, we.pc);
			we.tickOnce([0.99]);
			const htmlEnSettled = we.api.buildPanelHtml();
			assert(htmlEnSettled.indexOf('residual egg viability (1 day post-ovulation)') !== -1,
				'EN panel: lastSettle shows residual egg viability');
			assert(htmlEnSettled.indexOf('no ovulation') === -1,
				'EN panel: O+1 settle is not mislabeled as no ovulation');
		}

		// 15.9 解析模型与独立蒙特卡洛一致（完整校准与集成 MC 见第 8 节）
		{
			const w = makeWorld({ gameday: 100 });
			const m = w.api.modelAnalysis();
			assert(m.randomDay >= 0.041 && m.randomDay <= 0.043,
				'15.9 modelAnalysis random day within 4.1%-4.3%');
			assert(m.day12 >= 0.20 && m.day12 <= 0.22,
				'15.9 modelAnalysis day 12 within 20%-22%');
			assert(m.peakDay13 >= 0.26 && m.peakDay13 <= 0.28,
				'15.9 modelAnalysis peak day 13 within 26%-28%');
			assert(m.day14 >= 0.23 && m.day14 <= 0.25,
				'15.9 modelAnalysis day 14 within 23%-25%');
			assert(m.every3Days >= 0.35 && m.every3Days <= 0.38,
				'15.9 modelAnalysis every 3 days within 35%-38%');
			assert(m.daily >= 0.74 && m.daily <= 0.77,
				'15.9 modelAnalysis daily within 74%-77%');
			const p18 = w.api.expectedCycleProbability(18, C.DAILY_SURVIVAL, 1);
			const p18Expected = 0.02 * (1 - Math.exp(-C.K_BASE * C.EGG_VIABILITY[1] * C.BASE_SPERM));
			close(p18, p18Expected, 1e-12, '15.9 day 18 analytic matches O=17 residual egg formula');
			assert(p18 > 0, '15.9 day 18 expectation is nonzero');
			const rand = mulberry32(1357911);
			const pickOv = () => {
				const u = rand();
				let acc = 0;
				for (const [day, p] of OVULATION_DIST) { acc += p; if (u < acc) return day; }
				return 17;
			};
			let hits18 = 0;
			const N = 60000;
			for (let i = 0; i < N; i++) {
				const O = pickOv();
				let survNo = 1;
				for (let off = 0; off <= C.MAX_EGG_AGE; off++) {
					const eggDay = O + off;
					const age = eggDay - 18;
					if (age < 0 || age > C.MAX_SPERM_AGE) continue;
					const sc = C.BASE_SPERM * Math.pow(C.DAILY_SURVIVAL, age);
					if (sc < C.MIN_SPERM) continue;
					survNo *= Math.exp(-C.K_BASE * C.EGG_VIABILITY[off] * sc);
				}
				if (rand() < 1 - survNo) hits18++;
			}
			close(hits18 / N, p18, 0.0008,
				'15.9 independent MC day 18 matches analytic nonzero expectation');
		}
	}

	/* -------------------------------------------------------------- */
	section('16. 验收回归：懒初始化回填 / 凌晨面板 / 边界加固');
	{
		// 16.1 未预建档 NPC 首次内射的真实 daily_tick 集成蒙特卡洛
		{
			const START = 85; // 周期第 1 天
			const w = makeWorld({ gameday: START, people: { Late: { parts: ['vagina'] } } });
			const donor = w.makeDonor('Donor', { parts: ['penis'] });
			const root = w.api.getRoot();
			const rng = mulberry32(24681357);
			w.setRandomFn(rng);
			const trial = (cycleDay) => {
				w.V.gameday = START + cycleDay - 1;
				w.V.hour = 12;
				w.updateDay();
				delete w.V.people.Late.pregnant;
				root.states = {};
				w.P.inseminated(donor, 'Late');
				const lastSettleDay = cycleDay <= 18 ? 18 : cycleDay;
				const ticks = lastSettleDay - cycleDay + 1;
				for (let t = 0; t < ticks; t++) {
					w.advanceDays(1);
					if (w.P.is_pregnant('Late')) return true;
				}
				return false;
			};
			const C16 = w.api.constants;
			const p15 = w.api.expectedCycleProbability(15, C16.DAILY_SURVIVAL, 1);
			const p18 = w.api.expectedCycleProbability(18, C16.DAILY_SURVIVAL, 1);
			const model16 = w.api.modelAnalysis();
			let c15 = 0;
			const N15 = 1500;
			for (let i = 0; i < N15; i++) if (trial(15)) c15++;
			close(c15 / N15, p15, 0.03,
				'untracked NPC day-15 first insemination daily_tick MC matches expectedCycleProbability');
			assert(p15 >= 0.13 && p15 <= 0.145, 'day-15 expected includes O=14 residual contribution (~13.7%)');

			let c18 = 0;
			const N18 = 9000;
			for (let i = 0; i < N18; i++) if (trial(18)) c18++;
			close(c18 / N18, p18, 0.0015,
				'untracked NPC day-18 first insemination daily_tick MC matches expectedCycleProbability');
			assert(p18 > 0, 'day-18 analytic expectation remains nonzero');

			const rngDay = mulberry32(97531);
			let cRand = 0;
			const NRand = 4000;
			for (let i = 0; i < NRand; i++) {
				const dRand = 1 + Math.floor(rngDay() * 28);
				if (trial(dRand)) cRand++;
			}
			close(cRand / NRand, model16.randomDay, 0.013,
				'untracked NPC random-day first insemination daily_tick MC matches modelAnalysis.randomDay');

			// 确定性：未预建档 NPC 第 18 天抽中 O=17（已过去一天）→ O+1 残余卵子受孕
			const wd = makeWorld({ gameday: 102, people: { Late: { parts: ['vagina'] } } });
			wd.api.prepareCycle('PC', 102); // 固定 PC 状态，避免消耗序列随机数
			const dd = wd.makeDonor('Donor', { parts: ['penis'] });
			wd.P.inseminated(dd, 'Late');
			const stLate = wd.api.getState('Late');
			wd.setRandomSeq([0.99, 0.0, 0.5]); // 抽到 planned=17，随后受精/选父
			wd.tickOnce();
			assert(wd.P.is_pregnant('Late') === true,
				'untracked NPC day 18 with sampled O=17 conceives via O+1 residual egg');
			assert(stLate.ovulationDay === 101 && stLate.ovulatedCycleKey === wd.api.getCycleAnchor('Late', 102),
				'backfilled ovulation day 101 recorded for untracked NPC');
			assert(stLate.lastSettle.ovulation === false && stLate.lastSettle.eggActive === true &&
				stLate.lastSettle.eggAge === 1, 'day-18 settle uses residual egg after backfill');
			close(stLate.lastSettle.probability,
				1 - Math.exp(-C16.K_BASE * C16.EGG_VIABILITY[1] * C16.BASE_SPERM), 1e-12,
				'backfilled O+1 settlement probability matches analytic');
		}

		// 16.2 未预建档 NPC 周期第 20 天首次服事后药：不得复活历史排卵日
		{
			const w = makeWorld({ gameday: 104, people: { Alice: { parts: ['vagina'] } } });
			assert(w.P.cycle_day('Alice', 104) === 20, 'sanity: day 104 is cycle day 20');
			w.setRandomSeq([0.5]); // sampled plannedOvulationDay = 14（已过去）
			w.P.take_morning_after_pill('Alice');
			const st = w.api.getState('Alice');
			const anchor = w.api.getCycleAnchor('Alice', 104);
			assert(st.plannedOvulationDay === 14, 'untracked NPC EC keeps sampled past planned day 14');
			assert(st.ovulatedCycleKey === anchor && st.ovulationDay === 98,
				'untracked NPC EC backfills past ovulation day 98');
			assert(st.suppressUntil === 0, 'EC after backfilled past ovulation sets no new suppression window');
			assert(st.hostileUntil === 106, 'EC still sets hostile window in past-ovulation case');
			assert(!(st.plannedOvulationDay >= 24 && st.plannedOvulationDay <= 28),
				'EC does not resurrect past ovulation day into day 24-28');
			const npcHtml = w.api.buildNpcPanelHtml('Alice');
			assert(npcHtml.indexOf('ovulated (day 98)') !== -1,
				'NPC panel shows backfilled ovulation day instead of pending/future state');

			const ws = makeWorld({ gameday: 104, people: { Bea: { parts: ['vagina'], onPill: true, rememberedBirthControl: true } } });
			ws.setRandomSeq([0.5, 0.01]); // sampled planned=14，随后抑制判定命中
			ws.P.take_morning_after_pill('Bea');
			const sts = ws.api.getState('Bea');
			assert(sts.plannedOvulationDay === 14 && sts.cycleSuppressed === true &&
				sts.ovulatedCycleKey === null && sts.ovulationDay === null,
				'backfilled past ovulation can be locked suppressed by pill');
			assert(sts.suppressUntil === 107, 'EC still sets suppression window for suppressed past cycle');
			assert(!(sts.plannedOvulationDay >= 24 && sts.plannedOvulationDay <= 28),
				'suppressed past ovulation is not delayed to future day');
		}

		// 16.3 NPC 计划排卵日被抑制且精子池为空：当天结算后立即 prune
		{
			const w = makeWorld({ gameday: 94, people: { Alice: { parts: ['vagina'], onPill: true, rememberedBirthControl: true } } });
			w.setPlanned('PC', 20); // 固定 PC 状态以便随机序列只作用于 Alice
			const st = w.setPlanned('Alice', 10);
			w.tickOnce([0.01]); // 0.01 < 0.95 -> 排卵被抑制
			assert(st.ovulationDay === null && st.lastSettle.suppressed === true &&
				st.lastSettle.suppressedReason === 'contraception',
				'NPC planned ovulation day suppressed by pill');
			assert(!w.api.getState('Alice'),
				'suppressed NPC with empty pool is pruned immediately (not kept for O+1)');
		}

		// 16.4 凌晨 01:30 面板对齐当前开放日（O / O+1 / 周期第 28 天 / 跨周期 / EC 窗口最后一晚）
		{
			// O 日 01:30：openDay=98（周期第 14 天），v.gameday=99
			const w = makeWorld({ gameday: 98, modI18N: true });
			w.setPlanned('PC', 14);
			w.V.gameday = 99;
			w.V.hour = 1;
			w.updateDay();
			const htmlO = w.api.buildPanelHtml();
			assert(htmlO.indexOf('周期第 <b>14</b>') !== -1,
				'ZH 01:30 on O day shows cycle day 14 (openDay)');
			assert(htmlO.indexOf('尚未排卵（计划第 14 天）') !== -1,
				'ZH 01:30 on O day shows planned day 14 consistent with cycle day');
			assert(htmlO.indexOf('周期第 <b>15</b>') === -1,
				'ZH 01:30 does not show next cycle day 15');

			// O+1 日 01:30：先结算 O=98，再设 openDay=99
			const w1 = makeWorld({ gameday: 98, modI18N: true });
			w1.setPlanned('PC', 14);
			w1.tickOnce([0.999]);
			w1.V.gameday = 100;
			w1.V.hour = 1;
			w1.updateDay();
			const htmlO1 = w1.api.buildPanelHtml();
			assert(htmlO1.indexOf('周期第 <b>15</b>') !== -1,
				'ZH 01:30 O+1 shows cycle day 15');
			assert(htmlO1.indexOf('已于第 98 天排卵') !== -1 &&
				htmlO1.indexOf('卵子残余活性（排卵后第 1 天') !== -1,
				'ZH 01:30 O+1 shows residual egg');

			// 周期第 28 天 01:30：openDay=112，v.gameday=113
			const w2 = makeWorld({ gameday: 112, modI18N: true });
			w2.setPlanned('PC', 28);
			w2.V.gameday = 113;
			w2.V.hour = 1;
			w2.updateDay();
			const html28 = w2.api.buildPanelHtml();
			assert(html28.indexOf('周期第 <b>28</b>') !== -1,
				'ZH 01:30 cycle day 28 shows cycle day 28');
			assert(html28.indexOf('尚未排卵（计划第 28 天）') !== -1,
				'ZH 01:30 cycle day 28 keeps ovulation status (not pending)');
			assert(html28.indexOf('待结算') === -1,
				'ZH 01:30 cycle day 28 does not fall back to pending settlement');

			// 跨周期边界 01:30：O=112 在新周期第 1 天仍有残余卵子
			const w2b = makeWorld({ gameday: 112, modI18N: true });
			w2b.setPlanned('PC', 28);
			w2b.tickOnce([0.999]);
			w2b.V.gameday = 114;
			w2b.V.hour = 1;
			w2b.updateDay();
			const htmlNewCycle = w2b.api.buildPanelHtml();
			assert(htmlNewCycle.indexOf('周期第 <b>1</b>') !== -1,
				'ZH 01:30 new cycle day 1 shows cycle day 1');
			assert(htmlNewCycle.indexOf('已于第 112 天排卵') !== -1 &&
				htmlNewCycle.indexOf('卵子残余活性（排卵后第 1 天') !== -1,
				'ZH 01:30 across cycle boundary still shows residual egg');

			// EC 窗口最后一晚 01:30：hostileUntil === openDay / suppressUntil === openDay
			const we = makeWorld({ gameday: 94, modI18N: true });
			we.setRandomSeq([0.2]);
			we.P.take_morning_after_pill(we.pc);
			const ste = we.api.getState('PC');
			assert(ste.hostileUntil === 96 && ste.suppressUntil === 97,
				'sanity: EC windows hostileUntil 96 / suppressUntil 97');
			we.V.gameday = 97;
			we.V.hour = 1;
			we.updateDay(); // openDay = 96
			const htmlHostile = we.api.buildPanelHtml();
			assert(htmlHostile.indexOf('紧急避孕：不利环境至第 96 天') !== -1,
				'ZH 01:30 EC hostile last night still shown');
			assert(htmlHostile.indexOf('生效避孕：无') === -1,
				'ZH 01:30 EC hostile last night not shown as no contraception');
			we.V.gameday = 98;
			we.V.hour = 1;
			we.updateDay(); // openDay = 97
			const htmlSuppress = we.api.buildPanelHtml();
			assert(htmlSuppress.indexOf('紧急避孕：排卵抑制至第 97 天') !== -1,
				'ZH 01:30 EC suppression last night still shown');
			assert(htmlSuppress.indexOf('生效避孕：无') === -1,
				'ZH 01:30 EC suppression last night not shown as no contraception');

			// 英文凌晨面板
			const weEn = makeWorld({ gameday: 98 });
			weEn.setPlanned('PC', 14);
			weEn.V.gameday = 99;
			weEn.V.hour = 1;
			weEn.updateDay();
			const htmlEnO = weEn.api.buildPanelHtml();
			assert(htmlEnO.indexOf('Cycle day <b>14') !== -1 &&
				htmlEnO.indexOf('not yet ovulated (planned day 14)') !== -1,
				'EN 01:30 on O day aligns cycle day and planned day');
			const weEn1 = makeWorld({ gameday: 98 });
			weEn1.setPlanned('PC', 14);
			weEn1.tickOnce([0.999]);
			weEn1.V.gameday = 100;
			weEn1.V.hour = 1;
			weEn1.updateDay();
			const htmlEnO1 = weEn1.api.buildPanelHtml();
			assert(htmlEnO1.indexOf('Cycle day <b>15') !== -1 &&
				htmlEnO1.indexOf('residual egg viability (1 day post-ovulation') !== -1,
				'EN 01:30 O+1 aligns cycle day and residual egg');
		}

		// 16.5 篡改公开 constants.EGG_VIABILITY 不影响内部结算（浅拷贝防御）
		{
			const w = makeWorld({ gameday: 94 });
			const st = w.setPlanned('PC', 10);
			w.tickOnce([0.999]); // O = 94，gameday = 95
			const pub = w.api.constants;
			pub.EGG_VIABILITY[1] = 0.99;
			pub.EGG_VIABILITY[0] = 0.99;
			const p18Tampered = w.api.expectedCycleProbability(18, pub.DAILY_SURVIVAL, 1);
			close(p18Tampered,
				0.02 * (1 - Math.exp(-pub.K_BASE * 0.20 * pub.BASE_SPERM)), 1e-12,
				'tampering constants.EGG_VIABILITY does not affect analytic model');
			const donor = w.makeDonor('Donor', { parts: ['penis'] });
			w.P.inseminated(donor, w.pc);
			w.tickOnce([0.0, 0.5]);
			assert(w.P.is_pregnant('PC') === true,
				'O+1 conception still succeeds after tampering public constants');
			const expected = 1 - Math.exp(-pub.K_BASE * 0.20 * pub.BASE_SPERM);
			close(st.lastSettle.probability, expected, 1e-12,
				'tampering constants.EGG_VIABILITY does not affect internal O+1 probability');
			assert(Math.abs(st.lastSettle.probability -
				(1 - Math.exp(-pub.K_BASE * 0.99 * pub.BASE_SPERM))) > 0.1,
				'internal viability remains 0.20, not tampered 0.99');
		}

		// 16.6 加固边界：面板只读 / 异常存档归一化 / 独立残余卵子分支
		{
			// 面板只读且不显示时间倒挂的「尚未排卵」
			const wp = makeWorld({ gameday: 102, modI18N: true, people: { Late: { parts: ['vagina'] } } });
			const stp = wp.api.prepareCycle('Late', 102); // 默认随机 0.5 -> planned=14（已过去）
			let draws = 0;
			wp.setRandomFn(() => { draws++; return 0.5; });
			const htmlPending = wp.api.buildNpcPanelHtml('Late');
			assert(htmlPending.indexOf('尚未排卵') === -1,
				'panel on late-tracked NPC past planned day does not show not-yet-ovulated');
			assert(htmlPending.indexOf('计划排卵日（第 14 天）已过，待换日结算') !== -1,
				'panel shows past planned day pending settlement');
			assert(draws === 0, 'panel rendering consumes no random draws');
			assert(stp.ovulationDay === null && stp.ovulatedCycleKey === null,
				'panel rendering does not mutate ovulation state');

			// 浮点 ovulationDay / cycleInitDay 归一化，非有限值置 null
			const wf = makeWorld({ gameday: 100 });
			wf.V.cotPregOverhaul = {
				states: {
					PC: {
						cycleKey: 85, cycleInitDay: 94.8, plannedOvulationDay: 14,
						ovulatedCycleKey: 85, ovulationDay: 94.9, spermPool: []
					},
					Alice: { cycleKey: 85, cycleInitDay: 94, plannedOvulationDay: 14, ovulationDay: 'bad', spermPool: [] }
				}
			};
			const stf = wf.api.getOrCreateState('PC');
			assert(stf.ovulationDay === 94 && stf.cycleInitDay === 94,
				'float ovulationDay/cycleInitDay normalized by floor');
			const stBad = wf.api.getOrCreateState('Alice');
			assert(stBad.ovulationDay === null,
				'non-numeric ovulationDay normalized to null');

			// 异常存档：新周期第 1 天计划日=1 且被 EC 抑制时，仍不吞掉前一天 O+1 残余卵子
			const ww = makeWorld({ gameday: 113 });
			const stw = ww.api.prepareCycle('PC', 113);
			stw.plannedOvulationDay = 1;
			stw.ovulationDay = 112;
			stw.ovulatedCycleKey = ww.api.getCycleAnchor('PC', 112);
			stw.suppressUntil = 113;
			const dw = ww.makeDonor('Donor', { parts: ['penis'] });
			ww.P.inseminated(dw, ww.pc);
			ww.setRandomFn(() => 0.0);
			ww.tickOnce();
			assert(stw.lastSettle.suppressed === true,
				'abnormal plannedOvulationDay=1 suppression still evaluated');
			assert(stw.lastSettle.eggActive === true && stw.lastSettle.eggAge === 1 &&
				ww.P.is_pregnant('PC') === true,
				'independent residual-egg branch is not swallowed by day-1 suppression');
		}
	}
}

main().catch((e) => {
	console.error(e);
	process.exit(1);
}).then(() => {
	console.log('\n' + (failures === 0 ? 'ALL PASSED' : failures + ' FAILED') + ' (' + checks + ' checks)');
	if (failures > 0) process.exit(1);
});
