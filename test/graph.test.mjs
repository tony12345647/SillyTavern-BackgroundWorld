import test from 'node:test';
import assert from 'node:assert/strict';
import { computeLayout } from '../graph.js';

const bounds = { width: 640, height: 520, seed: 17 };
const ids = ['a', 'b', 'c', 'd'];
const edges = [{ a: 'a', b: 'b', ab: { affinity: -100 }, ba: { affinity: 85 }, intimacy: 95 }];

test('空圖、單一置中與雙節點，座標都在 40px 邊界內', () => {
    assert.deepEqual(computeLayout([], [], bounds), {});
    assert.deepEqual(computeLayout(['a'], [], bounds), { a: { x: 320, y: 260 } });
    for (const nodes of [ids.slice(0, 2), ids]) {
        for (const width of [80, 160, 640]) {
            const positions = computeLayout(nodes, edges, { ...bounds, width });
            assert.deepEqual(Object.keys(positions), nodes);
            for (const { x, y } of Object.values(positions)) {
                assert.ok(x >= 40 && x <= width - 40);
                assert.ok(y >= 40 && y <= bounds.height - 40);
            }
        }
    }
});

test('固定 seed 完全可重現，不同 seed 會改變初始位置', () => {
    assert.deepEqual(computeLayout(ids, edges, bounds), computeLayout(ids, edges, bounds));
    const initial = seed => computeLayout(ids, edges, { ...bounds, seed, iterations: 0 });
    assert.notDeepEqual(initial(17), initial(18));
});

test('雙向強好感與親密度拉近連線角色', () => {
    const distance = (p, a, b) => Math.hypot(p[a].x - p[b].x, p[a].y - p[b].y);
    const positions = computeLayout(ids, edges, bounds);
    assert.ok(distance(positions, 'a', 'b') < distance(positions, 'c', 'd'));
    assert.ok(distance(positions, 'a', 'b') < distance(computeLayout(ids, [], bounds), 'a', 'b'));
});
