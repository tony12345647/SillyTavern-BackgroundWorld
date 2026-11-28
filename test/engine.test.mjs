import test from 'node:test';
import assert from 'node:assert/strict';
import {
    applyTickResult, buildInjectionText, buildTickMessages, clamp, createWorld, defaults, describeChanges,
    editRelation, extensionFolderName, intimacy, parseTickResponse, pickPairs, relation, setParticipant, validateWorld,
} from '../engine.js';

test('從插件網址取得資料夾名稱，解碼中文與空白、忽略查詢參數、略過非 third-party 路徑', () => {
    const root = 'http://localhost/scripts/extensions/';
    assert.equal(extensionFolderName(root + 'third-party/BackgroundWorld/index.js'), 'BackgroundWorld');
    assert.equal(extensionFolderName(root + 'third-party/%E8%83%8C%E6%99%AF%20World/index.js'), '背景 World');
    assert.equal(extensionFolderName(root + 'third-party/World/index.js?v=123'), 'World');
    assert.equal(extensionFolderName(root + 'World/index.js?path=/third-party/World/'), '');
});

function worldWith(...avatars) {
    const world = createWorld();
    for (const id of avatars) setParticipant(world, id, id.toUpperCase(), true);
    return world;
}

const now = '2026-11-28T12:00:00.000Z';
function tick(world, fields, options = {}, a = 'a', b = 'b') {
    const parsed = parseTickResponse(JSON.stringify({ events: [{ pair: 1, summary: '兩人相遇。', ...fields }] }), 1);
    const [event] = applyTickResult(world, [{ a, b }], parsed, { ...defaults, ...options }, now);
    return { event, warnings: parsed.warnings };
}

function both(world, status, a = 'a', b = 'b') {
    assert.equal(relation(world, a, b).status, status);
    assert.equal(relation(world, b, a).status, status);
}

test('夾整數、限制每次變化，並記錄實際增減', () => {
    assert.equal(clamp(1.9, -5, 5), 1);
    const world = worldWith('a', 'b');
    editRelation(world, 'a', 'b', 'affinity', 98);
    editRelation(world, 'b', 'a', 'affinity', -200);
    editRelation(world, 'a', 'b', 'intimacy', 250);
    const { event } = tick(world, { affinity_a_to_b: 50, affinity_b_to_a: -55, intimacy: -90 });
    assert.equal(relation(world, 'a', 'b').affinity, 100);
    assert.equal(relation(world, 'b', 'a').affinity, -100);
    assert.equal(intimacy(world, 'b', 'a'), 90);
    assert.deepEqual(event.changes, { affinity_a_to_b: 2, affinity_b_to_a: 0, intimacy: -10 });
    editRelation(world, 'b', 'a', 'intimacy', -1);
    assert.equal(intimacy(world, 'a', 'b'), 0);
});

test('抽樣只選參與者，不自配、不重複，固定亂數可重現', () => {
    const world = worldWith('a', 'b', 'c', 'd');
    editRelation(world, 'd', 'a', 'affinity', 99);
    setParticipant(world, 'd', 'D', false);
    const fixed = () => 0.43;
    const pairs = pickPairs(world, 20, fixed);
    assert.deepEqual(pairs, pickPairs(world, 20, fixed));
    assert.equal(pairs.length, 3);
    assert.equal(new Set(pairs.map(({ a, b }) => [a, b].sort().join('|'))).size, 3);
    for (const { a, b } of pairs) {
        assert.notEqual(a, b);
        assert.ok(world.participants[a] && world.participants[b]);
    }
    assert.deepEqual(pickPairs(worldWith('a'), 2, fixed), []);
    assert.deepEqual(pickPairs(createWorld(), 2, fixed), []);
});

test('雙向好感絕對值與親密度共同影響抽樣區間', () => {
    const world = worldWith('a', 'b', 'c');
    editRelation(world, 'a', 'b', 'affinity', -50);
    editRelation(world, 'b', 'a', 'affinity', 50);
    editRelation(world, 'b', 'a', 'intimacy', 50);
    assert.deepEqual(pickPairs(world, 1, () => 0.65), [{ a: 'a', b: 'b' }]);
    assert.deepEqual(pickPairs(world, 1, () => 0.67), [{ a: 'a', b: 'c' }]);
});

