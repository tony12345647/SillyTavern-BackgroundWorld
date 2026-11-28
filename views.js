import { characterSummary, clamp, describeChanges, edgeTone, eventGroups, eventsToText, filterEvents, graphEdges, statuses } from './engine.js';
import { computeLayout, GRAPH_MARGIN } from './graph.js';

const GRAPH_HEIGHT = 520;
const AVATAR_RADIUS = 20;
const PAGE_SIZE = 20;

export function portrait(ctx, avatar) {
    return $('<img class="bgw-avatar" alt="" loading="lazy">').attr('src', ctx.getThumbnailUrl('avatar', avatar));
}

function summaryText(world, avatar, summary) {
    const name = id => world.participants[id].name;
    const ranked = list => list.map(r => `${name(r.avatar)}（${r.affinity}｜${statuses[r.status]}）`).join('、');
    const e = summary.lastEvent;
    const recent = e && `第 ${e.turn} 輪｜${name(e.a === avatar ? e.b : e.a)}｜${Array.from(e.summary).slice(0, 40).join('')}`;
    const $details = $('<div>');
    $('<b class="bgw-badge">').text(summary.partner ? '交往中：' + name(summary.partner) : '單身').appendTo($details);
    for (const [label, value] of [
        ['最喜歡', ranked(summary.likes)], ['最討厭', ranked(summary.dislikes)],
        ['被誰暗戀', summary.admirers.map(name).join('、')], ['前任', summary.exes.map(name).join('、')],
        ['平均被好感', summary.receivedAverage], ['互動次數', summary.eventCount], ['最近一次互動', recent],
    ]) $('<div>').text(label + '：' + (value === '' || value == null ? '—' : value)).appendTo($details);
    return $details;
}

function setupCards($pane, ctx, s, viewCharacter) {
    const $tools = $('<div class="bgw-row">').appendTo($pane);
    const $search = $('<input type="search" class="text_pole" placeholder="搜尋角色" aria-label="搜尋角色">').appendTo($tools);
    const $sort = $('<select class="text_pole" aria-label="排序">').appendTo($tools);
    for (const [key, label] of [['eventCount', '互動次數多→少'], ['name', '名字'], ['receivedAverage', '平均被好感高→低']]) {
        $sort.append(new Option(label, key));
    }
    const $cards = $('<div class="bgw-cards">').appendTo($pane);
    function render() {
        const world = s.world, query = $search.val().trim().toLocaleLowerCase(), order = $sort.val();
        const rows = Object.entries(world.participants).filter(([, p]) => p.name.toLocaleLowerCase().includes(query))
            .map(([avatar, p]) => ({ avatar, name: p.name, summary: characterSummary(world, avatar) }));
        rows.sort((a, b) => order === 'name' ? a.name.localeCompare(b.name) : b.summary[order] - a.summary[order]);
        $cards.empty();
        for (const { avatar, name, summary } of rows) {
            $('<article class="bgw-card">').append(
                $('<div class="bgw-row">').append(portrait(ctx, avatar), $('<strong>').text(name)),
                summaryText(world, avatar, summary),
                $('<button class="menu_button">在關係圖查看</button>').on('click', () => viewCharacter(avatar)),
            ).appendTo($cards);
        }
    }
    $search.on('input', render);
    $sort.on('change', render);
    return render;
}

