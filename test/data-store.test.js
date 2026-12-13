const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createDataStore } = require("../data-store");

test("initializes seed data and persists updates across store instances", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "swiftcart-store-"));
    const filePath = path.join(directory, "swiftcart.json");
    try {
        const store = createDataStore(filePath);
        await store.initialize();
        assert.equal((await store.read()).products.length, 12);

        await store.mutate((state) => {
            state.products[0].stock -= 1;
            state.customers.push({ phone: "9876543210" });
        });

        const reopenedStore = createDataStore(filePath);
        await reopenedStore.initialize();
        const persisted = await reopenedStore.read();
        assert.equal(persisted.products[0].stock, 44);
        assert.equal(persisted.customers[0].phone, "9876543210");
    } finally {
        await fs.rm(directory, { recursive: true, force: true });
    }
});

test("serializes concurrent updates without losing changes", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "swiftcart-store-"));
    try {
        const store = createDataStore(path.join(directory, "swiftcart.json"));
        await store.initialize();
        await Promise.all(Array.from({ length: 10 }, () => store.mutate((state) => {
            state.products[0].stock -= 1;
        })));
        assert.equal((await store.read()).products[0].stock, 35);
    } finally {
        await fs.rm(directory, { recursive: true, force: true });
    }
});
