/*!
 * SPDX-License-Identifier: LicenseRef-MITNC-1.1
 * Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
 * CoT Pregnancy Overhaul（CoT 真实化怀孕机制大修）v1.0.0
 *
 * 面向 Course of Temptation（SugarCube 2 + ModLoader）的纯运行时机制大修：
 *   1. 阴道性行为不再即时掷骰受孕，而是把有效精子量注入受体的精子池，
 *      在每日换日结算时按真实排卵窗口、精子寿命与避孕机制结算；
 *   2. 支持多供体精子池竞争：总有效精子量决定受孕概率，受孕后按存活精子量
 *      加权随机决定生父；
 *   3. 真实化避孕路径：输精管结扎、避孕套（含破裂与杀精涂层）、多次射精衰减、
 *      口服避孕药（0/1/2+ 漏服）、皮下埋植、IUD、紧急避孕药（推迟排卵 +
 *      宫腔/黏液抑制 + 3 天内着床前阻断）；
 *   4. 仅在开启作弊且作弊选项开关开启时，在人物面板 / NPC 面板显示双语
 *      生理状态卡片（周期、排卵、精子池、避孕拆解、上次换日结算）。
 *
 * 依赖：sugarcube-2-ModLoader。无其他 Mod 依赖。
 */
/*
 * 防御性分号：ModLoader 会把所有 scriptFileList 脚本首尾拼接成一个 <script>。
 * 若前一个 Mod 的脚本文件末尾缺少分号（例如 WhoIsHere 1.0.0 的 wihscript.js
 * 以 `window.who_is_here = function(){...}` 结尾），而下一条语句以 `(` 开头，
 * 拼接后会被解析成对前一个函数表达式返回值的调用，抛出
 * "(intermediate value)(...) is not a function"，导致整段剧情脚本中断。
 * 这里以一个前置分号断开上一条语句，避免受其他 Mod 的 ASI 问题影响。
 */