test('辨認雜訊和圍欄中的第一個物件，略過字串中的括號與引號', () => {
    const item = { pair: 1, summary: '她說「}"」。' };
    const json = JSON.stringify({ events: [item] });
    const parsed = parseTickResponse('前言\n```json\n' + json + '\n```\n尾聲 {"events":[]}');
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.events, [item]);
});

test('壞 JSON 不變更世界，無效編號與欄位各有警告', () => {
    const world = worldWith('a', 'b'), before = structuredClone(world);
    for (const response of ['{oops}', '{"events":', '{}']) {
        const parsed = parseTickResponse(response);
        assert.equal(parsed.ok, false);
        assert.ok(parsed.error);
        assert.deepEqual(applyTickResult(world, [], parsed, defaults, now), []);
        assert.deepEqual(world, before);
    }
    const parsed = parseTickResponse(JSON.stringify({ events: [
        { pair: 0 }, { pair: 2 }, { pair: '1' }, { pair: 1, summary: 0 },
        { pair: 1, summary: '相遇', affinity_a_to_b: '10', start_dating: 1 },
    ] }), 1);
    assert.equal(parsed.warnings.length, 6);
    assert.deepEqual(parsed.events, [{ pair: 1, summary: '相遇' }]);
    assert.deepEqual(applyTickResult(world, [], parsed, defaults, now), []);
    assert.equal(parsed.warnings.length, 7);
});

test('雙方門檻在本次增減後判定，分手轉成雙方前任', () => {
    const world = worldWith('a', 'b');
    editRelation(world, 'a', 'b', 'affinity', 65);
    editRelation(world, 'b', 'a', 'affinity', 55);
    assert.equal(tick(world, { start_dating: true }).event.changes.rejected, 'dating_threshold');
    both(world, 'stranger');
    tick(world, { start_dating: true, affinity_b_to_a: 5 });
    both(world, 'dating');
    tick(world, { break_up: true });
    both(world, 'ex');
});

test('手動優先略過門檻，第三者限制對雙方均有效，允許多重交往時可成立', () => {
    const world = worldWith('a', 'b', 'c');
    editRelation(world, 'a', 'b', 'status', 'dating');
    both(world, 'dating');
    assert.equal(editRelation(world, 'c', 'b', 'status', 'dating'), 'already_dating');
    const args = { datingThreshold: 0 };
    assert.equal(tick(world, { start_dating: true }, args, 'a', 'c').event.changes.rejected, 'already_dating');
    both(world, 'stranger', 'a', 'c');
    tick(world, { start_dating: true }, { ...args, allowMultipleDating: true }, 'a', 'c');
    both(world, 'dating', 'a', 'c');
    both(world, 'dating');
});

test('對稱關係可從任一方向解除，其他狀態維持單向', () => {
    const world = worldWith('a', 'b');
    for (const status of ['dating', 'ex']) {
        editRelation(world, 'b', 'a', 'status', status);
        both(world, status);
        editRelation(world, 'a', 'b', 'status', 'friend');
        both(world, 'friend');
        editRelation(world, 'b', 'a', 'status', 'crush');
        assert.equal(relation(world, 'a', 'b').status, 'friend');
    }
});

test('AI 的交往、前任與未知狀態都被略過並留下警告', () => {
    const world = worldWith('a', 'b');
    for (const status of ['dating', 'ex', 'unknown']) {
        const { warnings } = tick(world, { status_a_to_b: status, status_b_to_a: 'crush' });
        assert.equal(warnings.length, 1);
        assert.equal(relation(world, 'a', 'b').status, 'stranger');
        assert.equal(relation(world, 'b', 'a').status, 'crush');
    }
});

test('每輪遞增、裁最舊事件；提示詞限制資料長度與同組最近三筆', () => {
    const world = worldWith('a', 'b', 'c');
    for (let i = 1; i <= 5; i++) tick(world, { summary: '相遇' + i }, { maxEvents: 4 });
    tick(world, { summary: '其他組' }, { maxEvents: 4 }, 'a', 'c');
    assert.deepEqual(world.events.map(e => e.turn), [3, 4, 5, 6]);
    const messages = buildTickMessages(world, [{ a: 'b', b: 'a', nameA: '乙', nameB: '甲', infoA: '乙角色', infoB: '甲角色' }],
        { ...defaults, tickPrompt: '最多{{maxDelta}}', charInfoChars: 2 });
    assert.match(messages[0].content, /最多10/);
    const [pair] = JSON.parse(messages[1].content);
    assert.equal(pair.A.info, '乙角');
    assert.deepEqual(pair.最近事件, ['相遇3', '相遇4', '相遇5']);
});

