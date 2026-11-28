import { extension_settings, extensionTypes, getContext } from '../../../extensions.js';
import { createChannel, listModels, normalizeChannel, reasoningEfforts, requestChannel } from './api.js';
import {
    applyTickResult, buildInjectionText, buildTickMessages, clamp, createWorld, defaults, describeChanges,
    editRelation, extensionFolderName, intimacy, parseTickResponse, pickPairs, relation, setParticipant, statuses, validateWorld,
} from './engine.js';

const MODULE_NAME = 'backgroundWorld';
const INJECT_KEY = 'BACKGROUND_WORLD';
const LOG = '[背景世界]';
const ERROR_INTERVAL = 60_000;
const VERSION_URL = '/api/extensions/version';
const UPDATE_URL = '/api/extensions/update';
const GENERATE_URL = '/api/backends/chat-completions/generate';
const IN_CHAT = 1;
const numericControls = {
    everyNTurns: ['每幾輪推進', 1, Number.MAX_SAFE_INTEGER], pairsPerTick: ['每輪互動組數', 1, Number.MAX_SAFE_INTEGER],
    maxTokens: ['回應上限 tokens', 1, Number.MAX_SAFE_INTEGER], maxDeltaPerEvent: ['單次變化上限', 0, 200],
    datingThreshold: ['交往門檻', -100, 100], injectDepth: ['注入深度', 0, 100],
    charInfoChars: ['每位角色資料字數', 0, Number.MAX_SAFE_INTEGER], maxEvents: ['保留事件數', 0, Number.MAX_SAFE_INTEGER],
    injectMaxRelations: ['注入關係數', 0, Number.MAX_SAFE_INTEGER], injectMaxEvents: ['注入事件數', 0, Number.MAX_SAFE_INTEGER],
};
const defaultSettings = { ...defaults, world: createWorld() };
const lastErrors = new Map();
let messageCount = 0, running = false, profileRefresh = 0, worldRevision = 0;
let $panel, redrawManager, $profilePane;
let checkingUpdate = false;

function settings() {
    if (!extension_settings[MODULE_NAME]) extension_settings[MODULE_NAME] = structuredClone(defaultSettings);
    const current = extension_settings[MODULE_NAME];
    for (const [key, value] of Object.entries(defaultSettings)) {
        if (current[key] === undefined) current[key] = structuredClone(value);
    }
    for (const [key, [, min, max]] of Object.entries(numericControls)) {
        const value = Number(current[key]);
        current[key] = current[key] !== '' && Number.isFinite(value) ? clamp(value, min, max) : defaults[key];
    }
    current.injectRole = clamp(Number(current.injectRole) || 0, 0, 2);
    current.apiSource = current.apiSource === 'profile' ? 'profile' : 'channel';
    current.channels = current.channels.map(normalizeChannel);
    if (!current.channels.some(channel => channel.id === current.activeChannelId)) {
        current.activeChannelId = current.channels[0]?.id ?? '';
    }
    return current;
}

function save() {
    getContext().saveSettingsDebounced();
}

function refreshInjection() {
    const ctx = getContext(), s = settings();
    const focus = ctx.groupId != null
        ? ctx.groups.find(group => String(group.id) === String(ctx.groupId))?.members ?? []
        : [ctx.characters[ctx.characterId]?.avatar];
    const text = s.enabled && s.injectEnabled ? buildInjectionText(s.world, focus.filter(Boolean), s) : '';
    ctx.setExtensionPrompt(INJECT_KEY, text, IN_CHAT, s.injectDepth, false, s.injectRole);
}

function worldChanged() {
    worldRevision++;
    save();
    refreshInjection();
    $panel.find('.bgw-state').text('第 ' + settings().world.turn + ' 輪');
    redrawManager?.();
}

function reportError(message, error) {
    console.error(LOG, error);
    if (Date.now() - (lastErrors.get(message) ?? -Infinity) >= ERROR_INTERVAL) {
        lastErrors.set(message, Date.now());
        toastr.error(message, '', { escapeHtml: true });
    }
}

async function readExtensionResponse(response) {
    if (!response.ok) throw new Error(response.status + ' ' + await response.text());
    return response.json();
}