function setupEvents($pane, ctx, s, worldChanged, download) {
    $pane.html(`<div class="bgw-row">
        <label>角色<select class="text_pole" name="avatar"></select></label>
        <label>對象<select class="text_pole" name="partner"></select></label>
        <label>關鍵字<input type="search" class="text_pole" name="query"></label>
        <label class="checkbox_label"><input type="checkbox" name="onlyStatusChanges">只看關係變化</label>
        <label>排序<select class="text_pole" name="order"><option value="desc">新到舊</option><option value="asc">舊到新</option></select></label>
        <button class="menu_button bgw-clear">清空事件</button><button class="menu_button bgw-text">匯出文字紀錄</button>
    </div><div class="bgw-events"></div><div class="bgw-row">
        <button class="menu_button bgw-prev">上一頁</button><span class="bgw-page"></span><button class="menu_button bgw-next">下一頁</button>
    </div>`);
    const field = key => $pane.find('[name="' + key + '"]');
    let page = 1;
    function filtered() {
        return filterEvents(s.world, {
            avatar: field('avatar').val(), partner: field('partner').val(), query: field('query').val(),
            order: field('order').val(), onlyStatusChanges: field('onlyStatusChanges').prop('checked'),
        });
    }
    function render() {
        const world = s.world, names = new Map(ctx.characters.map(c => [c.avatar, c.name]));
        const display = id => world.participants[id]?.name ?? names.get(id) ?? id;
        const ids = new Set([...Object.keys(world.participants), ...world.events.flatMap(e => [e.a, e.b])]);
        for (const key of ['avatar', 'partner']) {
            const $select = field(key), value = $select.val(), avatar = field('avatar').val();
            $select.empty().append(new Option('全部', ''));
            for (const id of ids) {
                if (key === 'partner' && (!avatar || id === avatar)) continue;
                $select.append(new Option(display(id), id));
            }
            $select.val(value || '');
            if ($select.val() === null) $select.val('');
            $select.prop('disabled', key === 'partner' && !avatar);
        }
        const events = filtered(), pages = Math.max(1, Math.ceil(events.length / PAGE_SIZE));
        page = Math.min(page, pages);
        const $list = $pane.find('.bgw-events').empty();
        for (const { title, entries } of eventGroups(events.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE))) {
            $('<h3>').text(title).appendTo($list);
            for (const e of entries) {
                const $remove = $('<button class="menu_button">刪除</button>').on('click', () => {
                    world.events = world.events.filter(item => item.id !== e.id);
                    worldChanged();
                });
                $('<article class="bgw-entry">').append($('<div>').append(
                    $('<div class="bgw-row">').append(portrait(ctx, e.a), $('<b>').text(display(e.a)), ' × ',
                        portrait(ctx, e.b), $('<b>').text(display(e.b))),
                    $('<div>').text(e.summary), $('<small>').text(describeChanges(world, e)),
                ), $remove).appendTo($list);
            }
        }
        $pane.find('.bgw-page').text(`第 ${page} / ${pages} 頁`);
        $pane.find('.bgw-prev').prop('disabled', page === 1);
        $pane.find('.bgw-next').prop('disabled', page === pages);
    }
    function resetPage() {
        page = 1;
        render();
    }
    field('avatar').on('change', () => field('partner').val(''));
    $pane.find('select, [type="checkbox"]').on('change', resetPage);
    field('query').on('input', resetPage);
    $pane.find('.bgw-prev').on('click', () => { page--; render(); });
    $pane.find('.bgw-next').on('click', () => { page++; render(); });
    $pane.find('.bgw-text').on('click', () => download(eventsToText(s.world, filtered()), 'text/plain;charset=utf-8', 'background-world-events.txt'));
    $pane.find('.bgw-clear').on('click', async () => {
        const answer = await ctx.Popup.show.confirm('清空事件', '確定清除所有事件？');
        if (answer === ctx.POPUP_RESULT.AFFIRMATIVE) {
            s.world.events = [];
            worldChanged();
        }
    });
    return render;
}