;(function () {
    'use strict';

    if (window.__cotPregnancyOverhaulLoaded) return;
    window.__cotPregnancyOverhaulLoaded = true;

    var MOD_VERSION = '1.0.0';
    var LOG_PREFIX = '[CoT PregnancyOverhaul]';
    var ROOT_KEY = 'cotPregOverhaul';
    var STATE_VERSION = 1;
    var DEFAULT_DEBUG_TOGGLE = true;

    /* ------------------------------------------------------------------ */
    /* 模型参数（与 README / 测试中的校准数值一致）                         */
    /* ------------------------------------------------------------------ */

    var BASE_SPERM = 100;          // 单次射精的基准有效精子量（百万）
    var MAX_SPERM_AGE = 5;         // 0..5 天龄可参与受精；超过即清除
    var DAILY_SURVIVAL = 0.55;     // 普通每日存活率
    var IUD_SURVIVAL = 0.25;       // PC 宫内节育器：每日存活率
    var K_BASE = 0.0055;           // 指数饱和模型系数（引入 O+1 残余卵子窗口后重校准）
    var MIN_SPERM = 0.05;          // 低于该有效量即清除
    var MAX_EGG_AGE = 1;           // 卵子有效窗口：排卵日(0) 与排卵次日(1)，第 2 天起失活
    var EGG_VIABILITY = [1.0, 0.20]; // 卵子活性：排卵日 1.0，排卵次日残余 0.20
    var MAX_SETTLE_DAYS = 14;      // 多日跳过时最多逐日结算的天数
    var SPERMICIDE_INITIAL_MULT = 0.5; // 杀精涂层：初始精子量 ×0.5
    var SPERMICIDE_DECAY_MULT = 0.5;   // 杀精涂层：该批次每日存活率再 ×0.5
    var DEFAULT_CONDOM_MULT = 0.05;    // 避孕套缺少 fertilityMultiplier 时的兜底
    var EC_SUPPRESS_DAYS = 4;      // 紧急避孕：抑制窗口至 gameday + 4
    var EC_HOSTILE_DAYS = 3;       // 紧急避孕：不利环境共 3 天（含服药当天）
    var EC_HOSTILE_FACTOR = 0.20;  // 紧急避孕：受精/衰减系数 ×0.20
    var PILL_SUPPRESS = [0.95, 0.40, 0];    // 口服避孕药：漏服 0 / 1 / 2+ 天的排卵抑制率
    var PILL_FACTOR = [0.40, 0.667, 1];     // 口服避孕药：对应的黏液/受精系数
    var LARC_SUPPRESS = 0.995;     // 埋植 / NPC 长效避孕：排卵抑制率
    var LARC_FACTOR = 0.10;        // 埋植 / NPC 长效避孕：黏液/受精系数
    var IUD_FACTOR = 0.002;        // PC IUD：受精/着床系数

    // 自然排卵日分布（周期第几天 -> 概率）
    var OVULATION_DIST = [
        [11, 0.03],
        [12, 0.12],
        [13, 0.26],
        [14, 0.33],
        [15, 0.18],
        [16, 0.06],
        [17, 0.02]
    ];

    var S = {
        initialized: false,
        wrapsOk: false,
        hooksInstalled: false,
        observer: null,
        scanTimer: 0,
        orig: null
    };

    /* ------------------------------------------------------------------ */
    /* 基础工具                                                            */
    /* ------------------------------------------------------------------ */

    function logError(e) {
        try { console.error(LOG_PREFIX, e); } catch (ignore) {}
    }

    function safeCall(fn, fallback) {
        try { return fn(); } catch (e) { logError(e); return fallback; }
    }

    function getV() {
        try { return (typeof V !== 'undefined') ? V : null; } catch (e) { return null; }
    }

    function getP() {
        try { return (typeof setup !== 'undefined' && setup && setup.Pregnancy) ? setup.Pregnancy : null; } catch (e) { return null; }
    }

    function setStoryVar(key, value) {
        try {
            if (typeof State !== 'undefined' && State && typeof State.setVar === 'function') {
                State.setVar('$' + key, value);
                var vv = getV();
                if (vv && vv[key] === undefined) vv[key] = value;
                return true;
            }
        } catch (e) {}
        var v = getV();
        if (!v) return false;
        v[key] = value;
        return true;
    }

    function rand01() {
        try {
            if (typeof State !== 'undefined' && State && typeof State.random === 'function') {
                var r = State.random();
                if (typeof r === 'number' && isFinite(r)) return r;
            }
        } catch (e) {}
        return Math.random();
    }

    function num(value, fallback) {
        return (typeof value === 'number' && isFinite(value)) ? value : fallback;
    }

    function numDisplay(value) {
        var n = num(value, 0);
        return (Math.round(n * 100) / 100).toString();
    }

    function numFixed(value, digits) {
        var n = num(value, 0);
        return n.toFixed(digits);
    }

    function fmtPct(x) {
        if (typeof x !== 'number' || !isFinite(x)) return '—';
        var p = x * 100;
        if (p <= 0) return '0%';
        if (p < 0.01) return '<0.01%';
        if (p < 1) return p.toFixed(2) + '%';
        return p.toFixed(1) + '%';
    }

    function fmtAmount(x) {
        if (typeof x !== 'number' || !isFinite(x) || x <= 0) return '0';
        return x.toFixed(1);
    }

    function fmtMult(x) {
        if (typeof x !== 'number' || !isFinite(x)) return '0';
        return (Math.round(x * 1000) / 1000).toString();
    }

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (m) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m];
        });
    }

    // 检测 ModI18N 是否已加载：加载时界面用中文，未加载时（英文原版游戏）用英文。
    function hasModI18N() {
        try { if (window.modI18N) return true; } catch (ignore) {}
        try {
            var manager = window.modSC2DataManager;
            var loader = (manager && typeof manager.getModLoader === 'function') ? manager.getModLoader() : null;
            if (loader) {
                if (typeof loader.getModByNameOne === 'function' && loader.getModByNameOne('ModI18N')) return true;
                if (typeof loader.getModZip === 'function' && loader.getModZip('ModI18N')) return true;
            }
        } catch (ignore2) {}
        return false;
    }

    function isChinese() {
        return hasModI18N();
    }

    function L(zh, en) {
        return isChinese() ? zh : en;
    }

    function cheatsOn() {
        var v = getV();
        return !!(v && v.cheatsenabled === true);
    }

    function debugToggleOn() {
        var v = getV();
        if (!v) return false;
        var flag = v.optpregoverhauldebug;
        return (flag === undefined) ? DEFAULT_DEBUG_TOGGLE : !!flag;
    }

    function shouldShowDebug() {
        return cheatsOn() && debugToggleOn();
    }

    function pregContentOn() {
        // 注意：启动早期内容选项尚未初始化，kinkcontent_has 可能读取未定义数组而抛错。
        // 这里必须静默降级为 false，不能输出 console.error，否则会干扰启动与自动化测试。
        try {
            return (typeof setup !== 'undefined' && setup && typeof setup.kinkcontent_has === 'function')
                ? !!setup.kinkcontent_has('pregnancy') : false;
        } catch (e) {
            return false;
        }
    }

    function canonicalName(npc) {
        if (npc == null) return null;
        var v = getV();
        try {
            if (v && v.pc && typeof v.pc.equals === 'function' && v.pc.equals(npc)) return 'PC';
        } catch (ignore) {}
        if (typeof npc === 'string') {
            if (npc === 'PC') return 'PC';
            var n = null;
            try {
                if (typeof setup !== 'undefined' && setup.people && typeof setup.people.get_name === 'function') {
                    n = setup.people.get_name(npc);
                }
            } catch (ignore2) {}
            return (typeof n === 'string' && n) ? n : npc;
        }
        var n2 = null;
        try {
            if (typeof setup !== 'undefined' && setup.people && typeof setup.people.get_name === 'function') {
                n2 = setup.people.get_name(npc);
            }
        } catch (ignore3) {}
        if (typeof n2 === 'string' && n2) return n2;
        if (npc && npc.person) return String(npc.person);
        if (npc && npc.name) return String(npc.name);
        return null;
    }

    function displayName(key) {
        if (key === 'PC') return L('你', 'You');
        try {
            if (typeof setup !== 'undefined' && setup.people && typeof setup.people.get_display_name === 'function') {
                var d = setup.people.get_display_name(key);
                if (d) return String(d);
            }
        } catch (ignore) {}
        try {
            if (typeof setup !== 'undefined' && setup.people && typeof setup.people.get_name === 'function') {
                var n = setup.people.get_name(key);
                if (n) return String(n);
            }
        } catch (ignore2) {}
        return String(key == null ? '?' : key);
    }

    // 原版 setup.people.get_age(object) 直接读取 object.age，body_parts(object) 直接
    // 读取 object.body_parts，get_name(object) 读取 object.person。换日结算时若只剩
    // 名字，则用轻量代理对象携带缓存的真实年龄，避免退回原型均值。
    function bodyPartsForName(key) {
        try {
            if (typeof setup !== 'undefined' && setup && setup.people &&
                typeof setup.people.body_parts === 'function') {
                var parts = setup.people.body_parts(key);
                if (Array.isArray(parts)) return parts.slice();
            }
        } catch (ignore) {}
        return [];
    }

    function makeEntityProxy(key, st) {
        var age = (st && typeof st.cachedAge === 'number' && isFinite(st.cachedAge)) ? st.cachedAge : undefined;
        var parts = bodyPartsForName(key);
        return {
            person: key,
            name: key,
            age: age,
            body_parts: parts,
            has_part: function (part) { return parts.indexOf(part) !== -1; }
        };
    }

    function resolveEvaluationRef(npcOrName) {
        var key = canonicalName(npcOrName);
        if (!key) return npcOrName;
        if (key === 'PC') return npcOrName;
        var st = peekState(key);
        if (npcOrName && typeof npcOrName === 'object') {
            if (typeof npcOrName.age === 'number' && isFinite(npcOrName.age)) return npcOrName;
            if (st && typeof st.cachedAge === 'number' && isFinite(st.cachedAge)) return makeEntityProxy(key, st);
            return npcOrName;
        }
        if (st && typeof st.cachedAge === 'number' && isFinite(st.cachedAge)) {
            return makeEntityProxy(key, st);
        }
        return npcOrName;
    }

    function currentOpenDay(v) {
        v = v || getV();
        if (!v) return 0;
        var g = num(v.gameday, 1);
        var hour = num(v.hour, 12);
        return g - (hour < 6 ? 1 : 0);
    }

    /* ------------------------------------------------------------------ */
    /* 持久化状态（全部为纯 JSON 可序列化数据）                             */
    /* ------------------------------------------------------------------ */

    function ensureRoot() {
        var v = getV();
        if (!v) return null;
        var existing = v[ROOT_KEY];
        if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
            if (existing.version == null) existing.version = STATE_VERSION;
            if (!existing.states || typeof existing.states !== 'object' || Array.isArray(existing.states)) {
                existing.states = {};
            }
            if (typeof existing.lastSettledDay !== 'number' && existing.lastSettledDay !== null) existing.lastSettledDay = null;
            return existing;
        }
        var root = {
            version: STATE_VERSION,
            lastSettledDay: null,
            states: {},
            lastSettlement: null
        };
        if (!setStoryVar(ROOT_KEY, root)) {
            v[ROOT_KEY] = root;
        }
        return v[ROOT_KEY] || root;
    }

    function createState(v) {
        return {
            cycleKey: null,
            cycleInitDay: null,
            plannedOvulationDay: null,
            ovulatedCycleKey: null,
            ovulationDay: null,
            cycleSuppressionKey: null,
            cycleSuppressed: null,
            ovulationPastCycleKey: null,
            cachedAge: null,
            spermPool: [],
            suppressUntil: 0,
            hostileUntil: 0,
            lastEcDay: null,
            lastSettledDay: currentOpenDay(v) - 1,
            lastSettle: null
        };
    }

    function normalizeState(st) {
        if (!st || typeof st !== 'object') return st;
        if (!Array.isArray(st.spermPool)) st.spermPool = [];
        if (st.cycleKey === undefined) st.cycleKey = null;
        if (st.cycleInitDay === undefined) st.cycleInitDay = null;
        else if (st.cycleInitDay !== null &&
            (typeof st.cycleInitDay !== 'number' || !isFinite(st.cycleInitDay))) {
            st.cycleInitDay = null;
        } else if (typeof st.cycleInitDay === 'number') {
            st.cycleInitDay = Math.floor(st.cycleInitDay);
        }
        if (st.plannedOvulationDay === undefined) st.plannedOvulationDay = null;
        if (st.ovulatedCycleKey === undefined) st.ovulatedCycleKey = null;
        if (st.ovulationDay === undefined) st.ovulationDay = null;
        else if (st.ovulationDay !== null &&
            (typeof st.ovulationDay !== 'number' || !isFinite(st.ovulationDay))) {
            st.ovulationDay = null;
        } else if (typeof st.ovulationDay === 'number') {
            st.ovulationDay = Math.floor(st.ovulationDay);
        }
        if (st.cycleSuppressionKey === undefined) st.cycleSuppressionKey = null;
        if (st.cycleSuppressed === undefined) st.cycleSuppressed = null;
        if (st.ovulationPastCycleKey === undefined) st.ovulationPastCycleKey = null;
        if (st.plannedOvulationDay !== null) {
            if (typeof st.plannedOvulationDay !== 'number' || !isFinite(st.plannedOvulationDay) ||
                st.plannedOvulationDay < 1) {
                st.plannedOvulationDay = null;
            } else if (st.plannedOvulationDay > 28) {
                // 兼容旧版本遗留的 29..32 天：统一归入“本周期无排卵/推迟至周期外”。
                if (st.cycleKey !== null) st.ovulationPastCycleKey = st.cycleKey;
                st.plannedOvulationDay = null;
            }
        }
        if (st.cachedAge !== null && st.cachedAge !== undefined &&
            !(typeof st.cachedAge === 'number' && isFinite(st.cachedAge))) {
            st.cachedAge = null;
        }
        if (st.cachedAge === undefined) st.cachedAge = null;
        if (typeof st.suppressUntil !== 'number' || !isFinite(st.suppressUntil)) st.suppressUntil = 0;
        if (typeof st.hostileUntil !== 'number' || !isFinite(st.hostileUntil)) st.hostileUntil = 0;
        if (st.lastEcDay === undefined) st.lastEcDay = null;
        if (st.lastSettledDay !== null && typeof st.lastSettledDay !== 'number') st.lastSettledDay = null;
        if (st.lastSettle === undefined) st.lastSettle = null;

        var cleaned = [];
        for (var i = 0; i < st.spermPool.length; i++) {
            var e = st.spermPool[i];
            if (!e || typeof e !== 'object') continue;
            var donor = (typeof e.donor === 'string' && e.donor) ? e.donor : null;
            var count = num(e.count, 0);
            var age = num(e.ageDays, 0);
            if (!donor || count < MIN_SPERM || age < 0 || age > MAX_SPERM_AGE) continue;
            cleaned.push({
                donor: donor,
                count: count,
                ageDays: Math.floor(age),
                spermicide: !!e.spermicide
            });
        }
        st.spermPool = cleaned;
        if (st.spermPool.length > 64) trimPool(st);
        return st;
    }

    function ensureState(name) {
        var v = getV();
        if (!v) return null;
        var key = canonicalName(name);
        if (!key) return null;
        var root = ensureRoot();
        if (!root) return null;
        var st = root.states[key];
        if (!st || typeof st !== 'object' || Array.isArray(st)) {
            st = createState(v);
            root.states[key] = st;
        } else {
            normalizeState(st);
        }
        return st;
    }

    function peekState(name) {
        var v = getV();
        if (!v) return null;
        var key = canonicalName(name);
        if (!key) return null;
        var root = v[ROOT_KEY];
        if (!root || typeof root !== 'object' || !root.states || typeof root.states !== 'object') return null;
        var st = root.states[key];
        return (st && typeof st === 'object' && !Array.isArray(st)) ? st : null;
    }

    function trimPool(st) {
        while (st.spermPool.length > 64) {
            var minIdx = 0;
            for (var i = 1; i < st.spermPool.length; i++) {
                if (st.spermPool[i].count < st.spermPool[minIdx].count) minIdx = i;
            }
            st.spermPool.splice(minIdx, 1);
        }
    }

    /* ------------------------------------------------------------------ */
    /* 周期与避孕计算                                                      */
    /* ------------------------------------------------------------------ */

    function cycleAnchorFor(name, day) {
        var P = getP();
        var d = num(day, num(getV() && getV().gameday, 1));
        var start = safeCall(function () { return P.cycle_start(name); }, 1);
        if (typeof start !== 'number' || !isFinite(start)) start = 1;
        var off = (((d - start) % 28) + 28) % 28;
        return d - off;
    }

    function cycleDayFor(name, day) {
        var P = getP();
        var d = num(day, num(getV() && getV().gameday, 1));
        var c = safeCall(function () { return P.cycle_day(name, d); }, null);
        if (typeof c === 'number' && isFinite(c)) return c;
        var start = safeCall(function () { return P.cycle_start(name); }, 1);
        return ((((d - start) % 28) + 28) % 28) + 1;
    }

    function samplePlannedOvulationDay() {
        var u = rand01();
        var acc = 0;
        for (var i = 0; i < OVULATION_DIST.length; i++) {
            acc += OVULATION_DIST[i][1];
            if (u < acc) return OVULATION_DIST[i][0];
        }
        return OVULATION_DIST[OVULATION_DIST.length - 1][0];
    }

    function ensureCycleForDay(name, st, day) {
        var anchor = cycleAnchorFor(name, day);
        if (st.cycleKey !== anchor) {
            st.cycleKey = anchor;
            st.cycleInitDay = Math.floor(day);
            st.plannedOvulationDay = samplePlannedOvulationDay();
            st.ovulatedCycleKey = null;
            // 注意：此处不能清除 st.ovulationDay。
            // 若排卵被紧急避孕推迟到周期第 28 天，次日进入新周期第 1 天时
            // 仍处于 O+1 残余卵子活性窗口，必须保留排卵的绝对日期。
            // 新周期的周期状态（cycleKey / plannedOvulationDay /
            // ovulatedCycleKey / cycleSuppressionKey / ovulationPastCycleKey）
            // 仍然彼此独立地重置；旧的 ovulationDay 超过 MAX_EGG_AGE 后自然失效。
            st.cycleSuppressionKey = null;
            st.cycleSuppressed = null;
            st.ovulationPastCycleKey = null;
        } else if (typeof st.cycleInitDay !== 'number' || !isFinite(st.cycleInitDay)) {
            // 旧存档缺少 cycleInitDay：从首次进入该周期状态时开始记录。
            st.cycleInitDay = Math.floor(day);
        }
        return anchor;
    }

    // 口服避孕药 / 埋植 / IUD / NPC 长效避孕的统一拆解。
    // pSuppress：本周期抑制排卵的概率；factor：即使排卵也抑制受精/着床的系数。
    function getContraception(name, day) {
        var res = {
            methods: [],
            pSuppress: 0,
            factor: 1,
            residual: 1,
            iudDecay: false
        };
        var P = getP();
        if (!P || !name) return res;
        var key = canonicalName(name);
        var isPC = (key === 'PC');
        var ref = resolveEvaluationRef(key);
        var v = getV();
        var noSup = 1;
        var factor = 1;

        // 1) 口服避孕药
        var onPill = safeCall(function () { return P.on_birth_control(ref); }, false);
        if (onPill) {
            var missed;
            if (isPC) {
                missed = safeCall(function () { return P.pills_missed(); }, 2);
            } else {
                var compliant = safeCall(function () { return P.remembered_birth_control(ref); }, false);
                missed = compliant ? 0 : 1;
            }
            missed = num(missed, 2);
            var idx = missed <= 0 ? 0 : (missed === 1 ? 1 : 2);
            var pSup = PILL_SUPPRESS[idx];
            var f = PILL_FACTOR[idx];
            res.methods.push({ type: 'pill', missed: missed, pSuppress: pSup, factor: f });
            noSup *= (1 - pSup);
            factor *= f;
        }

        // 2) 埋植 / IUD / NPC 长效避孕
        if (isPC) {
            var implant = safeCall(function () { return P.has_implant(ref); }, false);
            if (implant) {
                res.methods.push({ type: 'implant', pSuppress: LARC_SUPPRESS, factor: LARC_FACTOR });
                noSup *= (1 - LARC_SUPPRESS);
                factor *= LARC_FACTOR;
            } else if (v && v.pc && v.pc.iud) {
                res.methods.push({ type: 'iud', pSuppress: 0, factor: IUD_FACTOR, decay: IUD_SURVIVAL });
                factor *= IUD_FACTOR;
                res.iudDecay = true;
            }
        } else {
            var hasIud = safeCall(function () { return P.has_iud(ref); }, false);
            if (hasIud) {
                res.methods.push({ type: 'larc', pSuppress: LARC_SUPPRESS, factor: LARC_FACTOR });
                noSup *= (1 - LARC_SUPPRESS);
                factor *= LARC_FACTOR;
            }
        }

        res.pSuppress = 1 - noSup;
        res.factor = factor;
        res.residual = (1 - res.pSuppress) * factor;
        return res;
    }

    function isHostileActive(name, day) {
        var st = peekState(name);
        return !!(st && typeof st.hostileUntil === 'number' && st.hostileUntil >= day);
    }

    // 给定周期的某一天，单次无套内射的期望受孕概率（对排卵日分布取期望）。
    function expectedCycleProbability(cycleDay, survival, efficiency) {
        var cday = num(cycleDay, 0);
        var surv = (typeof survival === 'number' && isFinite(survival)) ? survival : DAILY_SURVIVAL;
        var eff = (typeof efficiency === 'number' && isFinite(efficiency)) ? efficiency : 1;
        var total = 0;
        for (var i = 0; i < OVULATION_DIST.length; i++) {
            var O = OVULATION_DIST[i][0];
            var prob = OVULATION_DIST[i][1];
            var survNo = 1;
            for (var eggOffset = 0; eggOffset <= MAX_EGG_AGE; eggOffset++) {
                var eggDay = O + eggOffset;
                var age = eggDay - cday;
                if (age < 0 || age > MAX_SPERM_AGE) continue;
                var spermCount = BASE_SPERM * Math.pow(surv, age);
                if (spermCount < MIN_SPERM) continue;
                var viability = EGG_VIABILITY[eggOffset] || 0;
                survNo *= Math.exp(-K_BASE * viability * eff * spermCount);
            }
            total += prob * (1 - survNo);
        }
        return total;
    }

    function computeFertilityToday(npc, day, raw, origFertility) {
        var v = getV();
        if (!v) return 0;
        if (v.optfertility == undefined) v.optfertility = 1;
        var d = num(day, num(v.gameday, 1));
        var rw = !!raw;
        var P = getP();
        if (!P) return 0;
        var key = canonicalName(npc);
        var ref = resolveEvaluationRef(npc);
        if (!P.is_fertile(ref, rw)) return 0;

        var canGet = !!safeCall(function () { return P.can_get_pregnant(ref); }, false);
        if (!canGet) {
            if (typeof origFertility === 'function') return origFertility.call(P, npc, d, rw);
            if (safeCall(function () { return P.has_vasectomy(ref); }, false)) return 0;
            return safeCall(function () { return P.is_fertile(ref); }, 0);
        }

        var cday = cycleDayFor(key, d);
        if (rw) return expectedCycleProbability(cday, DAILY_SURVIVAL, 1);

        var ageFert = safeCall(function () { return P.is_fertile(ref); }, 0);
        if (!ageFert) return 0;
        var contra = getContraception(key, d);
        var opt = num(v.optfertility, 1);
        var eff = ageFert * opt * contra.factor;
        var survival = contra.iudDecay ? IUD_SURVIVAL : DAILY_SURVIVAL;
        var base = expectedCycleProbability(cday, survival, eff);
        var hostile = isHostileActive(key, d) ? EC_HOSTILE_FACTOR : 1;
        return (1 - contra.pSuppress) * hostile * base;
    }

    /* ------------------------------------------------------------------ */
    /* 精子注入                                                            */
    /* ------------------------------------------------------------------ */

    function ejaculationMultiplier(orgasms) {
        var n = num(orgasms, 1);
        if (n <= 1) return 1;
        if (n === 2) return 0.75;
        return 0.55;
    }

    function isSpermicideCondom(key, info) {
        if (info && typeof info === 'object') {
            if (info.spermicide === true || info.spermicidal === true ||
                info.spermicideCoating === true || info.hasSpermicide === true ||
                info['spermicide coating'] === true) {
                return true;
            }
            if (typeof info.coating === 'string' && info.coating.toLowerCase().indexOf('spermicide') !== -1) return true;
        }
        return typeof key === 'string' && key.toLowerCase().indexOf('spermicide') !== -1;
    }

    function totalSperm(pool) {
        var total = 0;
        if (!Array.isArray(pool)) return 0;
        for (var i = 0; i < pool.length; i++) {
            var c = pool[i] && pool[i].count;
            if (typeof c === 'number' && isFinite(c) && c > 0) total += c;
        }
        return total;
    }

    function addSperm(donor, receiver, options) {
        options = options || {};
        var v = getV();
        if (!v) return { injected: false, amount: 0, reason: 'no-story-vars' };
        var P = getP();
        if (!P) return { injected: false, amount: 0, reason: 'no-pregnancy-module' };
        if (!pregContentOn()) return { injected: false, amount: 0, reason: 'pregnancy-content-off' };

        var receiverName = canonicalName(receiver);
        var donorName = canonicalName(donor);
        if (!receiverName || !donorName) return { injected: false, amount: 0, reason: 'unknown-person' };

        // 遭遇中传入的 Person 实例携带真实年龄，必须直接把原对象交给原版函数评估；
        // 只有字符串名字才退回名字路径（原版此时只能读取原型年龄均值）。
        var receiverRef = (receiver && typeof receiver === 'object') ? receiver : receiverName;
        var donorRef = (donor && typeof donor === 'object') ? donor : donorName;
        var receiverAge = null;
        if (receiver && typeof receiver === 'object' &&
            typeof receiver.age === 'number' && isFinite(receiver.age)) {
            receiverAge = receiver.age;
            var existingSt = peekState(receiverName);
            if (existingSt) existingSt.cachedAge = receiverAge;
        }

        if (!safeCall(function () { return P.can_get_pregnant(receiverRef); }, false)) {
            return { injected: false, amount: 0, reason: 'receiver-cannot-get-pregnant' };
        }
        if (safeCall(function () { return P.is_pregnant(receiverRef); }, false)) {
            return { injected: false, amount: 0, reason: 'receiver-pregnant' };
        }
        var receiverFert = safeCall(function () { return P.is_fertile(receiverRef); }, 0);
        if (!receiverFert) return { injected: false, amount: 0, reason: 'receiver-infertile' };

        var donorFert = safeCall(function () { return P.is_fertile(donorRef, true); }, 0);
        if (!donorFert) return { injected: false, amount: 0, reason: 'donor-infertile' };
        if (safeCall(function () { return P.has_vasectomy(donorRef); }, false)) {
            return { injected: false, amount: 0, reason: 'donor-vasectomy' };
        }

        // 避孕套：动态读取 setup.miscitems，兼容原版 4 种与第三方 Mod。
        var condomKey = null;
        var condomBroken = false;
        if (donor && typeof donor === 'object') {
            condomBroken = !!donor.condom_broke;
            if (typeof donor.condom === 'string' && donor.condom) condomKey = donor.condom;
            if (!condomKey && typeof donor.using_condom === 'function') {
                var uc = safeCall(function () { return donor.using_condom(); }, null);
                if (typeof uc === 'string' && uc) condomKey = uc;
            }
        }
        var barrierMult = 1;
        var spermicide = false;
        var condomInfo = null;
        if (condomKey) {
            condomInfo = safeCall(function () {
                return (typeof setup !== 'undefined' && setup && setup.miscitems) ? setup.miscitems[condomKey] : null;
            }, null);
            spermicide = isSpermicideCondom(condomKey, condomInfo);
            if (!condomBroken) {
                if (condomInfo && typeof condomInfo.fertilityMultiplier === 'number' &&
                    isFinite(condomInfo.fertilityMultiplier) &&
                    condomInfo.fertilityMultiplier >= 0 && condomInfo.fertilityMultiplier <= 1) {
                    barrierMult = condomInfo.fertilityMultiplier;
                } else {
                    barrierMult = DEFAULT_CONDOM_MULT;
                }
            }
        }

        var ejacMult = 1;
        if (donor && typeof donor === 'object' && typeof donor.orgasms === 'number' && donor.orgasms > 0) {
            ejacMult = ejaculationMultiplier(donor.orgasms);
        }

        var amount = BASE_SPERM * donorFert * barrierMult * (spermicide ? SPERMICIDE_INITIAL_MULT : 1) * ejacMult;
        if (!(amount > 0)) return { injected: false, amount: 0, reason: 'zero-sperm' };
        if (amount < MIN_SPERM) return { injected: false, amount: amount, reason: 'below-threshold' };

        var st = ensureState(receiverName);
        if (!st) return { injected: false, amount: 0, reason: 'no-state' };
        if (receiverAge !== null) st.cachedAge = receiverAge;

        var merged = false;
        for (var i = 0; i < st.spermPool.length; i++) {
            var e = st.spermPool[i];
            if (e.donor === donorName && e.ageDays === 0 && !!e.spermicide === !!spermicide) {
                e.count += amount;
                merged = true;
                break;
            }
        }
        if (!merged) {
            st.spermPool.push({
                donor: donorName,
                count: amount,
                ageDays: 0,
                spermicide: !!spermicide
            });
        }
        trimPool(st);

        st.lastInjection = {
            day: num(v.gameday, 0),
            donor: donorName,
            amount: amount,
            ejaculationMultiplier: ejacMult,
            barrierMultiplier: barrierMult,
            spermicide: !!spermicide,
            condom: condomKey || null,
            condomBroken: condomBroken
        };

        return {
            injected: true,
            amount: amount,
            donor: donorName,
            receiver: receiverName,
            ejaculationMultiplier: ejacMult,
            barrierMultiplier: barrierMult,
            spermicide: !!spermicide,
            condom: condomKey || null,
            condomBroken: condomBroken,
            merged: merged
        };
    }

    /* ------------------------------------------------------------------ */
    /* 每日换日结算                                                        */
    /* ------------------------------------------------------------------ */

    function safeCanGetPregnant(name) {
        var P = getP();
        if (!P) return false;
        // 启动早期人物数据库可能尚未生成，这里必须静默探测。
        var ref = resolveEvaluationRef(name);
        try { return !!P.can_get_pregnant(ref); } catch (e) { return false; }
    }

    function safeIsPregnant(name) {
        var P = getP();
        if (!P) return false;
        var ref = resolveEvaluationRef(name);
        try { return !!P.is_pregnant(ref); } catch (e) { return false; }
    }

    function pickWeightedDonor(pool) {
        if (!Array.isArray(pool) || pool.length === 0) return null;
        var weights = {};
        var order = [];
        for (var i = 0; i < pool.length; i++) {
            var e = pool[i];
            if (!e || !e.donor || !(e.count > 0)) continue;
            if (!Object.prototype.hasOwnProperty.call(weights, e.donor)) {
                weights[e.donor] = 0;
                order.push(e.donor);
            }
            weights[e.donor] += e.count;
        }
        if (!order.length) return null;
        var total = 0;
        for (var j = 0; j < order.length; j++) total += weights[order[j]];
        if (!(total > 0)) return order[0];
        var target = rand01() * total;
        var acc = 0;
        for (var k = 0; k < order.length; k++) {
            acc += weights[order[k]];
            if (target < acc) return order[k];
        }
        return order[order.length - 1];
    }

    function isOvulationSuppressed(name, st, anchor, contra, day) {
        if (typeof st.suppressUntil === 'number' && st.suppressUntil >= day) {
            return { suppressed: true, reason: 'ec' };
        }
        if (st.cycleSuppressionKey === anchor && typeof st.cycleSuppressed === 'boolean') {
            return { suppressed: st.cycleSuppressed, reason: st.cycleSuppressed ? 'contraception' : '' };
        }
        var p = contra && typeof contra.pSuppress === 'number' ? contra.pSuppress : 0;
        var suppressed;
        if (p <= 0) suppressed = false;
        else if (p >= 1) suppressed = true;
        else suppressed = rand01() < p;
        st.cycleSuppressionKey = anchor;
        st.cycleSuppressed = suppressed;
        return { suppressed: suppressed, reason: suppressed ? 'contraception' : '' };
    }

    // 周期中途才建档（未预跟踪 NPC / 中途建档 / override_cycle_start /
    // long-gap 后的 PC）时，计划排卵日可能已早于建档日。该日没有被逐日结算过，
    // 因此在首次消费时补做一次排卵判定，避免丢失 O / O+1 受精机会或把历史
    // 排卵日误当成未来事件。只在 ovDay < cycleInitDay 时触发，不影响
    // setPlanned 等先 prepareCycle 再覆写计划日的正常路径。
    function materializePastOvulationIfMissed(name, st, anchor, day) {
        if (!st || st.cycleKey !== anchor) return false;
        if (st.ovulatedCycleKey === anchor || st.ovulationPastCycleKey === anchor) return false;
        if (st.cycleSuppressionKey === anchor && typeof st.cycleSuppressed === 'boolean') return false;
        if (typeof st.plannedOvulationDay !== 'number' || !isFinite(st.plannedOvulationDay)) return false;
        var ovDay = anchor + st.plannedOvulationDay - 1;
        if (!(ovDay < day)) return false;
        if (!(typeof st.cycleInitDay === 'number' && isFinite(st.cycleInitDay) &&
            ovDay < st.cycleInitDay)) {
            return false;
        }
        var contra = getContraception(name, ovDay);
        var supp = isOvulationSuppressed(name, st, anchor, contra, ovDay);
        if (supp.suppressed) {
            // 将抑制锁入本周期；EC 抑制分支不会由 isOvulationSuppressed 写缓存。
            st.cycleSuppressionKey = anchor;
            st.cycleSuppressed = true;
            return false;
        }
        st.ovulatedCycleKey = anchor;
        st.ovulationDay = Math.floor(ovDay);
        return true;
    }

    function decaySpermPool(name, st, day) {
        var contra = getContraception(name, day);
        var survival = contra.iudDecay ? IUD_SURVIVAL : DAILY_SURVIVAL;
        if (typeof st.hostileUntil === 'number' && st.hostileUntil >= day) survival *= EC_HOSTILE_FACTOR;
        var kept = [];
        for (var i = 0; i < st.spermPool.length; i++) {
            var e = st.spermPool[i];
            var s = survival * (e.spermicide ? SPERMICIDE_DECAY_MULT : 1);
            e.count = e.count * s;
            e.ageDays = (e.ageDays || 0) + 1;
            if (e.ageDays <= MAX_SPERM_AGE && e.count >= MIN_SPERM) kept.push(e);
        }
        st.spermPool = kept;
    }

    function callInitiatePregnancy(donorName, receiverName) {
        var v = getV();
        var P = getP();
        if (!v || !P) return null;
        var receiverArg = (receiverName === 'PC') ? v.pc : receiverName;
        var donorArg = (donorName === 'PC') ? 'PC' : donorName;
        return P.initiate_pregnancy(donorArg, receiverArg);
    }

    function settleOneDay(name, st, day, v) {
        var settle = {
            day: day,
            cycleDay: null,
            plannedOvulationDay: st.plannedOvulationDay,
            ovulation: false,
            eggActive: false,
            eggAge: null,
            eggViability: 0,
            suppressed: false,
            suppressedReason: null,
            pregnant: false,
            probability: 0,
            spermTotalBefore: totalSperm(st.spermPool),
            spermTotalAfter: null,
            conceived: false,
            donor: null,
            note: '',
            skipped: false
        };

        if (safeIsPregnant(name)) {
            settle.pregnant = true;
            settle.note = 'already-pregnant';
            settle.spermTotalAfter = totalSperm(st.spermPool);
            st.lastSettle = settle;
            return settle;
        }

        var anchor = ensureCycleForDay(name, st, day);
        var cday = cycleDayFor(name, day);
        settle.cycleDay = cday;
        settle.plannedOvulationDay = st.plannedOvulationDay;
        materializePastOvulationIfMissed(name, st, anchor, day);

        var alreadyOvulated = (st.ovulatedCycleKey === anchor);
        var deferredPast = (st.ovulationPastCycleKey === anchor);
        var eggActive = false;
        var eggAge = null;
        var eggViability = 0;
        if (!alreadyOvulated && !deferredPast && st.plannedOvulationDay === cday) {
            var contra = getContraception(name, day);
            var supp = isOvulationSuppressed(name, st, anchor, contra, day);
            if (supp.suppressed) {
                settle.suppressed = true;
                settle.suppressedReason = supp.reason;
                settle.note = (supp.reason === 'ec') ? 'suppressed-ec' : 'suppressed-contraception';
            } else {
                st.ovulatedCycleKey = anchor;
                st.ovulationDay = day;
                eggActive = true;
                eggAge = 0;
                eggViability = EGG_VIABILITY[0];
                settle.ovulation = true;
            }
        }
        if (!eggActive && typeof st.ovulationDay === 'number' && isFinite(st.ovulationDay) &&
            day > st.ovulationDay && (day - st.ovulationDay) <= MAX_EGG_AGE) {
            // 排卵次日（O+1）：不再重新掷排卵抑制，仅以残余卵子活性受精。
            eggActive = true;
            eggAge = Math.floor(day - st.ovulationDay);
            eggViability = EGG_VIABILITY[eggAge] || 0;
        }
        settle.eggActive = eggActive;
        settle.eggAge = eggAge;
        settle.eggViability = eggViability;

        if (eggActive && st.spermPool.length > 0) {
            var total = totalSperm(st.spermPool);
            if (total > 0) {
                var P = getP();
                var evalRef = resolveEvaluationRef(name);
                var ageFert = safeCall(function () { return P.is_fertile(evalRef); }, 0);
                var opt = num(v.optfertility, 1);
                var contra2 = getContraception(name, day);
                var hostile = (typeof st.hostileUntil === 'number' && st.hostileUntil >= day);
                var kEff = K_BASE * eggViability * ageFert * opt * contra2.factor *
                    (hostile ? EC_HOSTILE_FACTOR : 1);
                var prob = (kEff > 0) ? (1 - Math.exp(-kEff * total)) : 0;
                settle.probability = prob;
                if (prob > 0 && rand01() < prob) {
                    var winner = pickWeightedDonor(st.spermPool);
                    if (winner) {
                        var initiated = false;
                        try {
                            callInitiatePregnancy(winner, name);
                            initiated = true;
                        } catch (e) {
                            logError(e);
                        }
                        if (initiated) {
                            st.spermPool = [];
                            settle.conceived = true;
                            settle.donor = winner;
                            settle.note = 'conceived';
                            settle.spermTotalAfter = 0;
                            st.lastSettle = settle;
                            return settle;
                        }
                    }
                }
            }
        }

        decaySpermPool(name, st, day);
        settle.spermTotalAfter = totalSperm(st.spermPool);
        if (!settle.note && deferredPast) settle.note = 'deferred-past-cycle';
        if (!settle.note && st.spermPool.length === 0 && settle.spermTotalBefore > 0) {
            settle.note = 'sperm-expired';
        }
        st.lastSettle = settle;
        return settle;
    }

    function settleEntity(name, st, targetDay, v) {
        if (typeof st.lastSettledDay !== 'number') st.lastSettledDay = targetDay - 1;
        var gap = targetDay - st.lastSettledDay;
        if (gap <= 0) return;

        if (gap > MAX_SETTLE_DAYS) {
            st.spermPool = [];
            st.cycleKey = null;
            st.plannedOvulationDay = null;
            st.ovulatedCycleKey = null;
            st.ovulationDay = null;
            st.cycleSuppressionKey = null;
            st.cycleSuppressed = null;
            st.ovulationPastCycleKey = null;
            st.cycleInitDay = null;
            st.lastSettledDay = targetDay;
            st.lastSettle = {
                day: targetDay,
                skipped: true,
                note: 'long-gap',
                cycleDay: null,
                plannedOvulationDay: null,
                ovulation: false,
                eggActive: false,
                eggAge: null,
                eggViability: 0,
                suppressed: false,
                suppressedReason: null,
                pregnant: safeIsPregnant(name),
                probability: 0,
                spermTotalBefore: 0,
                spermTotalAfter: 0,
                conceived: false,
                donor: null
            };
            return;
        }

        for (var day = st.lastSettledDay + 1; day <= targetDay; day++) {
            settleOneDay(name, st, day, v);
            st.lastSettledDay = day;
            if (safeIsPregnant(name)) {
                st.lastSettledDay = targetDay;
                break;
            }
        }
    }

    function shouldPruneState(key, st, targetDay) {
        if (key === 'PC') return !safeCanGetPregnant('PC');
        if (safeIsPregnant(key)) return true;
        if (Array.isArray(st.spermPool) && st.spermPool.length > 0) return false;
        // 刚排卵（O 日）：即使精子池为空也保留状态，供次日 O+1 残余卵子受精使用。
        if (typeof st.ovulationDay === 'number' && st.ovulationDay <= targetDay &&
            targetDay - st.ovulationDay < MAX_EGG_AGE) {
            return false;
        }
        if (typeof st.suppressUntil === 'number' && st.suppressUntil > targetDay) return false;
        if (typeof st.hostileUntil === 'number' && st.hostileUntil > targetDay) return false;
        return true;
    }

    function runDailySettlement() {
        var v = getV();
        if (!v || !pregContentOn()) return;
        if (!getP()) return;
        if (typeof v.gameday !== 'number') return;
        var targetDay = v.gameday - 1;
        var root = ensureRoot();
        if (!root) return;

        // 主角若可受孕，始终维护其状态（即使当前没有精子）。
        if (safeCanGetPregnant('PC')) {
            var hadPc = !!root.states['PC'];
            var pcState = ensureState('PC');
            if (pcState && !hadPc) pcState.lastSettledDay = targetDay - 1;
        }

        // 仅遍历 states 中的活跃对象，绝不遍历 V.people 全部 NPC。
        var keys = Object.keys(root.states);
        for (var i = 0; i < keys.length; i++) {
            var key = keys[i];
            var st = root.states[key];
            if (!st || typeof st !== 'object') {
                delete root.states[key];
                continue;
            }
            normalizeState(st);
            if (!safeCanGetPregnant(key)) {
                if (key !== 'PC') delete root.states[key];
                continue;
            }
            try {
                settleEntity(key, st, targetDay, v);
            } catch (e) {
                logError(e);
            }
            try {
                if (shouldPruneState(key, st, targetDay)) delete root.states[key];
            } catch (e2) {
                logError(e2);
            }
        }

        root.lastSettledDay = targetDay;
        root.lastSettlement = {
            day: targetDay,
            active: Object.keys(root.states).length,
            at: Date.now()
        };
    }

    /* ------------------------------------------------------------------ */
    /* 周期重置 / 紧急避孕同步                                             */
    /* ------------------------------------------------------------------ */

    function resetCycleState(npc) {
        var v = getV();
        if (!v) return;
        var key = canonicalName(npc);
        if (!key) return;
        var root = ensureRoot();
        if (!root) return;
        var st = root.states[key];
        if (!st || typeof st !== 'object') return;
        normalizeState(st);
        st.cycleKey = null;
        st.plannedOvulationDay = null;
        st.ovulatedCycleKey = null;
        st.ovulationDay = null;
        st.cycleSuppressionKey = null;
        st.cycleSuppressed = null;
        st.ovulationPastCycleKey = null;
        st.cycleInitDay = null;
        st.spermPool = [];
        st.suppressUntil = 0;
        st.hostileUntil = 0;
        st.lastEcDay = null;
        st.lastSettledDay = currentOpenDay(v) - 1;
    }

    function applyEmergencyContraception(npc) {
        var v = getV();
        if (!v) return null;
        var P = getP();
        if (!P) return null;
        var name = canonicalName(npc);
        if (!name) return null;
        if (!safeCanGetPregnant(name)) return null;
        var recordDay = num(v.gameday, 1);
        // 状态模拟统一对齐“当前开放日”：凌晨 00:00-05:59 时 V.gameday 已跨日，
        // 但当天尚未换日结算，必须使用 currentOpenDay(v) 才能与服务端结算一致。
        var openDay = currentOpenDay(v);

        // 原版 lastmorningafterpill 记录保持不变；这里仅在原版未写入时兜底。
        var last = safeCall(function () { return P.last_morning_after_pill(name); }, 0);
        if (!last) {
            try {
                if (name === 'PC') v.lastmorningafterpill = recordDay;
                else setup.people.get_person(name).lastmorningafterpill = recordDay;
            } catch (ignore) {}
        }

        // 3 天内已受孕：原版 take_morning_after_pill 会 remove_pregnancy；
        // 若此处仍处于怀孕状态（例如已超过 3 天），不再安排新的周期延迟。
        if (safeIsPregnant(name)) {
            return { pregnant: true, removed: false };
        }

        var st = ensureState(name);
        if (!st) return null;

        // 3 天不利环境（含服药当天）：openDay .. openDay + 2
        var hostileUntil = openDay + (EC_HOSTILE_DAYS - 1);
        st.hostileUntil = Math.max(num(st.hostileUntil, 0), hostileUntil);

        var anchor = ensureCycleForDay(name, st, openDay);
        materializePastOvulationIfMissed(name, st, anchor, openDay);
        var alreadyOvulated = (st.ovulatedCycleKey === anchor);
        var cycleSuppressed = (st.cycleSuppressionKey === anchor && st.cycleSuppressed === true);
        var pastCycle = (st.ovulationPastCycleKey === anchor);
        var plannedOvDay = (typeof st.plannedOvulationDay === 'number' && isFinite(st.plannedOvulationDay))
            ? anchor + st.plannedOvulationDay - 1 : null;
        var plannedPast = plannedOvDay !== null && plannedOvDay < openDay;
        var info = {
            hostileUntil: st.hostileUntil,
            delayed: false,
            delay: 0,
            suppressUntil: num(st.suppressUntil, 0),
            alreadyOvulated: alreadyOvulated,
            cycleSuppressed: cycleSuppressed,
            pastCycle: pastCycle,
            openDay: openDay,
            plannedOvulationDay: st.plannedOvulationDay
        };

        if (!alreadyOvulated) {
            var sameDay = (st.lastEcDay === openDay);
            if (!sameDay && !pastCycle && !cycleSuppressed && !plannedPast) {
                var delay = rand01() < 0.5 ? 4 : 5;
                var planned = num(st.plannedOvulationDay, cycleDayFor(name, openDay));
                var newPlanned = planned + delay;
                // 抑制窗为闭区间 [openDay, openDay + 3] 共 4 天；
                // 推迟后的目标排卵绝对日期必须严格晚于 suppressUntil。
                var suppressUntil = Math.max(num(st.suppressUntil, 0), openDay + (EC_SUPPRESS_DAYS - 1));
                st.suppressUntil = suppressUntil;
                var minPlanned = suppressUntil - anchor + 2; // anchor + planned - 1 >= suppressUntil + 1
                if (newPlanned < minPlanned) newPlanned = minPlanned;

                if (newPlanned > 28) {
                    // 推迟超出本周期：标记本周期无排卵，避免出现“第 29..32 天”。
                    st.ovulationPastCycleKey = anchor;
                    st.plannedOvulationDay = null;
                    info.pastCycle = true;
                } else {
                    st.plannedOvulationDay = newPlanned;
                    st.ovulationPastCycleKey = null;
                }
                st.lastEcDay = openDay;
                info.delayed = true;
                info.delay = delay;
            } else {
                // 同日重复服药、本周期已抑制或计划排卵日已过去：
                // 只维持/延长抑制窗，绝不把历史排卵日复活推迟到未来。
                st.suppressUntil = Math.max(num(st.suppressUntil, 0), openDay + (EC_SUPPRESS_DAYS - 1));
                if (pastCycle) info.pastCycle = true;
            }
            info.suppressUntil = st.suppressUntil;
            info.plannedOvulationDay = st.plannedOvulationDay;
        }
        return info;
    }

    /* ------------------------------------------------------------------ */
    /* 包装原版函数                                                        */
    /* ------------------------------------------------------------------ */

    function mark(fn, tag) {
        try { fn.__cotPregOverhaul = tag || true; } catch (ignore) {}
        return fn;
    }

    function installWraps() {
        var P = getP();
        if (!P) return false;
        if (P.__cotPregOverhaulWrapped) return true;
        if (typeof P.inseminated !== 'function' || typeof P.will_become_pregnant !== 'function') return false;

        S.orig = {
            will: P.will_become_pregnant,
            inseminated: P.inseminated,
            simulate: P.simulate_npc_sex,
            daily: P.daily_tick,
            remove: P.remove_pregnancy,
            reset: P.reset_cycle,
            override: P.override_cycle_start,
            takeMorning: P.take_morning_after_pill,
            fertility: P.fertility_today,
            lastMorning: P.last_morning_after_pill
        };

        if (typeof S.orig.override === 'function') {
            P.override_cycle_start = mark(function (npc, startday) {
                var ret = S.orig.override.apply(this, arguments);
                try { resetCycleState(npc); } catch (e) { logError(e); }
                return ret;
            }, 'override_cycle_start');
        }
        if (typeof S.orig.reset === 'function') {
            P.reset_cycle = mark(function (npc) {
                var ret = S.orig.reset.apply(this, arguments);
                try { resetCycleState(npc); } catch (e) { logError(e); }
                return ret;
            }, 'reset_cycle');
        }
        if (typeof S.orig.remove === 'function') {
            P.remove_pregnancy = mark(function (npc) {
                var ret = S.orig.remove.apply(this, arguments);
                try { resetCycleState(npc); } catch (e) { logError(e); }
                return ret;
            }, 'remove_pregnancy');
        }
        if (typeof S.orig.takeMorning === 'function') {
            P.take_morning_after_pill = mark(function (npc) {
                var ret = S.orig.takeMorning.apply(this, arguments);
                try { applyEmergencyContraception(npc); } catch (e) { logError(e); }
                return ret;
            }, 'take_morning_after_pill');
        }

        // 即时判定关闭：直接调用恒返回 false，受孕由每日排卵结算接管。
        P.will_become_pregnant = mark(function (donor, receiver) {
            return false;
        }, 'will_become_pregnant');

        P.inseminated = mark(function (donor, receiver) {
            try {
                addSperm(donor, receiver, { source: 'inseminated' });
            } catch (e) {
                logError(e);
            }
            return undefined;
        }, 'inseminated');

        P.simulate_npc_sex = mark(function (npc1, npc2) {
            try {
                var PN = this;
                var donor, receiver;
                if (PN.can_get_pregnant(npc1) && !PN.can_get_pregnant(npc2)) {
                    donor = npc2; receiver = npc1;
                } else if (PN.can_get_pregnant(npc2) && !PN.can_get_pregnant(npc1)) {
                    donor = npc1; receiver = npc2;
                } else if (PN.mpreg && setup.people.has_part(npc1, 'penis') && PN.can_get_pregnant(npc2)) {
                    donor = npc1; receiver = npc2;
                } else {
                    return;
                }

                if (!PN.is_fertile(donor) || !PN.is_fertile(receiver)) return;

                var trying = PN.wants_pregnancy(donor, receiver) && PN.wants_pregnancy(receiver, donor);
                if (!trying) {
                    var condomchance = (PN.carries_condom(donor) || PN.carries_condom(receiver)) ? 0.95 : 0.8;
                    var condom = rand01() < condomchance;
                    if (condom && rand01() > 0.02) return;
                    else if (!condom && rand01() > 0.2) return;
                }

                PN.register_creampie_given(donor, receiver);
                PN.register_creampie_taken(receiver, donor);
                addSperm(donor, receiver, { source: 'simulate_npc_sex', simulated: true });
            } catch (e) {
                logError(e);
            }
            return undefined;
        }, 'simulate_npc_sex');

        P.daily_tick = mark(function () {
            var ret;
            try {
                if (S.orig && typeof S.orig.daily === 'function') ret = S.orig.daily.apply(this, arguments);
            } catch (e) {
                logError(e);
            }
            try { runDailySettlement(); } catch (e2) { logError(e2); }
            return ret;
        }, 'daily_tick');

        P.fertility_today = mark(function (npc, day, raw) {
            try {
                return computeFertilityToday(npc, day, !!raw, S.orig && S.orig.fertility);
            } catch (e) {
                logError(e);
                try {
                    if (S.orig && typeof S.orig.fertility === 'function') {
                        return S.orig.fertility.call(this, npc, day, raw);
                    }
                } catch (e2) {
                    logError(e2);
                }
                return 0;
            }
        }, 'fertility_today');

        P.__cotPregOverhaulWrapped = true;
        return true;
    }

    /* ------------------------------------------------------------------ */
    /* 可观测性：作弊状态卡片                                              */
    /* ------------------------------------------------------------------ */

    function groupPoolByDonor(pool) {
        var map = {};
        var order = [];
        if (!Array.isArray(pool)) return [];
        for (var i = 0; i < pool.length; i++) {
            var e = pool[i];
            if (!e || !e.donor || !(e.count > 0)) continue;
            if (!Object.prototype.hasOwnProperty.call(map, e.donor)) {
                map[e.donor] = { donor: e.donor, total: 0, ages: [], spermicide: false };
                order.push(e.donor);
            }
            map[e.donor].total += e.count;
            map[e.donor].ages.push(num(e.ageDays, 0));
            map[e.donor].spermicide = map[e.donor].spermicide || !!e.spermicide;
        }
        var out = [];
        for (var j = 0; j < order.length; j++) out.push(map[order[j]]);
        return out;
    }

    function describeContraceptionMethod(m) {
        if (!m || !m.type) return '';
        if (m.type === 'pill') {
            if (m.missed >= 2) {
                return L('口服避孕药（漏服 ' + numDisplay(m.missed) + ' 天，已失效）',
                    'Oral contraceptive (missed ' + numDisplay(m.missed) + ' day(s), ineffective)');
            }
            return L('口服避孕药（漏服 ' + numDisplay(m.missed) + ' 天；排卵抑制 ' + fmtPct(m.pSuppress) + '，黏液系数 ×' + numFixed(m.factor, 3) + '）',
                'Oral contraceptive (missed ' + numDisplay(m.missed) + ' day(s); ovulation suppression ' + fmtPct(m.pSuppress) + ', mucus factor ×' + numFixed(m.factor, 3) + ')');
        }
        if (m.type === 'implant') {
            return L('皮下埋植（排卵抑制 99.5%，黏液系数 ×0.10）',
                'Subdermal implant (ovulation suppression 99.5%, mucus factor ×0.10)');
        }
        if (m.type === 'iud') {
            return L('宫内节育器（不抑制排卵；精子每日存活率 ×0.25，受精系数 ×0.002）',
                'IUD (does not suppress ovulation; daily sperm survival ×0.25, fertilization factor ×0.002)');
        }
        if (m.type === 'larc') {
            return L('长效避孕（IUD/埋植；排卵抑制 99.5%，黏液系数 ×0.10）',
                'Long-acting contraception (IUD/implant; ovulation suppression 99.5%, mucus factor ×0.10)');
        }
        return '';
    }

    function describeLastSettle(s) {
        if (!s || typeof s !== 'object') return '';
        var parts = [];
        parts.push(L('第 ', 'Day ') + numDisplay(s.day) + L(' 天：', ': '));
        if (s.skipped) {
            parts.push(L('长时间跳过，已清空精子池', 'long gap skipped; sperm pool cleared'));
            return L('上次换日结算：', 'Last day-change settlement: ') + parts.join(L(' · ', ' · '));
        }
        if (s.pregnant) parts.push(L('已怀孕，跳过', 'already pregnant, skipped'));
        if (s.cycleDay != null) parts.push(L('周期第 ', 'cycle day ') + numDisplay(s.cycleDay) + L(' 天', ''));
        if (s.plannedOvulationDay != null && s.plannedOvulationDay >= 1 && s.plannedOvulationDay <= 28) {
            parts.push(L('计划排卵第 ', 'planned ovulation day ') + numDisplay(s.plannedOvulationDay) + L(' 天', ''));
        }
        if (s.suppressed) {
            parts.push(s.suppressedReason === 'ec'
                ? L('排卵被紧急避孕抑制', 'ovulation suppressed by emergency contraception')
                : L('排卵被常规避孕抑制', 'ovulation suppressed by contraception'));
        } else if (s.ovulation) {
            parts.push(L('已排卵', 'ovulated'));
        } else if (!s.pregnant) {
            if (s.eggActive && typeof s.eggAge === 'number' && s.eggAge > 0) {
                parts.push(L('卵子残余活性（排卵后第 ' + numDisplay(s.eggAge) + ' 天）',
                    'residual egg viability (' + numDisplay(s.eggAge) +
                    ' day' + (s.eggAge === 1 ? '' : 's') + ' post-ovulation)'));
            } else if (s.note === 'deferred-past-cycle') {
                parts.push(L('本周期无排卵（推迟至周期外）',
                    'no ovulation this cycle (deferred beyond cycle)'));
            } else {
                parts.push(L('未排卵', 'no ovulation'));
            }
        }
        if (s.probability > 0) parts.push(L('受精概率 ', 'conception chance ') + fmtPct(s.probability));
        if (s.conceived) {
            parts.push(L('结果：受孕（供体 ', 'result: conceived (donor ') + esc(displayName(s.donor)) + L('）', ')'));
        } else if (s.spermTotalBefore > 0 && !s.pregnant) {
            parts.push(L('结果：未受孕', 'result: not conceived'));
        }
        if (s.spermTotalBefore != null && s.spermTotalAfter != null) {
            parts.push(L('精子池 ', 'sperm pool ') + fmtAmount(s.spermTotalBefore) + ' → ' + fmtAmount(s.spermTotalAfter));
        }
        return L('上次换日结算：', 'Last day-change settlement: ') + parts.join(L(' · ', ' · '));
    }

    function buildPanelHtml(target, isNpc) {
        if (!shouldShowDebug()) return '';
        var v = getV();
        if (!v) return '';
        var P = getP();
        if (!P) return '';
        var key = canonicalName(target);
        if (!key) return '';

        var title = isNpc
            ? (L('生理状态 · ', 'Physiology · ') + esc(displayName(key)))
            : L('生理状态', 'Physiology');
        var rows = [];

        if (!pregContentOn()) {
            rows.push(L('怀孕内容已在「内容选项」中关闭；生理模拟当前暂停。',
                'Pregnancy content is disabled in Content Options; simulation is paused.'));
        } else {
            var canGet = safeCanGetPregnant(key);
            var canGive = safeCall(function () { return P.can_get_someone_pregnant(key); }, false);
            if (!canGet && !canGive) {
                rows.push(L('该角色没有可让自己或他人怀孕的生理条件。',
                    'This character has no anatomy that could cause a pregnancy.'));
            }
            if (canGive && !canGet) {
                var donorF = safeCall(function () { return P.is_fertile(key); }, 0);
                var vas = safeCall(function () { return P.has_vasectomy(key); }, false);
                rows.push(L('供体：生育因子 <b>', 'Donor: fertility factor <b>') + esc(fmtMult(donorF)) + '</b> · ' +
                    (vas ? L('已做输精管结扎（精子量 = 0）', 'vasectomy (sperm count = 0)') : L('未结扎', 'no vasectomy')));
            }
            if (canGet) {
                // 凌晨 00:00-05:59 时 V.gameday 已跨日但当天尚未结算，
                // 面板所有周期/排卵/避孕窗口展示统一对齐当前开放日。
                var openDay = currentOpenDay(v);
                var cyc = safeCall(function () { return P.cycle_day(key, openDay); }, 0);
                var fert = safeCall(function () { return P.fertility_today(key, openDay, false); }, 0);
                rows.push(L('周期第 <b>', 'Cycle day <b>') + numDisplay(cyc) +
                    L('</b> / 28 天 · 模型期望单次受孕率 <b>', '</b> / 28 · model expected chance per insemination <b>') +
                    fmtPct(fert) + '</b>');

                var st = peekState(key);
                var anchor = cycleAnchorFor(key, openDay);
                if (st) {
                    if (safeIsPregnant(key)) {
                        var info = safeCall(function () { return P.get_pregnancy_info(key); }, null);
                        var days = (info && typeof info.days === 'number') ? info.days : 0;
                        var donorText = (info && info.donor)
                            ? L(' · 供体：', ' · donor: ') + esc(info.donor === 'PC' ? L('你', 'You') : info.donor)
                            : '';
                        rows.push(L('已怀孕：第 <b>', 'Pregnant: day <b>') + numDisplay(days) + L('</b> 天', '</b>') + donorText);
                    }

                    var ovText = L('待结算', 'pending settlement');
                    var eggAgeNow = (typeof st.ovulationDay === 'number' && isFinite(st.ovulationDay))
                        ? openDay - st.ovulationDay : null;
                    var residualEgg = !safeIsPregnant(key) && eggAgeNow !== null &&
                        eggAgeNow > 0 && eggAgeNow <= MAX_EGG_AGE;
                    if (residualEgg) {
                        ovText = L('已于第 ' + numDisplay(st.ovulationDay) + ' 天排卵；卵子残余活性（排卵后第 ' +
                            numDisplay(eggAgeNow) + ' 天，活性 ×' + fmtMult(EGG_VIABILITY[eggAgeNow]) + '）',
                            'ovulated on day ' + numDisplay(st.ovulationDay) +
                            '; residual egg viability (' + numDisplay(eggAgeNow) +
                            ' day' + (eggAgeNow === 1 ? '' : 's') + ' post-ovulation, viability ×' +
                            fmtMult(EGG_VIABILITY[eggAgeNow]) + ')');
                    } else if (st.cycleKey === anchor) {
                        if (st.ovulatedCycleKey === anchor) {
                            ovText = L('已排卵（第 ' + numDisplay(st.ovulationDay) + ' 天）',
                                'ovulated (day ' + numDisplay(st.ovulationDay) + ')');
                        } else if (st.ovulationPastCycleKey === anchor ||
                            (typeof st.plannedOvulationDay === 'number' && st.plannedOvulationDay > 28)) {
                            ovText = L('本周期无排卵（紧急避孕推迟至周期外）',
                                'no ovulation this cycle (EC deferred beyond this cycle)');
                        } else if (st.cycleSuppressionKey === anchor && st.cycleSuppressed) {
                            ovText = L('本周期排卵已抑制', 'ovulation suppressed this cycle');
                        } else if (st.plannedOvulationDay != null &&
                            st.plannedOvulationDay >= 1 && st.plannedOvulationDay <= 28) {
                            var plannedAbs = anchor + st.plannedOvulationDay - 1;
                            if (plannedAbs < openDay) {
                                // 只读展示：不在此处掷骰或改状态，避免面板渲染副作用。
                                ovText = L('计划排卵日（第 ' + numDisplay(st.plannedOvulationDay) +
                                    ' 天）已过，待换日结算',
                                    'planned ovulation day (day ' + numDisplay(st.plannedOvulationDay) +
                                    ') has passed; pending settlement');
                            } else {
                                ovText = L('尚未排卵（计划第 ' + numDisplay(st.plannedOvulationDay) + ' 天）',
                                    'not yet ovulated (planned day ' + numDisplay(st.plannedOvulationDay) + ')');
                            }
                        }
                    }
                    rows.push(L('排卵状态：', 'Ovulation: ') + ovText);

                    var total = totalSperm(st.spermPool);
                    rows.push(L('活跃精子池：<b>', 'Active sperm pool: <b>') + fmtAmount(total) +
                        L('</b>（百万有效）', '</b> (million effective)'));
                    var groups = groupPoolByDonor(st.spermPool);
                    for (var gi = 0; gi < groups.length; gi++) {
                        var g = groups[gi];
                        var ageText = L('天龄 ', 'age ') + g.ages.join('/');
                        rows.push('<div class="cot-pregov-subrow">' + esc(displayName(g.donor)) +
                            L('：<b>', ': <b>') + fmtAmount(g.total) + L('</b> 有效 · ', '</b> effective · ') +
                            esc(ageText) + (g.spermicide ? L(' · 含杀精剂', ' · spermicide') : '') + '</div>');
                    }

                    var contra = getContraception(key, openDay);
                    var cList = [];
                    for (var mi = 0; mi < contra.methods.length; mi++) {
                        var desc = describeContraceptionMethod(contra.methods[mi]);
                        if (desc) cList.push(desc);
                    }
                    if (st.suppressUntil && st.suppressUntil >= openDay) {
                        cList.push(L('紧急避孕：排卵抑制至第 ' + numDisplay(st.suppressUntil) + ' 天',
                            'Emergency contraception: ovulation suppressed through day ' + numDisplay(st.suppressUntil)));
                    }
                    if (st.hostileUntil && st.hostileUntil >= openDay) {
                        cList.push(L('紧急避孕：不利环境至第 ' + numDisplay(st.hostileUntil) + ' 天（×0.20）',
                            'Emergency contraception: hostile environment through day ' + numDisplay(st.hostileUntil) + ' (×0.20)'));
                    }
                    rows.push(L('生效避孕：', 'Active contraception: ') +
                        (cList.length ? cList.join(L('；', '; ')) : L('无', 'None')));

                    if (st.lastSettle) rows.push(describeLastSettle(st.lastSettle));
                } else {
                    rows.push(L('尚无活跃模拟记录（首次换日结算后生成）。',
                        'No active simulation record yet (created after the first day-change settlement).'));
                }
            }
        }

        var html = '<div class="cot-pregov-panel' + (isNpc ? ' cot-pregov-npc-panel' : '') + '" id="' +
            (isNpc ? 'cot-pregov-npc-panel' : 'cot-pregov-panel') + '">';
        html += '<div class="cot-pregov-title">' + title +
            ' <span class="cot-pregov-badge">' + L('作弊', 'Cheat') + '</span></div>';
        for (var ri = 0; ri < rows.length; ri++) {
            html += '<div class="cot-pregov-row">' + rows[ri] + '</div>';
        }
        html += '<div class="cot-pregov-hint">' +
            L('仅作弊模式可见；展示本 Mod 的模拟状态，可能剧透隐藏的生理信息。',
                "Visible only in cheat mode; shows this mod's simulated state and may spoil hidden physiological info.") +
            '</div></div>';
        return html;
    }

    function buildCharacterPanelHtml() {
        return buildPanelHtml('PC', false);
    }

    function buildNpcPanelHtml(npc) {
        var key = canonicalName(npc);
        if (!key || key === 'PC') return '';
        return buildPanelHtml(key, true);
    }

    /* ------------------------------------------------------------------ */
    /* DOM 注入：人物面板 / NPC 面板 / 作弊选项                            */
    /* ------------------------------------------------------------------ */

    function appendHtml(container, html) {
        if (!container || !html || typeof document === 'undefined') return;
        var holder = document.createElement('div');
        holder.innerHTML = html;
        while (holder.firstChild) container.appendChild(holder.firstChild);
    }

    function removePanelsIn(container) {
        if (!container || typeof container.querySelectorAll !== 'function') return;
        var nodes = container.querySelectorAll('.cot-pregov-panel');
        for (var i = nodes.length - 1; i >= 0; i--) {
            if (nodes[i] && nodes[i].parentNode) nodes[i].parentNode.removeChild(nodes[i]);
        }
    }

    function injectCharacterPanel(root) {
        if (!root || typeof root.querySelector !== 'function') return;
        var host = root.querySelector('#character-dialog');
        if (!host) return;
        if (!shouldShowDebug()) {
            removePanelsIn(host);
            return;
        }
        if (host.querySelector('.cot-pregov-panel')) return;
        var html = buildCharacterPanelHtml();
        if (!html) return;
        appendHtml(host, html);
    }

    function injectNpcPanel(root) {
        if (!root) return;
        var body = null;
        try { body = (typeof document !== 'undefined') ? document.getElementById('ui-dialog-body') : null; } catch (ignore) {}
        if (!body && typeof root.querySelector === 'function') body = root.querySelector('#ui-dialog-body');
        if (!body || !body.classList || !body.classList.contains('view-person')) return;
        if (!shouldShowDebug()) {
            removePanelsIn(body);
            return;
        }
        if (body.querySelector('.cot-pregov-npc-panel')) return;
        var v = getV();
        if (!v || v.npctodisplay == null) return;
        var html = buildNpcPanelHtml(v.npctodisplay);
        if (!html) return;
        var container = body.querySelector('.npc-display-container') || body;
        appendHtml(container, html);
    }

    function onToggleChange(ev) {
        try {
            var checked = !!(ev && ev.target && ev.target.checked);
            if (typeof State !== 'undefined' && State && typeof State.setVar === 'function') {
                State.setVar('$optpregoverhauldebug', checked);
            } else {
                var v = getV();
                if (v) v.optpregoverhauldebug = checked;
            }
        } catch (e) {
            logError(e);
        }
        try { scan(); } catch (e2) { logError(e2); }
    }

    function buildToggleRow() {
        if (typeof document === 'undefined') return null;
        var row = document.createElement('tr');
        row.className = 'cot-pregov-toggle-row';

        var labelCell = document.createElement('td');
        labelCell.className = 'options-col-label';
        labelCell.textContent = L('怀孕机制调试', 'Pregnancy Overhaul Debug');

        var contentCell = document.createElement('td');
        contentCell.className = 'options-col-content';
        contentCell.style.textAlign = 'left';

        var label = document.createElement('label');
        var input = document.createElement('input');
        input.type = 'checkbox';
        input.className = 'cot-pregov-toggle';
        input.checked = debugToggleOn();
        input.addEventListener('change', onToggleChange);
        label.appendChild(input);
        label.appendChild(document.createTextNode(L(
            ' 显示怀孕机制状态面板（周期 / 精子池 / 避孕）',
            ' Show pregnancy mechanics panel (cycle / sperm pool / contraception)'
        )));

        var br = document.createElement('br');
        var hint = document.createElement('span');
        hint.className = 'cot-pregov-hint';
        hint.textContent = L(
            '默认开启；仅在开启作弊时显示，关闭后隐藏隐藏的生理状态。',
            'Enabled by default; only effective while cheats are enabled, and hides hidden physiological state when off.'
        );

        contentCell.appendChild(label);
        contentCell.appendChild(br);
        contentCell.appendChild(hint);
        row.appendChild(labelCell);
        row.appendChild(contentCell);
        return row;
    }

    function injectCheatToggle(root) {
        if (!root || typeof root.querySelectorAll !== 'function') return;
        var labels = root.querySelectorAll('.options-col-label');
        var anchor = null;
        for (var i = 0; i < labels.length; i++) {
            var text = (labels[i].textContent || '').trim();
            if (text === 'Cheat Toggles' || text === '作弊开关') {
                anchor = labels[i];
                break;
            }
        }
        if (!anchor) return;
        var table = anchor.closest ? anchor.closest('table') : null;
        if (!table) return;
        if (table.querySelector('.cot-pregov-toggle-row')) return;
        var row = buildToggleRow();
        if (!row) return;
        var tr = anchor.closest ? anchor.closest('tr') : null;
        if (tr && tr.parentNode === table) {
            table.insertBefore(row, tr.nextSibling);
        } else {
            table.appendChild(row);
        }
    }

    function scan() {
        var doc = (typeof document !== 'undefined') ? document : null;
        if (!doc) return;
        var root = doc.getElementById('ui-dialog') || doc.body;
        if (!root) return;
        if (!cheatsOn()) {
            removePanelsIn(root);
            return;
        }
        safeCall(function () { injectCheatToggle(root); });
        if (!shouldShowDebug()) {
            removePanelsIn(root);
            return;
        }
        safeCall(function () { injectCharacterPanel(root); });
        safeCall(function () { injectNpcPanel(root); });
    }

    function scheduleScan() {
        if (S.scanTimer) return;
        S.scanTimer = setTimeout(function () {
            S.scanTimer = 0;
            safeCall(scan);
        }, 25);
    }

    function installObserver() {
        if (S.observer || typeof MutationObserver === 'undefined' || typeof document === 'undefined') return;
        var root = document.getElementById('ui-dialog') || document.body;
        if (!root) return;
        S.observer = new MutationObserver(scheduleScan);
        S.observer.observe(root, { childList: true, subtree: true });
    }

    function installUiHooks() {
        if (S.hooksInstalled) return;
        var jq = null;
        try { jq = window.jQuery; } catch (ignore) {}
        if (!jq || typeof document === 'undefined') return;
        S.hooksInstalled = true;
        try { jq(document).on(':passagerender', scheduleScan); } catch (e) { logError(e); }
        try { jq(document).on(':passagedisplay', scheduleScan); } catch (e2) { logError(e2); }
        try {
            jq(document).on(':storyready', function () {
                safeCall(bootstrapState);
                safeCall(scan);
            });
        } catch (e3) { logError(e3); }
    }

    /* ------------------------------------------------------------------ */
    /* 初始化                                                              */
    /* ------------------------------------------------------------------ */

    function bootstrapState() {
        var v = getV();
        if (!v || !v.people) return;
        if (!pregContentOn()) return;
        if (safeCanGetPregnant('PC')) ensureState('PC');
    }

    function init() {
        if (S.initialized) return true;
        if (typeof setup === 'undefined' || !setup || !setup.Pregnancy) return false;
        S.initialized = true;
        S.wrapsOk = safeCall(installWraps, false);
        safeCall(bootstrapState);
        safeCall(installObserver);
        safeCall(installUiHooks);
        safeCall(scan);
        return true;
    }

    /* ------------------------------------------------------------------ */
    /* 对外 API（调试 / 自动化测试）                                       */
    /* ------------------------------------------------------------------ */

    function modelAnalysis() {
        var randomDay = 0;
        for (var d = 1; d <= 28; d++) randomDay += expectedCycleProbability(d, DAILY_SURVIVAL, 1) / 28;
        function multiBatch(schedule) {
            var total = 0;
            for (var i = 0; i < OVULATION_DIST.length; i++) {
                var O = OVULATION_DIST[i][0];
                var prob = OVULATION_DIST[i][1];
                var survNo = 1;
                for (var eggOffset = 0; eggOffset <= MAX_EGG_AGE; eggOffset++) {
                    var eggDay = O + eggOffset;
                    var sperm = 0;
                    for (var j = 0; j < schedule.length; j++) {
                        var age = eggDay - schedule[j];
                        if (age < 0 || age > MAX_SPERM_AGE) continue;
                        var amount = BASE_SPERM * Math.pow(DAILY_SURVIVAL, age);
                        if (amount < MIN_SPERM) continue;
                        sperm += amount;
                    }
                    if (sperm > 0) {
                        var viability = EGG_VIABILITY[eggOffset] || 0;
                        survNo *= Math.exp(-K_BASE * viability * sperm);
                    }
                }
                total += prob * (1 - survNo);
            }
            return total;
        }
        var daily = [];
        for (var dd = 1; dd <= 28; dd++) daily.push(dd);
        // 每 3 天一次：取三种排程相位（1/2/3 号起始）的平均，对应“随机周期相位”。
        var every3 = 0;
        for (var phase = 1; phase <= 3; phase++) {
            var schedule = [];
            for (var sd = phase; sd <= 28; sd += 3) schedule.push(sd);
            every3 += multiBatch(schedule) / 3;
        }
        return {
            randomDay: randomDay,
            peakDay13: expectedCycleProbability(13, DAILY_SURVIVAL, 1),
            day12: expectedCycleProbability(12, DAILY_SURVIVAL, 1),
            day14: expectedCycleProbability(14, DAILY_SURVIVAL, 1),
            every3Days: every3,
            daily: multiBatch(daily)
        };
    }

    window.CoTPregnancyOverhaul = {
        version: MOD_VERSION,
        constants: {
            BASE_SPERM: BASE_SPERM,
            MAX_SPERM_AGE: MAX_SPERM_AGE,
            DAILY_SURVIVAL: DAILY_SURVIVAL,
            IUD_SURVIVAL: IUD_SURVIVAL,
            K_BASE: K_BASE,
            MIN_SPERM: MIN_SPERM,
            MAX_EGG_AGE: MAX_EGG_AGE,
            EGG_VIABILITY: EGG_VIABILITY.slice(),
            EGG_DAY1_VIABILITY: EGG_VIABILITY[1],
            MAX_SETTLE_DAYS: MAX_SETTLE_DAYS,
            SPERMICIDE_INITIAL_MULT: SPERMICIDE_INITIAL_MULT,
            SPERMICIDE_DECAY_MULT: SPERMICIDE_DECAY_MULT,
            EC_SUPPRESS_DAYS: EC_SUPPRESS_DAYS,
            EC_HOSTILE_DAYS: EC_HOSTILE_DAYS,
            EC_HOSTILE_FACTOR: EC_HOSTILE_FACTOR,
            LARC_SUPPRESS: LARC_SUPPRESS,
            LARC_FACTOR: LARC_FACTOR,
            IUD_FACTOR: IUD_FACTOR,
            PILL_SUPPRESS: PILL_SUPPRESS.slice(),
            PILL_FACTOR: PILL_FACTOR.slice(),
            OVULATION_DIST: OVULATION_DIST.map(function (x) { return [x[0], x[1]]; })
        },
        getRoot: function () { return ensureRoot(); },
        getState: function (npc) { return peekState(npc); },
        getOrCreateState: function (npc) { return ensureState(npc); },
        prepareCycle: function (npc, day) {
            var key = canonicalName(npc);
            var st = ensureState(key);
            if (!st) return null;
            ensureCycleForDay(key, st, num(day, num(getV() && getV().gameday, 1)));
            return st;
        },
        injectSperm: function (donor, receiver) { return addSperm(donor, receiver, { source: 'api' }); },
        addSperm: function (donor, receiver) { return addSperm(donor, receiver, { source: 'api' }); },
        settleDay: function (npc, day) {
            var key = canonicalName(npc);
            var st = ensureState(key);
            var v = getV();
            if (!st || !v) return null;
            return settleOneDay(key, st, num(day, v.gameday), v);
        },
        runDailySettlement: function () { return safeCall(runDailySettlement, undefined); },
        getContraception: function (npc, day) {
            return getContraception(canonicalName(npc), num(day, num(getV() && getV().gameday, 1)));
        },
        expectedCycleProbability: function (cycleDay, survival, efficiency) {
            return expectedCycleProbability(cycleDay, survival, efficiency);
        },
        modelAnalysis: function () { return modelAnalysis(); },
        fertilityToday: function (npc, day, raw) {
            var P = getP();
            if (!P) return 0;
            return P.fertility_today(npc, day, raw);
        },
        sampleOvulationDay: function () { return samplePlannedOvulationDay(); },
        pickWeightedDonor: function (pool) { return pickWeightedDonor(pool); },
        totalSperm: function (pool) { return totalSperm(pool); },
        getCycleAnchor: function (npc, day) { return cycleAnchorFor(canonicalName(npc), day); },
        shouldShowDebug: function () { return shouldShowDebug(); },
        buildPanelHtml: function () { return safeCall(buildCharacterPanelHtml, ''); },
        buildNpcPanelHtml: function (npc) { return safeCall(function () { return buildNpcPanelHtml(npc); }, ''); },
        injectCharacterPanel: function (root) { safeCall(function () { injectCharacterPanel(root); }); },
        injectNpcPanel: function (root) { safeCall(function () { injectNpcPanel(root); }); },
        injectCheatToggle: function (root) { safeCall(function () { injectCheatToggle(root); }); },
        scan: function () { safeCall(scan); },
        isChinese: function () { return isChinese(); },
        init: function () { return safeCall(init, false); },
        _debug: {
            canonicalName: canonicalName,
            settleOneDay: settleOneDay,
            addSperm: addSperm,
            applyEmergencyContraception: applyEmergencyContraception,
            resetCycleState: resetCycleState,
            orig: function () { return S.orig; }
        }
    };

    try {
        if (!init()) {
            var jq = null;
            try { jq = window.jQuery; } catch (ignore) {}
            if (jq && typeof document !== 'undefined') {
                try {
                    jq(document).one(':storyready', function () {
                        try { init(); } catch (e) { logError(e); }
                    });
                } catch (ignore2) {}
            }
            if (typeof setTimeout === 'function') {
                setTimeout(function () {
                    try { init(); } catch (e) { logError(e); }
                    safeCall(installUiHooks);
                }, 0);
            }
        }
    } catch (e) {
        logError(e);
    }
})();