async function checkForUpdate(manual) {
    if (checkingUpdate) return;
    checkingUpdate = true;
    const $button = $panel.find('.bgw-update').prop('disabled', true).text('檢查中…');
    const $state = $panel.find('.bgw-update-state');
    try {
        const extensionName = extensionFolderName(import.meta.url);
        if (!extensionName) {
            $state.text('無法判斷插件資料夾，略過自動更新');
            return;
        }
        const global = extensionTypes['third-party/' + extensionName] === 'global';
        const request = {
            method: 'POST', headers: getContext().getRequestHeaders(),
            body: JSON.stringify({ extensionName, global }),
        };
        const version = await readExtensionResponse(await fetch(VERSION_URL, request));
        if (version.currentCommitHash === '') {
            $state.text('手動安裝的版本無法自動更新，請用『安裝擴充功能』貼上 GitHub 網址重新安裝');
            return;
        }
        if (version.isUpToDate) {
            const message = '已是最新版（' + version.currentCommitHash.slice(0, 7) + '）';
            $state.text(message);
            if (manual) toastr.info(message);
            return;
        }
        const response = await fetch(UPDATE_URL, request);
        if (response.status === 403) {
            $state.text('有新版本，但全域擴充需要管理員更新');
            return;
        }
        const { shortCommitHash } = await readExtensionResponse(response);
        const message = `背景世界已更新到 ${shortCommitHash}，請重新整理頁面以套用新版`;
        $state.text(message);
        toastr.success(message);
    } catch (error) {
        const message = '檢查更新失敗';
        $state.text(message);
        if (manual) reportError(message, error);
        else console.error(LOG, error);
    } finally {
        checkingUpdate = false;
        $button.prop('disabled', false).text('檢查更新');
    }
}

async function supportedProfiles() {
    const service = getContext().ConnectionManagerRequestService;
    if (!service) throw new Error('缺少 ConnectionManagerRequestService');
    return await service.getSupportedProfiles();
}

async function refreshProfiles() {
    const version = ++profileRefresh;
    if (!$profilePane || settings().apiSource !== 'profile') return;
    const $select = $profilePane.find('[name="profileId"]');
    const $reason = $profilePane.find('.bgw-profile-reason');
    try {
        const profiles = await supportedProfiles();
        if (version !== profileRefresh) return;
        $select.empty().append(new Option('（未選擇）', '')).prop('disabled', false);
        for (const profile of profiles) $select.append(new Option(profile.name, profile.id));
        const id = settings().profileId;
        const missing = id && !profiles.some(profile => profile.id === id);
        $select.val(missing ? '' : id);
        $reason.text(missing ? '找不到可用的連線設定檔，請重新選擇。' : '');
    } catch (error) {
        if (version !== profileRefresh) return;
        const message = '連線設定檔管理器無法使用，請確認已啟用。';
        $select.empty().append(new Option('（未選擇）', '')).prop('disabled', true);
        $reason.text(message);
        if (settings().enabled) reportError(message, error);
        else console.error(LOG, error);
    }
}

async function characterInfo(ctx, avatar) {
    const index = ctx.characters.findIndex(character => character.avatar === avatar);
    if (index < 0) return null;
    if (ctx.unshallowCharacter) await ctx.unshallowCharacter(index);
    const character = ctx.characters.find(entry => entry.avatar === avatar);
    return character && { name: character.name, info: [character.description, character.personality].filter(Boolean).join('\n') };
}

function sendChannel(channel, messages) {
    return requestChannel(channel, messages, {
        generateUrl: GENERATE_URL, headers: getContext().getRequestHeaders(), fetch: window.fetch.bind(window),
    });
}