function setupGraph($pane, ctx, s) {
    $pane.addClass('bgw-graph').html(`<div class="bgw-row">
        <label class="checkbox_label"><input type="checkbox" checked>隱藏沒有互動的配對</label>
        <label>最低好感<input class="text_pole bgw-number" type="number" value="0" min="0" max="100"></label>
        <button class="menu_button">重新排列</button>
    </div><div class="bgw-row bgw-legend">
        <span class="bgw-love">心動</span><span class="bgw-friend">友好</span><span class="bgw-neutral">中性</span>
        <span class="bgw-hostile">敵意</span><span>♥ 交往中</span><span class="bgw-ex">前任</span>
    </div><div class="bgw-empty">至少要在『角色與關係』勾選兩位角色</div>
    <div class="bgw-network"><svg class="bgw-map" aria-label="關係圖"></svg><aside class="bgw-info"></aside></div>`);
    const svg = $pane.find('svg')[0], $info = $pane.find('aside');
    const $minimum = $pane.find('[type="number"]'), $hide = $pane.find('[type="checkbox"]');
    const pinned = new Map();
    let selected, width = 0, seed = 1;
    function element(tag, attrs, parent) {
        const el = document.createElementNS(svg.namespaceURI, tag);
        for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
        parent.appendChild(el);
        return el;
    }
    function render() {
        const world = s.world, ids = Object.keys(world.participants);
        $pane.find('.bgw-network').toggle(ids.length >= 2);
        $pane.find('.bgw-empty').toggle(ids.length < 2);
        if (!ids.includes(selected)) selected = undefined;
        if (ids.length < 2) return;
        width = svg.clientWidth;
        if (width < 2 * GRAPH_MARGIN) return;
        svg.setAttribute('viewBox', `0 0 ${width} ${GRAPH_HEIGHT}`);
        svg.replaceChildren();
        const edges = graphEdges(world, { minAffinity: Number($minimum.val()), hideStrangers: $hide.prop('checked') });
        const positions = computeLayout(ids, edges, { width, height: GRAPH_HEIGHT, seed });
        function bounded(x, y) {
            return { x: clamp(x, GRAPH_MARGIN, width - GRAPH_MARGIN), y: clamp(y, GRAPH_MARGIN, GRAPH_HEIGHT - GRAPH_MARGIN) };
        }
        for (const id of ids) {
            const p = pinned.get(id);
            if (p) positions[id] = bounded(p.x, p.y);
        }
        const defs = element('defs', {}, svg);
        const clip = element('clipPath', { id: 'bgw-avatar-clip' }, defs);
        element('circle', { r: AVATAR_RADIUS }, clip);
        for (const tone of ['love', 'friend', 'neutral', 'hostile', 'ex']) {
            const marker = element('marker', { id: 'bgw-arrow-' + tone, markerWidth: 8, markerHeight: 8,
                refX: 8, refY: 4, orient: 'auto', markerUnits: 'userSpaceOnUse' }, defs);
            element('path', { d: 'M0 0 L8 4 L0 8 Z', fill: `var(--bgw-${tone})` }, marker);
        }
        const lines = edges.map(({ a, b, ab, ba }) => {
            const group = element('g', {}, svg);
            const paths = [[a, b, ab], [b, a, ba]].map(([from, to, entry]) => {
                const tone = edgeTone(entry);
                const path = element('path', { fill: 'none', stroke: `var(--bgw-${tone})`,
                    'stroke-width': entry.status === 'dating' ? 5 : 1 + Math.abs(entry.affinity) / 25,
                    'marker-end': 'url(#bgw-arrow-' + tone + ')' }, group);
                if (entry.status === 'ex') path.setAttribute('stroke-dasharray', '6 4');
                element('title', {}, path).textContent = `${world.participants[from].name}→${world.participants[to].name} 好感 ${entry.affinity}｜${statuses[entry.status]}`;
                return path;
            });
            const heart = ab.status === 'dating' ? element('text', { class: 'bgw-heart' }, group) : null;
            if (heart) heart.textContent = '♥';
            return { a, b, paths, group, heart };
        });
        const dating = new Set(edges.filter(e => e.ab.status === 'dating').flatMap(e => [e.a, e.b]));
        const nodes = new Map();
        function select(id) {
            selected = id;
            for (const line of lines) {
                line.group.setAttribute('opacity', !id || line.a === id || line.b === id ? 1 : 0.15);
            }
            $info.empty();
            if (id) $info.append($('<strong>').text(world.participants[id].name), summaryText(world, id, characterSummary(world, id)));
        }
        function position() {
            for (const [id, node] of nodes) {
                const { x, y } = positions[id];
                node.setAttribute('transform', `translate(${x} ${y})`);
            }
            for (const { a, b, paths, heart } of lines) {
                const p = positions[a], q = positions[b];
                const mx = (p.x + q.x) / 2, my = (p.y + q.y) / 2;
                const dx = q.x - p.x, dy = q.y - p.y, distance = Math.hypot(dx, dy);
                const bend = Math.max(AVATAR_RADIUS * 2, distance * 0.18);
                for (const [i, path] of paths.entries()) {
                    const sign = i ? -1 : 1, start = i ? q : p, end = i ? p : q;
                    const cx = mx - sign * bend * dy / (distance || 1);
                    const cy = my + sign * bend * (distance ? dx / distance : 1);
                    const tip = center => {
                        const scale = (AVATAR_RADIUS + 4) / Math.hypot(cx - center.x, cy - center.y);
                        return `${center.x + (cx - center.x) * scale} ${center.y + (cy - center.y) * scale}`;
                    };
                    path.setAttribute('d', `M${tip(start)} Q${cx} ${cy} ${tip(end)}`);
                }
                if (heart) {
                    heart.setAttribute('x', mx);
                    heart.setAttribute('y', my);
                }
            }
        }
        for (const id of ids) {
            const node = element('g', { class: 'bgw-node', role: 'button', tabindex: 0, 'aria-label': world.participants[id].name }, svg);
            nodes.set(id, node);
            if (dating.has(id)) element('circle', { r: AVATAR_RADIUS + 2, class: 'bgw-ring' }, node);
            element('image', { href: ctx.getThumbnailUrl('avatar', id), x: -AVATAR_RADIUS, y: -AVATAR_RADIUS,
                width: AVATAR_RADIUS * 2, height: AVATAR_RADIUS * 2, preserveAspectRatio: 'xMidYMid slice',
                'clip-path': 'url(#bgw-avatar-clip)' }, node);
            element('text', { y: AVATAR_RADIUS + 15 }, node).textContent = world.participants[id].name;
            let drag;
            node.onpointerdown = e => {
                if (!e.isPrimary || e.button !== 0) return;
                node.setPointerCapture(e.pointerId);
                drag = { x: e.clientX, y: e.clientY, start: positions[id], moved: false };
            };
            node.onpointermove = e => {
                if (!drag || !node.hasPointerCapture(e.pointerId)) return;
                const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
                if (!drag.moved && Math.hypot(dx, dy) < 4) return;
                drag.moved = true;
                const scale = svg.getScreenCTM().a;
                positions[id] = bounded(drag.start.x + dx / scale, drag.start.y + dy / scale);
                pinned.set(id, positions[id]);
                position();
            };
            node.onpointerup = e => {
                if (drag && node.hasPointerCapture(e.pointerId) && !drag.moved) select(selected === id ? undefined : id);
                drag = undefined;
            };
            node.onlostpointercapture = () => { drag = undefined; };
            node.onkeydown = e => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    select(selected === id ? undefined : id);
                }
            };
        }
        svg.onclick = e => { if (e.target === svg) select(undefined); };
        position();
        select(selected);
    }
    $hide.on('change', render);
    $minimum.on('input', function () {
        if (this.value) this.value = clamp(this.valueAsNumber, 0, 100);
        render();
    });
    $pane.find('button').on('click', () => { pinned.clear(); seed++; render(); });
    const observer = new ResizeObserver(() => {
        if (svg.clientWidth && svg.clientWidth !== width) render();
    });
    observer.observe(svg);
    return { render, select: id => { selected = id; }, close: () => observer.disconnect() };
}

export function setupWorldViews($panes, ctx, s, showTab, worldChanged, download) {
    const graph = setupGraph($panes.graph, ctx, s);
    const cards = setupCards($panes.cards, ctx, s, id => {
        graph.select(id);
        showTab('graph');
    });
    const events = setupEvents($panes.events, ctx, s, worldChanged, download);
    return { graph: graph.render, cards, events, close: graph.close };
}
