export const statuses = Object.freeze({
    stranger: '陌生人', acquaintance: '認識', friend: '朋友', close_friend: '好友',
    crush: '暗戀', dating: '交往中', ex: '前任', rival: '競爭對手', enemy: '敵對',
});

export const defaults = Object.freeze({
    autoUpdate: true,
    apiSource: 'channel', channels: [], activeChannelId: '',
    enabled: false, notifyOnTick: true, profileId: '', everyNTurns: 1, pairsPerTick: 2,
    maxTokens: 800, maxDeltaPerEvent: 10, datingThreshold: 60, allowMultipleDating: false,
    charInfoChars: 500, maxEvents: 300, injectEnabled: true, injectDepth: 4, injectRole: 0,
    injectMaxRelations: 8, injectMaxEvents: 5,
    tickPrompt: '你是 SillyTavern 背景世界的敘事者。使用者會提供數組角色（JSON），每組含雙方角色資料、A對B與B對A的單向好感（-100 到 100）與關係狀態、雙方共用的親密度（0 到 100），以及這一組最近的事件。\n請為每一組寫一件「在聊天之外、這段時間發生的」合理事件：\n- 符合雙方個性與目前關係，延續最近事件，不要突然轉變；\n- 好感是單向的：一方心動、另一方無感是正常的；可以有衝突、誤會、和好、曖昧、約會或親密互動；\n- 只有雙方都明顯喜歡對方時才設 start_dating:true；交往中的兩人發生嚴重決裂才設 break_up:true；\n- 每項數值變化不得超過 ±{{maxDelta}}，大多數事件應落在 ±1～5。',
});