async function runTick() {
    if (running) return;
    running = true;
    const $button = $panel.find('.bgw-tick').prop('disabled', true).text('推進中…');
    const $state = $panel.find('.bgw-state');
    let failure = '背景世界推進失敗。';
    try {
        const ctx = getContext(), s = settings(), revision = worldRevision;
        const options = { ...s };
        const channel = options.channels.find(entry => entry.id === options.activeChannelId);
        if (options.apiSource === 'profile') {
            failure = '連線設定檔管理器無法使用，請確認已啟用。';
            const profiles = await supportedProfiles();
            if (!options.profileId || !profiles.some(p => p.id === options.profileId)) {
                failure = options.profileId ? '找不到可用的連線設定檔，請重新選擇。' : '請先選擇背景世界的連線設定檔。';
                throw new Error(failure);
            }
        } else if (!channel?.url || !channel.model) {
            failure = '請先在背景世界主視窗的『API 渠道』設定渠道與模型。';
            throw new Error(failure);
        }
        failure = '無法讀取背景世界的角色資料。';
        const pairs = pickPairs(s.world, options.pairsPerTick, Math.random);
        const inputs = [], warnings = [], cards = new Map();
        for (const { a, b } of pairs) {
            for (const avatar of [a, b]) {
                if (!cards.has(avatar)) cards.set(avatar, await characterInfo(ctx, avatar));
            }
            const first = cards.get(a), second = cards.get(b);
            if (first && second) {
                inputs.push({ a, b, nameA: first.name, nameB: second.name, infoA: first.info, infoB: second.info });
            } else {
                warnings.push('略過已刪除角色的配對：' + a + '、' + b);
            }
        }
        if (!inputs.length) {
            if (warnings.length) console.warn(LOG, warnings);
            $state.text('沒有可互動的角色配對｜警告 ' + warnings.length);
            return;
        }
        const messages = buildTickMessages(s.world, inputs, options);
        let content;
        if (options.apiSource === 'profile') {
            failure = '背景世界的 API 請求失敗，請檢查連線設定檔。';
            const response = await ctx.ConnectionManagerRequestService.sendRequest(options.profileId, messages, options.maxTokens,
                { stream: false, extractData: true, includePreset: true });
            content = response.content;
        } else {
            failure = '背景世界的 API 請求失敗：';
            content = await sendChannel(channel, messages);
        }
        failure = '無法解析背景世界的回應，請檢查模型輸出。';
        const parsed = parseTickResponse(content, inputs.length);
        if (!parsed.ok) throw parsed.cause;
        if (revision !== worldRevision) {
            $state.text('世界資料已變更，本輪結果已捨棄。');
            return;
        }
        // 等待模型期間可匯入或手動編輯世界；只提交同一版本的完整結果。
        const next = structuredClone(s.world);
        parsed.warnings.push(...warnings);
        failure = '無法套用背景世界的事件。';
        const now = new Date();
        const added = applyTickResult(next, inputs, parsed, options, now);
        s.world = next;
        worldChanged();
        if (parsed.warnings.length) console.warn(LOG, parsed.warnings);
        $state.text(`第 ${next.turn} 輪｜${now.toLocaleString()}｜新增 ${added.length} 件事｜警告 ${parsed.warnings.length}`);
        if (s.notifyOnTick) toastr.info('背景世界：新增 ' + added.length + ' 件事');
    } catch (error) {
        if (failure === '背景世界的 API 請求失敗：') failure += error.message;
        $state.text(failure);
        reportError(failure, error);
    } finally {
        running = false;
        $button.prop('disabled', false).text('立即推進一輪');
    }
}

function onMessage(id, type) {
    const s = settings(), message = getContext().chat[id];
    if (!s.enabled || ['swipe', 'quiet', 'impersonate', 'first_message', 'continue'].includes(type) || !message || message.is_user || message.is_system) return;
    messageCount++;
    if (!running && messageCount >= s.everyNTurns) {
        messageCount = 0;
        runTick().catch(error => reportError('背景世界推進失敗。', error));
    }
}

const panelHtml = `
<div class="bgw-settings"><div class="inline-drawer">
    <div class="inline-drawer-toggle inline-drawer-header">
        <b>背景世界</b><div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
    </div>
    <div class="inline-drawer-content">
        <label class="checkbox_label"><input type="checkbox" name="enabled">啟用</label>
        <label class="checkbox_label"><input type="checkbox" name="notifyOnTick">推進時提示</label>
        <hr class="sysHR">
        ${Object.entries(numericControls).map(([key, [label, min, max]]) =>
            `<label class="bgw-row">${label}<input class="text_pole bgw-number" type="number" name="${key}" min="${min}" max="${max}"></label>`).join('')}
        <label class="checkbox_label"><input type="checkbox" name="allowMultipleDating">允許多重交往</label>
        <hr class="sysHR">
        <label class="checkbox_label"><input type="checkbox" name="injectEnabled">注入開關</label>
        <label>注入角色<select class="text_pole" name="injectRole"><option value="0">system</option><option value="1">user</option><option value="2">assistant</option></select></label>
        <label>提示詞模板<textarea class="text_pole" name="tickPrompt" rows="4"></textarea></label>
        <div class="bgw-row"><button class="menu_button bgw-manage">開啟背景世界</button><button class="menu_button bgw-tick">立即推進一輪</button></div>
        <div class="bgw-state" role="status"></div>
        <hr class="sysHR">
        <label class="checkbox_label"><input type="checkbox" name="autoUpdate">啟動時自動更新</label>
        <button class="menu_button bgw-update">檢查更新</button>
        <div class="bgw-update-state" role="status"></div>
    </div>
</div></div>`;

