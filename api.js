import { clamp } from './engine.js';

export const reasoningEfforts = ['auto', 'low', 'medium', 'high'];
const channelDefaults = {
    name: 'OpenCode', url: 'https://opencode.ai/zen/go/v1', key: '', model: '',
    temperature: 1, maxTokens: 8192, timeoutSec: 180, reasoningEffort: 'auto',
};
const errorTextLimit = 300;

export function createChannel(overrides = {}) {
    return normalizeChannel({ ...channelDefaults, ...overrides });
}

export function normalizeChannel(channel) {
    function number(field, min, max, scale = 1) {
        const raw = channel[field];
        const value = typeof raw === 'number' || (typeof raw === 'string' && raw.trim()) ? Number(raw) : NaN;
        if (!Number.isFinite(value)) return channelDefaults[field];
        return clamp(scale === 1 ? value : Math.round(value * scale), min * scale, max * scale) / scale;
    }
    return {
        id: String(channel.id || crypto.randomUUID()),
        name: String(channel.name ?? '').trim() || '未命名渠道',
        url: String(channel.url ?? '').trim().replace(/\/+$/, ''),
        key: String(channel.key ?? '').trim(), model: String(channel.model ?? '').trim(),
        temperature: number('temperature', 0, 2, 100),
        maxTokens: number('maxTokens', 1, 200000), timeoutSec: number('timeoutSec', 5, 1800),
        reasoningEffort: reasoningEfforts.includes(channel.reasoningEffort) ? channel.reasoningEffort : 'auto',
    };
}

export function buildGenerateBody(channel, messages) {
    const { url, model, temperature, maxTokens, key, reasoningEffort } = normalizeChannel(channel);
    return {
        chat_completion_source: 'custom', custom_url: url, model, messages, temperature,
        max_tokens: maxTokens, stream: false,
        custom_include_headers: key ? JSON.stringify({ Authorization: 'Bearer ' + key }) : '',
        custom_include_body: reasoningEffort === 'auto' ? '' : JSON.stringify({ reasoning_effort: reasoningEffort }),
    };
}

export function extractContent(json) {
    if (json?.error != null) throw new Error(json.error.message || 'API 回傳錯誤');
    const content = json?.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) throw new Error('API 回應沒有內容');
    return content;
}

function safeMessage(text, key) {
    if (!key) return text;
    const escapedKey = JSON.stringify(key).slice(1, -1);
    return text.replaceAll(escapedKey, '***').replaceAll(key, '***');
}

export async function requestChannel(channel, messages, { fetch, headers, generateUrl }) {
    const normalized = normalizeChannel(channel), { timeoutSec, key } = normalized;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutSec * 1000);
    try {
        const response = await fetch(generateUrl, {
            method: 'POST', headers, signal: controller.signal, body: JSON.stringify(buildGenerateBody(normalized, messages)),
        });
        if (!response.ok) {
            const detail = safeMessage(await response.text(), key).slice(0, errorTextLimit);
            throw new Error(response.status + ' ' + detail);
        }
        return extractContent(await response.json());
    } catch (error) {
        if (controller.signal.aborted) throw new Error(`API 請求逾時（${timeoutSec} 秒）`);
        throw new Error(safeMessage(error.message, key));
    } finally {
        clearTimeout(timer);
    }
}

export async function listModels(channel, { fetch }) {
    const { url, key } = normalizeChannel(channel);
    const headers = key ? { Authorization: 'Bearer ' + key } : {};
    try {
        const response = await fetch(url + '/models', { method: 'GET', headers });
        if (!response.ok) throw new Error(response.status + ' 無法取得模型清單');
        const json = await response.json();
        if (!Array.isArray(json?.data)) throw new Error(response.status + ' 模型清單格式錯誤');
        return json.data.map(model => model?.id).filter(id => typeof id === 'string' && id).sort();
    } catch (error) {
        throw new Error(safeMessage(error.message, key));
    }
}