export function extensionFolderName(moduleUrl) {
    const match = new URL(moduleUrl).pathname.match(/\/third-party\/([^/]+)\//);
    return match ? decodeURIComponent(match[1]) : '';
}

export function createWorld() {
    return { version: 1, turn: 0, participants: {}, relations: {}, pairs: {}, events: [] };
}

export function clamp(value, min, max) {
    return Math.min(max, Math.max(min, Math.trunc(value)));
}

export function setParticipant(world, avatar, name, included) {
    if (included) {
        world.participants[avatar] = { name };
    } else {
        delete world.participants[avatar];
    }
}

function pairKey(a, b) {
    return a < b ? a + '|' + b : b + '|' + a;
}

export function relation(world, from, to) {
    return world.relations[from + '>' + to] ?? { affinity: 0, status: 'stranger' };
}

export function intimacy(world, a, b) {
    return world.pairs[pairKey(a, b)]?.intimacy ?? 0;
}

function symmetric(status) {
    return status === 'dating' || status === 'ex';
}

function knownStatus(status) {
    return typeof status === 'string' && Object.hasOwn(statuses, status);
}

function hasOtherPartner(world, a, b) {
    return Object.entries(world.relations).some(([key, value]) =>
        value.status === 'dating' && key.startsWith(a + '>') && key !== a + '>' + b);
}

export function editRelation(world, a, b, field, value, settings = defaults) {
    const forward = relation(world, a, b);
    if (field === 'intimacy') {
        world.pairs[pairKey(a, b)] = { intimacy: clamp(value, 0, 100) };
    } else if (field === 'affinity') {
        world.relations[a + '>' + b] = { ...forward, affinity: clamp(value, -100, 100) };
    } else if (field === 'status' && knownStatus(value)) {
        if (value === 'dating' && forward.status !== 'dating' && !settings.allowMultipleDating
            && (hasOtherPartner(world, a, b) || hasOtherPartner(world, b, a))) return 'already_dating';
        const reverse = relation(world, b, a);
        if (symmetric(value) || (symmetric(forward.status) && symmetric(reverse.status))) {
            world.relations[b + '>' + a] = { ...reverse, status: value };
        }
        world.relations[a + '>' + b] = { ...forward, status: value };
    }
}

export function pickPairs(world, count, rng) {
    const avatars = Object.keys(world.participants);
    const candidates = [];
    for (const [i, a] of avatars.entries()) {
        for (const b of avatars.slice(i + 1)) {
            const weight = 1 + (Math.abs(relation(world, a, b).affinity)
                + Math.abs(relation(world, b, a).affinity) + intimacy(world, a, b)) / 50;
            candidates.push({ a, b, weight });
        }
    }
    const selected = [];
    while (selected.length < count && candidates.length) {
        let draw = rng() * candidates.reduce((sum, item) => sum + item.weight, 0);
        let index = 0;
        while (index < candidates.length - 1 && draw >= candidates[index].weight) {
            draw -= candidates[index++].weight;
        }
        const [{ a, b }] = candidates.splice(index, 1);
        selected.push({ a, b });
    }
    return selected;
}

const outputFormat = '只輸出一個 JSON 物件。每對一筆，pair 使用提供的編號，summary 用繁體中文第三人稱寫 1 至 3 句。三項數值為整數變化量。選填狀態值：'
    + Object.keys(statuses).filter(status => !symmetric(status)).join('、')
    + '。交往與分手只能用布林欄位。格式：{"events":[{"pair":1,"summary":"事件摘要","affinity_a_to_b":0,"affinity_b_to_a":0,"intimacy":0,"status_a_to_b":"friend","status_b_to_a":"friend","start_dating":false,"break_up":false}]}';

export function buildTickMessages(world, pairInputs, settings = defaults) {
    const inputs = pairInputs.map(({ a, b, nameA, nameB, infoA, infoB }, i) => ({
        pair: i + 1, A: { name: nameA, info: infoA.slice(0, settings.charInfoChars) },
        B: { name: nameB, info: infoB.slice(0, settings.charInfoChars) },
        A對B: relation(world, a, b), B對A: relation(world, b, a), 親密度: intimacy(world, a, b),
        最近事件: world.events.filter(e => pairKey(e.a, e.b) === pairKey(a, b)).slice(-3).map(e => e.summary),
    }));
    return [
        { role: 'system', content: settings.tickPrompt.replaceAll('{{maxDelta}}', settings.maxDeltaPerEvent) + '\n' + outputFormat },
        { role: 'user', content: JSON.stringify(inputs) },
    ];
}

function firstObject(text) {
    const start = text.indexOf('{');
    let depth = 0, quoted = false, escaped = false;
    for (let i = start; start >= 0 && i < text.length; i++) {
        const char = text[i];
        if (quoted) {
            if (escaped) escaped = false;
            else if (char === '\\') escaped = true;
            else if (char === '"') quoted = false;
        } else if (char === '"') quoted = true;
        else if (char === '{') depth++;
        else if (char === '}' && --depth === 0) return JSON.parse(text.slice(start, i + 1));
    }
    throw new Error('找不到完整的 JSON 物件');
}

const deltaFields = ['affinity_a_to_b', 'affinity_b_to_a', 'intimacy'];
const statusFields = ['status_a_to_b', 'status_b_to_a'];

export function parseTickResponse(text, pairCount = Infinity) {
    const warnings = [], events = [];
    try {
        const result = firstObject(text);
        if (!Array.isArray(result.events)) throw new Error('缺少 events 陣列');
        for (const item of result.events) {
            if (!Number.isSafeInteger(item?.pair) || item.pair < 1 || item.pair > pairCount) {
                warnings.push('配對編號無效');
                continue;
            }
            if (typeof item.summary !== 'string' || !item.summary.trim()) {
                warnings.push('配對 ' + item.pair + ' 缺少有效摘要');
                continue;
            }
            const event = { pair: item.pair, summary: item.summary.trim() };
            for (const field of [...deltaFields, ...statusFields, 'start_dating', 'break_up']) {
                if (!Object.hasOwn(item, field)) continue;
                const value = item[field];
                const valid = deltaFields.includes(field) ? Number.isInteger(value)
                    : typeof value === (statusFields.includes(field) ? 'string' : 'boolean');
                if (valid) event[field] = value;
                else warnings.push('配對 ' + item.pair + ' 的 ' + field + ' 型別錯誤');
            }
            events.push(event);
        }
        return { ok: true, events, warnings };
    } catch (error) {
        return { ok: false, error: error.message, cause: error, warnings };
    }
}

export function applyTickResult(world, pairs, parsed, settings = defaults, now = new Date()) {
    if (!parsed.ok) return [];
    const time = new Date(now).toISOString();
    const added = [], seen = new Set();
    const turn = world.turn + 1;
    for (const event of parsed.events) {
        const pair = pairs[event.pair - 1];
        if (!pair || seen.has(event.pair) || ![pair.a, pair.b].every(id => Object.hasOwn(world.participants, id))) {
            parsed.warnings.push('略過不存在、重複或已移除的配對 ' + event.pair);
            continue;
        }
        seen.add(event.pair);
        const { a, b } = pair;
        const changes = {};
        const directions = [[a, b], [b, a]];
        const before = directions.map(([from, to]) => relation(world, from, to));
        const wasDating = before.some(entry => entry.status === 'dating');
        for (const [i, field] of deltaFields.entries()) {
            const [from, to] = directions[i] ?? directions[0];
            const delta = clamp(event[field] ?? 0, -settings.maxDeltaPerEvent, settings.maxDeltaPerEvent);
            const shared = field === 'intimacy';
            const old = shared ? intimacy(world, a, b) : before[i].affinity;
            const next = clamp(old + delta, shared ? 0 : -100, 100);
            editRelation(world, from, to, shared ? 'intimacy' : 'affinity', next, settings);
            changes[field] = next - old;
        }
        for (const [i, field] of statusFields.entries()) {
            const status = event[field];
            if (status === undefined) continue;
            if (wasDating) {
                parsed.warnings.push('配對 ' + event.pair + ' 交往中，狀態只能透過 break_up 變更');
                break;
            }
            if (!knownStatus(status) || symmetric(status)) {
                parsed.warnings.push('略過配對 ' + event.pair + ' 的狀態 ' + status);
            } else {
                editRelation(world, ...directions[i], 'status', status, settings);
            }
        }
        if (event.break_up && wasDating) {
            editRelation(world, a, b, 'status', 'ex', settings);
        } else if (event.start_dating && !wasDating) {
            const eligible = directions.every(([from, to]) => relation(world, from, to).affinity >= settings.datingThreshold);
            const rejected = eligible ? editRelation(world, a, b, 'status', 'dating', settings) : 'dating_threshold';
            if (rejected) changes.rejected = rejected;
        }
        for (const [i, field] of statusFields.entries()) {
            const status = relation(world, ...directions[i]).status;
            if (status !== before[i].status) changes[field] = status;
        }
        added.push({ id: turn + '-' + event.pair, turn, time, a, b, summary: event.summary, changes });
    }
    world.turn = turn;
    world.events.push(...added);
    world.events.splice(0, Math.max(0, world.events.length - settings.maxEvents));
    return added;
}

export function describeChanges(world, { a, b, changes }) {
    const nameA = world.participants[a]?.name ?? a;
    const nameB = world.participants[b]?.name ?? b;
    const directions = [nameA + '→' + nameB, nameB + '→' + nameA];
    const labels = [directions[0] + ' 好感', directions[1] + ' 好感', '親密度'];
    const parts = [];
    for (const [i, field] of deltaFields.entries()) {
        const delta = changes[field];
        if (delta) parts.push(labels[i] + ' ' + (delta > 0 ? '+' : '') + delta);
    }
    for (const [i, field] of statusFields.entries()) {
        if (changes[field]) parts.push(directions[i] + ' 狀態：' + statuses[changes[field]]);
    }
    if (changes.rejected === 'dating_threshold') parts.push('交往未成立：好感未達門檻');
    if (changes.rejected === 'already_dating') parts.push('交往未成立：已有交往對象');
    return parts.join('｜') || '無變化';
}

export function buildInjectionText(world, focusAvatars, settings = defaults) {
    const sections = [];
    for (const a of new Set(focusAvatars)) {
        if (!Object.hasOwn(world.participants, a)) continue;
        const name = world.participants[a].name;
        const lines = ['[背景世界｜' + name + '的人際關係]'];
        const others = Object.keys(world.participants).filter(b => b !== a).map(b => {
            const forward = relation(world, a, b), reverse = relation(world, b, a);
            return { b, forward, reverse, dating: forward.status === 'dating',
                weight: Math.max(Math.abs(forward.affinity), Math.abs(reverse.affinity)) };
        });
        others.sort((x, y) => Number(y.dating) - Number(x.dating) || y.weight - x.weight);
        for (const { b, forward, reverse } of others.slice(0, settings.injectMaxRelations)) {
            const other = world.participants[b].name;
            lines.push(`- 與 ${other}：${statuses[forward.status]}｜${name}→${other} 好感 ${forward.affinity}、${other}→${name} ${statuses[reverse.status]} 好感 ${reverse.affinity}｜親密度 ${intimacy(world, a, b)}`);
        }
        const recent = world.events.filter(e => (e.a === a || e.b === a)
            && [e.a, e.b].every(id => Object.hasOwn(world.participants, id))).reverse().slice(0, settings.injectMaxEvents);
        if (recent.length) lines.push('[近期發生的事]', ...recent.map(e => '- ' + e.summary));
        sections.push(lines.join('\n'));
    }
    return sections.join('\n\n');
}

export function validateWorld(world) {
    const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
    const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
    const avatar = value => typeof value === 'string' && value.length > 0;
    const invalid = error => ({ ok: false, error });
    if (!record(world) || world.version !== 1 || !integer(world.turn, 0, Number.MAX_SAFE_INTEGER)) return invalid('世界版本或輪數錯誤');
    if (![world.participants, world.relations, world.pairs].every(record) || !Array.isArray(world.events)) return invalid('缺少參與名單、關係、親密度或事件陣列');
    for (const [id, participant] of Object.entries(world.participants)) {
        if (!avatar(id) || !record(participant) || typeof participant.name !== 'string') return invalid('參與角色資料錯誤');
    }
    for (const [key, value] of Object.entries(world.relations)) {
        const ids = key.split('>');
        if (ids.length !== 2 || !ids.every(avatar) || ids[0] === ids[1] || !record(value)
            || !integer(value.affinity, -100, 100) || !knownStatus(value.status)) return invalid('單向關係錯誤：' + key);
        if (symmetric(value.status) && relation(world, ids[1], ids[0])?.status !== value.status) return invalid('雙向關係不一致：' + key);
    }
    for (const [key, value] of Object.entries(world.pairs)) {
        const ids = key.split('|');
        if (ids.length !== 2 || !ids.every(avatar) || ids[0] >= ids[1] || !record(value)
            || !integer(value.intimacy, 0, 100)) return invalid('親密度資料錯誤：' + key);
    }
    const ids = new Set();
    for (const event of world.events) {
        if (!record(event) || !avatar(event.id) || ids.has(event.id) || !integer(event.turn, 1, world.turn)
            || typeof event.time !== 'string' || !/^\d{4}-\d\d-\d\dT/.test(event.time) || !Number.isFinite(Date.parse(event.time))
            || !avatar(event.a) || !avatar(event.b) || event.a === event.b || typeof event.summary !== 'string'
            || !event.summary.trim() || !record(event.changes)) return invalid('事件識別碼、輪數、時間、角色、摘要或變化錯誤');
        for (const [field, value] of Object.entries(event.changes)) {
            const valid = deltaFields.includes(field) ? integer(value, -200, 200)
                : statusFields.includes(field) ? knownStatus(value)
                : field === 'rejected' && ['dating_threshold', 'already_dating'].includes(value);
            if (!valid) return invalid('事件變化錯誤：' + field);
        }
        ids.add(event.id);
    }
    return { ok: true };
}

const AFFINITY_LOVE = 60, AFFINITY_FRIEND = 20, AFFINITY_HOSTILE = -20;

export function edgeTone({ affinity, status }) {
    if (status === 'ex') return 'ex';
    if (affinity >= AFFINITY_LOVE) return 'love';
    if (affinity >= AFFINITY_FRIEND) return 'friend';
    return affinity <= AFFINITY_HOSTILE ? 'hostile' : 'neutral';
}

export function graphEdges(world, { minAffinity = 0, hideStrangers = true } = {}) {
    const ids = Object.keys(world.participants), edges = [];
    for (const [i, a] of ids.entries()) {
        for (const b of ids.slice(i + 1)) {
            const ab = relation(world, a, b), ba = relation(world, b, a);
            const shared = intimacy(world, a, b);
            const strength = Math.max(Math.abs(ab.affinity), Math.abs(ba.affinity));
            if (hideStrangers && !strength && !shared && ab.status === 'stranger' && ba.status === 'stranger') continue;
            if (strength < minAffinity && !symmetric(ab.status) && !symmetric(ba.status)) continue;
            edges.push({ a, b, ab, ba, intimacy: shared });
        }
    }
    return edges;
}

export function characterSummary(world, avatar) {
    const others = Object.hasOwn(world.participants, avatar)
        ? Object.keys(world.participants).filter(id => id !== avatar) : [];
    const outgoing = others.map(id => ({ avatar: id, ...relation(world, avatar, id) }));
    const incoming = others.map(id => ({ avatar: id, ...relation(world, id, avatar) }));
    const events = world.events.filter(e => (e.a === avatar || e.b === avatar)
        && [e.a, e.b].every(id => Object.hasOwn(world.participants, id)));
    return {
        partner: outgoing.find(r => r.status === 'dating')?.avatar ?? null,
        exes: outgoing.filter(r => r.status === 'ex').map(r => r.avatar),
        likes: outgoing.filter(r => r.affinity > 0).sort((a, b) => b.affinity - a.affinity).slice(0, 3),
        dislikes: outgoing.filter(r => r.affinity < 0).sort((a, b) => a.affinity - b.affinity).slice(0, 3),
        admirers: incoming.filter(r => r.status === 'crush').map(r => r.avatar),
        receivedAverage: others.length ? Math.round(incoming.reduce((sum, r) => sum + r.affinity, 0) / others.length) : 0,
        eventCount: events.length,
        lastEvent: events.at(-1) ?? null,
    };
}

export function filterEvents(world, { avatar, partner, query, onlyStatusChanges, order = 'desc' } = {}) {
    const keyword = query?.trim().toLocaleLowerCase();
    const events = world.events.filter(e => {
        if (avatar && e.a !== avatar && e.b !== avatar) return false;
        if (avatar && partner && (e.a === avatar ? e.b : e.a) !== partner) return false;
        if (keyword && !e.summary.toLocaleLowerCase().includes(keyword)) return false;
        return !onlyStatusChanges || [...statusFields, 'rejected'].some(field => Object.hasOwn(e.changes, field));
    });
    return order === 'asc' ? events : events.reverse();
}

export function eventGroups(events) {
    const groups = new Map();
    for (const event of events) {
        if (!groups.has(event.turn)) groups.set(event.turn, []);
        groups.get(event.turn).push(event);
    }
    return Array.from(groups, ([turn, entries]) => ({
        title: `第 ${turn} 輪｜${new Date(entries[0].time).toLocaleString()}`, entries,
    }));
}

export function eventsToText(world, events) {
    const name = id => world.participants[id]?.name ?? id;
    return eventGroups(events).map(({ title, entries }) => [
        title, ...entries.map(e => `- ${name(e.a)} × ${name(e.b)}：${e.summary}（${describeChanges(world, e)}）`),
    ].join('\n')).join('\n\n');
}
