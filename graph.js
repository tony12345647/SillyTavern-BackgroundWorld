export const GRAPH_MARGIN = 40;

export function computeLayout(nodeIds, edges, { width, height, iterations = 300, seed = 1 }) {
    let state = seed >>> 0;
    function sample() {
        state = (Math.imul(1664525, state) + 1013904223) >>> 0;
        return state / 2 ** 32;
    }
    const center = { x: width / 2, y: height / 2 };
    if (nodeIds.length < 2) return Object.fromEntries(nodeIds.map(id => [id, center]));
    const points = nodeIds.map(() => ({
        x: GRAPH_MARGIN + sample() * (width - 2 * GRAPH_MARGIN),
        y: GRAPH_MARGIN + sample() * (height - 2 * GRAPH_MARGIN),
    }));
    const indices = new Map(nodeIds.map((id, i) => [id, i]));
    const springs = edges.map(({ a, b, ab, ba, intimacy }) => ({
        i: indices.get(a), j: indices.get(b),
        strength: (1 + (Math.abs(ab.affinity) + Math.abs(ba.affinity) + intimacy) / 100) * 0.04,
    }));
    for (let step = 0; step < iterations; step++) {
        const forces = points.map(p => ({ x: (center.x - p.x) * 0.025, y: (center.y - p.y) * 0.025 }));
        function pull(i, j, factor) {
            const x = (points[j].x - points[i].x) * factor;
            const y = (points[j].y - points[i].y) * factor;
            forces[i].x += x;
            forces[i].y += y;
            forces[j].x -= x;
            forces[j].y -= y;
        }
        for (let i = 0; i < points.length; i++) {
            for (let j = i + 1; j < points.length; j++) {
                const distance = Math.max(1, Math.hypot(points[i].x - points[j].x, points[i].y - points[j].y));
                pull(i, j, -60000 / distance ** 3);
            }
        }
        for (const { i, j, strength } of springs) pull(i, j, strength);
        const limit = 1 + 10 * (1 - step / iterations);
        for (const [i, p] of points.entries()) {
            const f = forces[i], scale = Math.min(1, limit / (Math.hypot(f.x, f.y) || 1));
            p.x = Math.min(width - GRAPH_MARGIN, Math.max(GRAPH_MARGIN, p.x + f.x * scale));
            p.y = Math.min(height - GRAPH_MARGIN, Math.max(GRAPH_MARGIN, p.y + f.y * scale));
        }
    }
    return Object.fromEntries(nodeIds.map((id, i) => [id, points[i]]));
}
