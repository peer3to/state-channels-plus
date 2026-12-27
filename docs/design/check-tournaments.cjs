// Run with node docs/design/check-tournaments.cjs after installing the SDK dependencies.
// This model checks accounting and draw rules, not SDK proofs or poker execution.
const assert = require("node:assert/strict");
const { AbiCoder, keccak256, id } = require("ethers");
const abi = AbiCoder.defaultAbiCoder();
const seed = id("example tournament draw");
const capacity = 6;
const sum = (values) => values.reduce((a, b) => a + b, 0);

function draw(stacks, epoch) {
    const count = Math.ceil(stacks.size / capacity);
    if (stacks.size === 1) return { winner: stacks.keys().next().value };
    assert(count > 0);
    const tables = Array.from({ length: count }, () => []);
    const ordered = [...stacks].map(([entry, stack]) => ({
        entry,
        stack,
        key: keccak256(
            abi.encode(["bytes32", "uint256", "uint256"], [seed, epoch, entry])
        )
    }));
    ordered.sort((a, b) =>
        a.key < b.key ? -1 : a.key > b.key ? 1 : a.entry - b.entry
    );
    ordered.forEach(({ entry, stack }, index) =>
        tables[index % count].push([entry, stack])
    );
    return { tables };
}

function reconcile(opening, results, epoch) {
    const survivors = new Map();
    const used = new Set();
    assert.equal(results.length, opening.length);
    for (const { table, at, busted, carried } of results) {
        assert.equal(at, epoch);
        assert(opening[table] && !used.has(table));
        used.add(table);
        const ids = [...busted, ...carried.map(([entry]) => entry)];
        assert.equal(ids.length, new Set(ids).size);
        assert.deepEqual(new Set(ids), new Set(opening[table].keys()));
        assert.equal(
            sum(carried.map(([, amount]) => amount)),
            sum([...opening[table].values()])
        );
        for (const [entry, amount] of carried) {
            assert(
                Number.isSafeInteger(amount) &&
                    amount > 0 &&
                    !survivors.has(entry)
            );
            survivors.set(entry, amount);
        }
    }
    return survivors;
}

// Generate four distinct six-seat rosters and all 6^4 nonempty survivor counts.
// The particular survivors and stacks are examples, not exhaustive.
const original = new Map(Array.from({ length: 24 }, (_, i) => [i + 1, 10000]));
const opening = draw(original, 0).tables.map((rows) => new Map(rows));
function fixture(counts) {
    return counts.map((count, table) => {
        const entries = [...opening[table].keys()];
        return {
            table,
            at: 0,
            busted: entries.slice(count),
            carried: entries
                .slice(0, count)
                .map((entry) => [entry, 60000 / count])
        };
    });
}
const example = fixture([3, 5, 4, 6]);
const live = reconcile(opening, example, 0);
assert.equal(live.size, 18);
assert.equal(sum([...live.values()]), 240000);
const redraw = draw(live, 1);
assert.deepEqual(
    redraw.tables.map((t) => t.length),
    [6, 6, 6]
);
assert.deepEqual(
    draw(reconcile(opening, [...example].reverse(), 0), 1),
    redraw
);
assert.deepEqual(draw(new Map([[7, 240000]]), 3), { winner: 7 });
assert.throws(() => reconcile(opening, example.slice(1), 0));
assert.throws(() =>
    reconcile(opening, [example[0], ...example.slice(0, 3)], 0)
);
assert.throws(() => reconcile(opening, example, 1));
for (const change of [
    (rows) => {
        rows[0].carried[0][1] += 4000;
        rows[1].carried[0][1] -= 4000;
    },
    (rows) => {
        rows[0].busted[0] = rows[0].carried[0][0];
    },
    (rows) => {
        rows[0].carried[0][0] = rows[1].carried[0][0];
    },
    (rows) => {
        rows[0].carried[0][1] = 0;
        rows[0].carried[1][1] += 20000;
    }
]) {
    const rows = structuredClone(example);
    change(rows);
    assert.throws(() => reconcile(opening, rows, 0));
}
for (let i = 0; i < 6 ** 4; i++) {
    const counts = Array.from(
        { length: 4 },
        (_, j) => 1 + (Math.floor(i / 6 ** j) % 6)
    );
    const stacks = reconcile(opening, fixture(counts), 0);
    assert.equal(stacks.size, sum(counts));
    const { tables } = draw(stacks, 1);
    const sizes = tables.map((t) => t.length);
    assert.equal(tables.length, Math.ceil(stacks.size / 6));
    assert(Math.min(...sizes) >= 2 && Math.max(...sizes) <= 6);
    assert(Math.max(...sizes) - Math.min(...sizes) <= 1);
    assert.equal(tables.flat().length, stacks.size);
    assert.deepEqual(new Map(tables.flat()), stacks);
}

function awards(busts, remaining, prizes) {
    const sorted = [...busts].sort(
        (a, b) =>
            b.epoch - a.epoch ||
            b.hand - a.hand ||
            b.stack - a.stack ||
            a.entry - b.entry
    );
    const payments = new Map();
    for (let i = 0; i < sorted.length; ) {
        const first = sorted[i];
        let end = i + 1;
        while (
            end < sorted.length &&
            sorted[end].epoch === first.epoch &&
            sorted[end].hand === first.hand &&
            sorted[end].stack === first.stack
        )
            end++;
        const amount = sum(prizes.slice(remaining + i, remaining + end));
        for (let j = i; j < end; j++) {
            payments.set(
                sorted[j].entry,
                Math.floor(amount / (end - i)) +
                    Number(j - i < amount % (end - i))
            );
        }
        i = end;
    }
    return payments;
}
const a = { entry: 9, epoch: 2, hand: 3, stack: 5000 };
const b = { ...a, entry: 2 };
const prizes = [600, 450, 300, 200, 150, 100];
assert.deepEqual(
    [...awards([a, b], 5, prizes)],
    [
        [2, 50],
        [9, 50]
    ]
);
assert.deepEqual(
    [...awards([b, a], 5, [...prizes.slice(0, 5), 101])],
    [
        [2, 51],
        [9, 50]
    ]
);
for (const better of [
    { stack: 5001 },
    { hand: 4, stack: 1 },
    { epoch: 3, hand: 1, stack: 1 }
]) {
    assert.deepEqual(
        [...awards([b, { ...a, ...better }], 5, prizes)],
        [
            [9, 100],
            [2, 0]
        ]
    );
}
process.stdout.write(
    "1,296 survivor-count combinations passed. 18 survivors carry 240,000 chips to three tables.\nSource, epoch, roster, amount, ordering and tie checks passed.\n"
);