const managerHtml = `
<div class="bgw-manager">
    <h3>參與角色</h3><input class="text_pole bgw-search" type="search" aria-label="搜尋角色" placeholder="搜尋角色">
    <div class="bgw-characters"></div><hr class="sysHR">
    <h3>關係</h3><label>參與角色<select class="text_pole bgw-focus"></select></label>
    <div class="bgw-scroll"><table><thead><tr><th>對象 Y</th><th>X→Y 好感</th><th>X→Y 狀態</th><th>Y→X 好感</th><th>Y→X 狀態</th><th>親密度</th></tr></thead><tbody></tbody></table></div>
    <h3>事件紀錄</h3><button class="menu_button bgw-clear">清空事件</button><div class="bgw-events"></div>
    <hr class="sysHR"><div class="bgw-row"><button class="menu_button bgw-export">匯出 JSON</button>
    <label class="menu_button">匯入 JSON<input type="file" class="bgw-import" accept=".json,application/json" hidden></label>
    <button class="menu_button bgw-reset">重置世界</button></div>
</div>`;

function downloadWorld(world) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(world, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'background-world.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
}

function relationRow(s, x, y) {
    const $row = $('<tr>').append($('<th>').text(s.world.participants[y].name));
    function cell(from, to, field, value) {
        let $input;
        if (field === 'status') {
            $input = $('<select class="text_pole">');
            for (const [key, label] of Object.entries(statuses)) $input.append(new Option(label, key));
        } else {
            $input = $('<input class="text_pole bgw-number" type="number">').attr({ min: field === 'intimacy' ? 0 : -100, max: 100 });
        }
        $input.val(value).on('change', function () {
            if (field !== 'status' && !Number.isFinite(this.valueAsNumber)) {
                $input.val(value);
                return;
            }
            const rejected = editRelation(s.world, from, to, field, field === 'status' ? this.value : this.valueAsNumber, s);
            if (rejected) {
                toastr.warning('其中一方已有交往對象。');
                $input.val(value);
            } else worldChanged();
        });
        $row.append($('<td>').append($input));
    }
    for (const [from, to] of [[x, y], [y, x]]) {
        const entry = relation(s.world, from, to);
        cell(from, to, 'affinity', entry.affinity);
        cell(from, to, 'status', entry.status);
    }
    cell(x, y, 'intimacy', intimacy(s.world, x, y));
    return $row;
}

const apiHtml = `
<div class="bgw-api">
    <h3>API 來源</h3>
    <label class="checkbox_label"><input type="radio" name="bgw-source" value="channel">自訂 API 渠道（OpenAI 相容，例如 OpenCode）</label>
    <label class="checkbox_label"><input type="radio" name="bgw-source" value="profile">ST 連線設定檔</label>
    <div class="bgw-profile">
        <label>連線設定檔<select class="text_pole" name="profileId"></select></label>
        <div class="bgw-profile-reason"></div>
    </div>
    <div class="bgw-channels"><div class="bgw-channel-list">
        <div class="bgw-channel-names"></div><button class="menu_button bgw-add">新增渠道</button>
        <button class="menu_button bgw-delete">刪除</button><button class="menu_button bgw-activate">設為使用中</button>
    </div><div class="bgw-editor"></div></div>
</div>`;

