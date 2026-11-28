import assert from 'node:assert/strict';
import test from 'node:test';
import { buildGenerateBody, createChannel, extractContent, listModels, normalizeChannel, reasoningEfforts, requestChannel } from '../api.js';

const channel = createChannel({ model: 'test-model' });
const messages = [{ role: 'user', content: '測試' }];
const generateUrl = '/api/backends/chat-completions/generate';
const headers = { 'X-CSRF-Token': 'test' };
const completion = content => ({ choices: [{ message: { content } }] });

test('新渠道有獨立 ID 與 OpenCode 預設值', () => {
    const first = createChannel();
    assert.notEqual(first.id, createChannel().id);
    assert.deepEqual(first, {
        id: first.id, name: 'OpenCode', url: 'https://opencode.ai/zen/go/v1', key: '', model: '',
        temperature: 1, maxTokens: 8192, timeoutSec: 180, reasoningEffort: 'auto',
    });
    assert.deepEqual(reasoningEfforts, ['auto', 'low', 'medium', 'high']);
});

test('正規化回傳新物件，修正字串、型別、上下限與精度', () => {
    const input = Object.freeze({ ...channel, name: ' ', url: ' https://example.invalid/v1/// ', temperature: '1.236',
        maxTokens: '23.9', timeoutSec: '1801', reasoningEffort: 'other' });
    assert.deepEqual(normalizeChannel(input), { ...channel, name: '未命名渠道', url: 'https://example.invalid/v1',
        temperature: 1.24, maxTokens: 23, timeoutSec: 1800 });
    for (const [field, min, max] of [['temperature', 0, 2], ['maxTokens', 1, 200000], ['timeoutSec', 5, 1800]]) {
        assert.equal(normalizeChannel({ ...channel, [field]: -1 })[field], min);
        assert.equal(normalizeChannel({ ...channel, [field]: 300000 })[field], max);
        assert.equal(normalizeChannel({ ...channel, [field]: '' })[field], channel[field]);
    }
});

test('轉送 body 使用 JSON 字串覆寫標頭與思考強度', () => {
    const body = buildGenerateBody({ ...channel, url: channel.url + '/' }, messages);
    assert.deepEqual(body, {
        chat_completion_source: 'custom', custom_url: channel.url, model: channel.model, messages,
        temperature: 1, max_tokens: 8192, stream: false, custom_include_headers: '', custom_include_body: '',
    });
    const key = '測試"金鑰';
    const custom = buildGenerateBody({ ...channel, key, reasoningEffort: 'high' }, messages);
    assert.deepEqual(JSON.parse(custom.custom_include_headers), { Authorization: 'Bearer ' + key });
    assert.deepEqual(JSON.parse(custom.custom_include_body), { reasoning_effort: 'high' });
});

test('解析文字、上游錯誤與空內容', () => {
    assert.equal(extractContent(completion(' OK ')), ' OK ');
    assert.throws(() => extractContent({ error: { message: '額度不足' } }), /額度不足/);
    assert.throws(() => extractContent({ error: {} }), /API 回傳錯誤/);
    for (const content of ['', ' ', null, []]) assert.throws(() => extractContent(completion(content)), /API 回應沒有內容/);
});

test('推進只 POST 到注入的 ST 端點並保留 CSRF 標頭', async () => {
    const fetch = async (url, init) => {
        assert.equal(url, generateUrl);
        assert.equal(init.method, 'POST');
        assert.equal(init.headers, headers);
        assert.deepEqual(JSON.parse(init.body), buildGenerateBody(channel, messages));
        return Response.json(completion('OK'));
    };
    assert.equal(await requestChannel(channel, messages, { generateUrl, headers, fetch }), 'OK');
});

test('HTTP 錯誤保留狀態碼與至多 300 字', async () => {
    const fetch = async () => new Response('錯'.repeat(350), { status: 502 });
    await assert.rejects(requestChannel(channel, messages, { generateUrl, headers, fetch }), { message: '502 ' + '錯'.repeat(300) });
});

test('逾時會中止仍在等待的請求', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const fetch = (url, { signal }) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    const pending = requestChannel({ ...channel, timeoutSec: 5 }, messages, { generateUrl, headers, fetch });
    t.mock.timers.tick(5000);
    await assert.rejects(pending, { message: 'API 請求逾時（5 秒）' });
});

test('錯誤反射金鑰或回印 body 時不外洩', async () => {
    const key = 'test-only-secret', source = { ...channel, key };
    const body = JSON.stringify(buildGenerateBody(source, messages));
    for (const fetch of [
        async () => new Response(body, { status: 403 }),
        async () => Response.json({ error: { message: key } }),
        async () => { throw new Error(key); },
    ]) {
        await assert.rejects(requestChannel(source, messages, { generateUrl, headers, fetch }), error => {
            assert.ok(!error.message.includes(key) && !error.message.includes(body));
            return true;
        });
    }
});

test('上游錯誤保留診斷原文，只遮罩原始與 JSON 跳脫的金鑰', async () => {
    const key = 'test"only', detail = '"messages": Invalid authorization header';
    for (const [message, expected] of [
        [detail, detail],
        [detail + ' ' + key + ' ' + JSON.stringify(key), detail + ' *** "***"'],
    ]) {
        const fetch = async () => Response.json({ error: { message } });
        await assert.rejects(requestChannel({ ...channel, key }, messages, { generateUrl, headers, fetch }), { message: expected });
    }
});

test('模型 GET 依金鑰帶 Authorization 並排序 ID', async () => {
    for (const key of ['', 'test-only-secret']) {
        const fetch = async (url, init) => {
            assert.equal(url, channel.url + '/models');
            assert.equal(init.method, 'GET');
            assert.deepEqual(init.headers, key ? { Authorization: 'Bearer ' + key } : {});
            return Response.json({ object: 'list', data: [{ id: 'z' }, { id: 'a' }] });
        };
        assert.deepEqual(await listModels({ ...channel, key, url: channel.url + '/' }, { fetch }), ['a', 'z']);
    }
});

test('模型 HTTP 錯誤保留狀態碼且不回印憑證', async () => {
    const key = 'test-only-secret';
    const fetch = async () => new Response(key, { status: 401 });
    await assert.rejects(listModels({ ...channel, key }, { fetch }), { message: '401 無法取得模型清單' });
});