test('注入先列交往對象，再比較雙向好感絕對值；移除後隱藏關係及事件，重加沿用', () => {
    const world = worldWith('a', 'b', 'c', 'd');
    editRelation(world, 'b', 'a', 'status', 'dating');
    editRelation(world, 'c', 'a', 'affinity', -90);
    editRelation(world, 'a', 'd', 'affinity', 70);
    tick(world, { summary: '和 C 相遇。' }, defaults, 'a', 'c');
    const inject = () => buildInjectionText(world, ['a'], defaults);
    assert.match(inject(), /與 B.*\n- 與 C.*\n- 與 D/);
    assert.match(buildInjectionText(world, ['a', 'b'], defaults), /B的人際關係/);
    assert.doesNotMatch(buildInjectionText(world, ['a'], { ...defaults, injectMaxRelations: 1, injectMaxEvents: 0 }), /與 C|近期發生/);
    setParticipant(world, 'c', 'C', false);
    assert.doesNotMatch(inject(), /與 C|和 C 相遇/);
    assert.equal(buildInjectionText(world, ['c'], defaults), '');
    setParticipant(world, 'c', 'C', true);
    assert.match(inject(), /C→A 陌生人 好感 -90/);
});

test('交往中的 AI 狀態欄位只產生警告，明確分手才轉為前任', () => {
    const world = worldWith('a', 'b');
    editRelation(world, 'a', 'b', 'status', 'dating');
    const fields = { status_a_to_b: 'friend', status_b_to_a: 'crush' };
    const warning = ['配對 1 交往中，狀態只能透過 break_up 變更'];
    assert.deepEqual(tick(world, fields).warnings, warning);
    both(world, 'dating');
    assert.deepEqual(tick(world, { ...fields, break_up: true }).warnings, warning);
    both(world, 'ex');
});

test('事件變化顯示正負、狀態、拒絕原因與無變化，移除角色後顯示 avatar', () => {
    const world = worldWith('a', 'b');
    const describe = changes => describeChanges(world, { a: 'a', b: 'b', changes });
    assert.equal(describe({ affinity_a_to_b: 5, affinity_b_to_a: -2, intimacy: 3, status_a_to_b: 'dating', rejected: 'dating_threshold' }),
        'A→B 好感 +5｜B→A 好感 -2｜親密度 +3｜A→B 狀態：交往中｜交往未成立：好感未達門檻');
    setParticipant(world, 'b', 'B', false);
    assert.equal(describe({ affinity_a_to_b: 0, status_b_to_a: 'ex', rejected: 'already_dating' }),
        'b→A 狀態：前任｜交往未成立：已有交往對象');
    assert.equal(describe({ intimacy: 0 }), '無變化');
    assert.equal(describe({}), '無變化');
});

test('匯入驗證接受含歷史角色的世界，拒絕錯誤結構、越界數值與不對稱關係', () => {
    const world = worldWith('a', 'b');
    tick(world, { start_dating: true }, { datingThreshold: 0 });
    setParticipant(world, 'b', 'B', false);
    assert.equal(validateWorld(JSON.parse(JSON.stringify(world))).ok, true);
    for (const damage of [
        w => { w.version = 2; }, w => { w.events = {}; }, w => { w.participants.a.name = 1; },
        w => { w.relations['a>b'].affinity = -101; }, w => { w.relations['b>a'].status = 'friend'; },
        w => { w.pairs['a|b'].intimacy = 1.5; }, w => { w.events[0].time = '無'; },
        w => { w.events[0].changes.intimacy = '0'; }, w => { w.events.push(w.events[0]); },
    ]) {
        const broken = structuredClone(world);
        damage(broken);
        const result = validateWorld(broken);
        assert.equal(result.ok, false);
        assert.ok(result.error);
    }
});