const editorHtml = `
<label>渠道名<input class="text_pole" name="name"></label>
<label>API 地址<input class="text_pole" name="url"></label>
<div class="bgw-row"><label>API 金鑰<input class="text_pole" name="key" type="password" autocomplete="off"></label>
    <button class="menu_button fa-solid fa-eye bgw-eye" aria-label="顯示金鑰"></button></div>
<div class="bgw-row"><label>模型<input class="text_pole" name="model" list="bgw-models"></label><datalist id="bgw-models"></datalist>
    <button class="menu_button fa-solid fa-rotate bgw-models" aria-label="重新整理模型"></button></div>
<div class="bgw-row"><label>溫度<input class="text_pole" type="number" name="temperature" step="0.01"></label>
    <label>最大 token<input class="text_pole" type="number" name="maxTokens"></label></div>
<div class="bgw-row"><label>超時(秒)<input class="text_pole" type="number" name="timeoutSec"></label>
    <label>思考強度<select class="text_pole" name="reasoningEffort"></select></label></div>
<button class="menu_button bgw-test">測試連線</button><div class="bgw-test-result" role="status"></div>`;

function setupApiPane($api, s) {
    const $names = $api.find('.bgw-channel-names'), $editor = $api.find('.bgw-editor');
    let selectedId = s.activeChannelId, modelRequest = 0;
    const pendingTests = new Set();
    const selected = () => s.channels.find(channel => channel.id === selectedId);
    function renderNames() {
        $names.empty();
        for (const channel of s.channels) {
            const active = channel.id === s.activeChannelId;
            $('<button class="menu_button">').text(channel.name + (active ? '（使用中）' : ''))
                .toggleClass('bgw-tab-active', channel.id === selectedId).appendTo($names).on('click', () => {
                    selectedId = channel.id;
                    renderEditor();
                });
        }
        if (!s.channels.length) $names.text('尚未設定渠道');
        $api.find('.bgw-delete, .bgw-activate').toggle(Boolean(selected()));
        $api.find('.bgw-activate').prop('disabled', selectedId === s.activeChannelId);
    }
    function renderEditor() {
        modelRequest++;
        renderNames();
        const channel = selected();
        $editor.empty().toggle(Boolean(channel));
        if (!channel) return;
        $editor.html(editorHtml);
        const $effort = $editor.find('[name="reasoningEffort"]');
        for (const effort of reasoningEfforts) $effort.append(new Option(effort, effort));
        $editor.find('[name]').each(function () { this.value = channel[this.name]; });
        $editor.find('.bgw-test').prop('disabled', pendingTests.has(channel.id));
    }
    $editor.on('input change', '[name]', function (event) {
        const index = s.channels.findIndex(channel => channel.id === selectedId);
        const channel = normalizeChannel({ ...s.channels[index], [this.name]: this.value });
        s.channels[index] = channel;
        // 編輯中保留小數點與空格，完成欄位後顯示實際儲存值。
        if (event.type === 'change') this.value = channel[this.name];
        if (this.name === 'name') renderNames();
        if (this.name === 'url' || this.name === 'key') {
            modelRequest++;
            $editor.find('datalist').empty();
        }
        save();
    });
    $editor.on('click', '.bgw-eye', function () {
        const $key = $editor.find('[name="key"]'), reveal = $key.attr('type') === 'password';
        $key.attr('type', reveal ? 'text' : 'password');
        $(this).toggleClass('fa-eye', !reveal).toggleClass('fa-eye-slash', reveal).attr('aria-label', reveal ? '隱藏金鑰' : '顯示金鑰');
    });
    $editor.on('click', '.bgw-models', async () => {
        const version = ++modelRequest;
        try {
            const ids = await listModels(selected(), { fetch: window.fetch.bind(window) });
            if (version !== modelRequest || !$editor[0].isConnected) return;
            const $list = $editor.find('datalist').empty();
            for (const id of ids) $list.append(new Option(id, id));
            toastr.success(`取得 ${ids.length} 個模型`);
        } catch (error) {
            if (version === modelRequest && $editor[0].isConnected) toastr.error(error.message + '，可手動輸入模型。', '', { escapeHtml: true });
        }
    });
    $editor.on('click', '.bgw-test', async function () {
        const channel = selected(), start = Date.now();
        pendingTests.add(channel.id);
        $(this).prop('disabled', true);
        $editor.find('.bgw-test-result').empty();
        let result;
        try {
            const reply = await sendChannel(channel, [{ role: 'user', content: '請只回覆「OK」' }]);
            result = `成功（${((Date.now() - start) / 1000).toFixed(1)} 秒）：${Array.from(reply).slice(0, 50).join('')}`;
        } catch (error) {
            result = '測試連線失敗：' + error.message;
        } finally {
            pendingTests.delete(channel.id);
            if (selectedId === channel.id) {
                $editor.find('.bgw-test-result').text(result);
                $editor.find('.bgw-test').prop('disabled', false);
            }
        }
    });
    $api.find('.bgw-add').on('click', () => {
        const channel = createChannel();
        s.channels.push(channel);
        selectedId = channel.id;
        if (!s.activeChannelId) s.activeChannelId = selectedId;
        save();
        renderEditor();
    });
    $api.find('.bgw-delete').on('click', async () => {
        const id = selectedId, ctx = getContext();
        const answer = await ctx.Popup.show.confirm('刪除渠道', '確定刪除選中的渠道？');
        if (answer !== ctx.POPUP_RESULT.AFFIRMATIVE) return;
        s.channels = s.channels.filter(channel => channel.id !== id);
        selectedId = settings().activeChannelId;
        save();
        renderEditor();
    });
    $api.find('.bgw-activate').on('click', () => {
        s.activeChannelId = selectedId;
        save();
        renderNames();
    });
    $profilePane = $api.find('.bgw-profile');
    $profilePane.find('select').on('change', function () { s.profileId = this.value; save(); });
    function showSource() {
        const profile = s.apiSource === 'profile';
        $api.find('[name="bgw-source"]').val([s.apiSource]);
        $profilePane.toggle(profile);
        $api.find('.bgw-channels').toggle(!profile);
        refreshProfiles();
    }
    $api.find('[name="bgw-source"]').on('change', function () {
        s.apiSource = this.value;
        save();
        showSource();
    });
    renderEditor();
    showSource();
}

async function openMainWindow(tab = 'relations') {
    if (redrawManager) return;
    const ctx = getContext(), s = settings(), $manager = $(managerHtml);
    const $window = $('<div class="bgw-window">'), $tabs = $('<div class="bgw-row">').appendTo($window);
    const $api = $(apiHtml);
    $window.append($manager, $api);
    function showTab(name) {
        $manager.toggle(name === 'relations');
        $api.toggle(name === 'api');
        $tabs.children().each(function () { $(this).toggleClass('bgw-tab-active', this.value === name); });
    }
    for (const [name, label] of [['relations', '角色與關係'], ['api', 'API 渠道']]) {
        $('<button class="menu_button">').val(name).text(label).appendTo($tabs).on('click', () => showTab(name));
    }
    const $focus = $manager.find('.bgw-focus'), $search = $manager.find('.bgw-search');
    function characters() {
        const $list = $manager.find('.bgw-characters').empty();
        const query = $search.val().trim().toLocaleLowerCase();
        for (const { avatar, name } of ctx.characters) {
            if (!(name + ' ' + avatar).toLocaleLowerCase().includes(query)) continue;
            const $check = $('<input type="checkbox">').prop('checked', Object.hasOwn(s.world.participants, avatar));
            $check.on('change', () => {
                setParticipant(s.world, avatar, name, $check.prop('checked'));
                worldChanged();
            });
            const $image = $('<img class="bgw-avatar" alt="" loading="lazy">').attr('src', ctx.getThumbnailUrl('avatar', avatar));
            $list.append($('<label class="checkbox_label">').append($check, $image, document.createTextNode(name)));
        }
    }
    function render() {
        characters();
        const world = s.world, selected = $focus.val();
        $focus.empty();
        for (const [id, participant] of Object.entries(world.participants)) $focus.append(new Option(participant.name, id));
        if (Object.hasOwn(world.participants, selected)) $focus.val(selected);
        const x = $focus.val(), $rows = $manager.find('tbody').empty();
        for (const y of Object.keys(world.participants)) {
            if (x !== y) $rows.append(relationRow(s, x, y));
        }
        const $events = $manager.find('.bgw-events').empty();
        const display = avatar => world.participants[avatar]?.name ?? ctx.characters.find(c => c.avatar === avatar)?.name ?? avatar;
        for (const event of [...world.events].reverse()) {
            const $entry = $('<div>').append($('<b>').text(`第 ${event.turn} 輪｜${new Date(event.time).toLocaleString()}｜${display(event.a)}、${display(event.b)}`));
            const $remove = $('<button class="menu_button">刪除</button>').on('click', () => {
                world.events = world.events.filter(e => e.id !== event.id);
                worldChanged();
            });
            $events.append($entry.append($('<div>').text(event.summary), $('<small>').text(describeChanges(world, event)), $remove));
        }
    }
    $search.on('input', characters);
    $focus.on('change', render);
    $manager.find('.bgw-clear').on('click', () => { s.world.events = []; worldChanged(); });
    $manager.find('.bgw-export').on('click', () => downloadWorld(s.world));
    $manager.find('.bgw-import').on('change', async function () {
        const file = this.files[0];
        if (!file) return;
        try {
            const world = JSON.parse(await file.text());
            const result = validateWorld(world);
            if (!result.ok) throw new Error(result.error);
            s.world = world;
            worldChanged();
        } catch (error) {
            console.error(LOG, error);
            toastr.error(error instanceof SyntaxError ? '匯入失敗：JSON 格式錯誤。' : '匯入失敗：' + error.message, '', { escapeHtml: true });
        } finally {
            this.value = '';
        }
    });
    $manager.find('.bgw-reset').on('click', async () => {
        const answer = await ctx.Popup.show.confirm('重置世界', '確定清除所有參與角色、關係和事件？');
        if (answer === ctx.POPUP_RESULT.AFFIRMATIVE) {
            s.world = createWorld();
            worldChanged();
        }
    });
    redrawManager = render;
    try {
        setupApiPane($api, s);
        showTab(tab);
        render();
        await ctx.callGenericPopup($window, ctx.POPUP_TYPE.TEXT, '', { wide: true, large: true, okButton: '關閉' });
    } finally {
        profileRefresh++;
        $profilePane = undefined;
        redrawManager = undefined;
    }
}

jQuery(() => {
    const ctx = getContext(), s = settings();
    $panel = $(panelHtml).appendTo('#extensions_settings2');
    $panel.find('[name]').each(function () {
        if (this.type === 'checkbox') this.checked = s[this.name];
        else this.value = s[this.name];
    }).on('change', function () {
        s[this.name] = this.type === 'checkbox' ? this.checked : this.value;
        settings();
        if (this.type === 'number') this.value = s[this.name];
        if (this.name === 'enabled') messageCount = 0;
        save();
        refreshInjection();
    });
    $panel.find('.bgw-state').text('第 ' + s.world.turn + ' 輪');
    $panel.find('.bgw-update').on('click', () => checkForUpdate(true).catch(error => reportError('檢查更新失敗', error)));
    const openWindow = () => openMainWindow().catch(error => reportError('無法開啟背景世界。', error));
    $panel.find('.bgw-manage').on('click', openWindow);
    $('<div class="list-group-item flex-container flexGap5"><div class="fa-solid fa-earth-asia extensionsMenuExtensionButton"></div>背景世界</div>')
        .appendTo('#extensionsMenu').on('click', openWindow);
    $panel.find('.bgw-tick').on('click', () => runTick().catch(error => reportError('背景世界推進失敗。', error)));
    const { eventSource, eventTypes } = ctx;
    eventSource.on(eventTypes.MESSAGE_RECEIVED, onMessage);
    eventSource.on(eventTypes.CHAT_CHANGED, refreshInjection);
    eventSource.on(eventTypes.GENERATION_STARTED, refreshInjection);
    for (const event of ['CONNECTION_PROFILE_CREATED', 'CONNECTION_PROFILE_UPDATED', 'CONNECTION_PROFILE_DELETED']) {
        eventSource.on(eventTypes[event], refreshProfiles);
    }
    ctx.SlashCommandParser.addCommandObject(ctx.SlashCommand.fromProps({
        name: 'bgworld-tick', helpString: '立即推進一輪背景世界。',
        callback: async () => { await runTick(); return ''; },
    }));
    ctx.SlashCommandParser.addCommandObject(ctx.SlashCommand.fromProps({
        name: 'bgworld', helpString: '開啟背景世界主視窗。',
        callback: async () => { await openWindow(); return ''; },
    }));
    refreshInjection();
    if (s.autoUpdate) checkForUpdate(false).catch(error => console.error(LOG, error));
});
