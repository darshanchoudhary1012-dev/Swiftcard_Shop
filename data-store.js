const fs = require("node:fs/promises");
const path = require("node:path");

const initialState = {
    version: 1,
    hubs: [
        { id: "ind-04", name: "Vijay Nagar Hub #IND-04", location: "Scheme 54, Indore", orders: 46, riders: 22, load: 91, status: "SURGE" },
        { id: "ind-02", name: "Palasia Hub #IND-02", location: "Old Palasia, Indore", orders: 28, riders: 18, load: 62, status: "NORMAL" },
        { id: "ind-07", name: "Bhawarkua Hub #IND-07", location: "Bhawarkua Square, Indore", orders: 52, riders: 19, load: 84, status: "HEAVY" },
        { id: "ind-09", name: "Super Corridor Hub #IND-09", location: "TCS Square, Indore", orders: 16, riders: 9, load: 48, status: "NORMAL" }
    ],
    products: [
        { id: 1, name: "Fresh Farm Onions (Pyaz)", category: "produce", weight: "1 kg", price: 35, stock: 45, aisle: "A1-Bin02", imageUrl: "https://images.unsplash.com/photo-1618512496248-a07fe83aa8cb?auto=format&fit=crop&w=400&q=80" },
        { id: 2, name: "Ripe Red Local Tomatoes", category: "produce", weight: "500 g", price: 25, stock: 60, aisle: "A1-Bin03", imageUrl: "https://images.unsplash.com/photo-1592924357228-91a4daadcfea?auto=format&fit=crop&w=400&q=80" },
        { id: 3, name: "Amul Taaza Milk Carton", category: "dairy", weight: "500 ml", price: 27, stock: 14, aisle: "Cold-PU04", imageUrl: "https://images.unsplash.com/photo-1550583724-b2692b85b150?auto=format&fit=crop&w=400&q=80" },
        { id: 4, name: "Britannia Whole Wheat Bread", category: "dairy", weight: "400 g", price: 40, stock: 18, aisle: "A2-Bin01", imageUrl: "https://images.unsplash.com/photo-1509440159596-0249088772ff?auto=format&fit=crop&w=400&q=80" },
        { id: 5, name: "Amul Salted Table Butter", category: "dairy", weight: "100 g", price: 58, stock: 22, aisle: "Cold-PU01", imageUrl: "https://images.unsplash.com/photo-1589985270826-4b7bb135bc9d?auto=format&fit=crop&w=400&q=80" },
        { id: 6, name: "Brown Farm Fresh Eggs", category: "meat", weight: "6 Pack", price: 52, stock: 11, aisle: "A3-Bin08", imageUrl: "https://images.unsplash.com/photo-1582722872445-44dc5f7e3c8f?auto=format&fit=crop&w=400&q=80" },
        { id: 7, name: "Lay's India's Magic Masala", category: "snacks", weight: "50 g", price: 20, stock: 80, aisle: "A4-Bin12", imageUrl: "https://images.unsplash.com/photo-1566478989037-eec170784d0b?auto=format&fit=crop&w=400&q=80" },
        { id: 8, name: "Haldiram Ratlami Bhujia Sev", category: "snacks", weight: "200 g", price: 55, stock: 35, aisle: "A4-Bin14", imageUrl: "https://images.unsplash.com/photo-1601050690597-df0568f70950?auto=format&fit=crop&w=400&q=80" },
        { id: 9, name: "Coca Cola Chilled Bottle", category: "drinks", weight: "750 ml", price: 40, stock: 25, aisle: "Cold-DR02", imageUrl: "https://images.unsplash.com/photo-1622483767028-3f66f32aef97?auto=format&fit=crop&w=400&q=80" },
        { id: 10, name: "Fresh Curry Cut Chicken", category: "meat", weight: "500 g", price: 165, stock: 9, aisle: "Cold-MT01", imageUrl: "https://images.unsplash.com/photo-1604503468506-a8da13d82791?auto=format&fit=crop&w=400&q=80" },
        { id: 11, name: "Fresh Robusta Bananas", category: "produce", weight: "6 pcs", price: 38, stock: 50, aisle: "A1-Bin04", imageUrl: "https://images.unsplash.com/photo-1571771894821-ce9b6c11b08e?auto=format&fit=crop&w=400&q=80" },
        { id: 12, name: "Dark Choco Chip Cookies", category: "snacks", weight: "120 g", price: 35, stock: 50, aisle: "A4-Bin16", imageUrl: "https://images.unsplash.com/photo-1558961363-fa8fdf82db35?auto=format&fit=crop&w=400&q=80" }
    ],
    customers: [],
    orders: [],
    purchaseOrders: []
};

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

function isValidState(state) {
    return state && state.version === 1 &&
        ["hubs", "products", "customers", "orders", "purchaseOrders"]
            .every((key) => Array.isArray(state[key]));
}

function createDataStore(filePath = process.env.DATA_FILE || path.join(__dirname, "data", "swiftcart.json")) {
    let state;
    let writeQueue = Promise.resolve();

    async function persist(nextState) {
        const directory = path.dirname(filePath);
        await fs.mkdir(directory, { recursive: true });
        const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
        try {
            await fs.writeFile(temporaryPath, `${JSON.stringify(nextState, null, 2)}\n`, { flag: "wx" });
            await fs.rename(temporaryPath, filePath);
        } catch (error) {
            await fs.rm(temporaryPath, { force: true }).catch(() => {});
            throw error;
        }
    }

    async function initialize() {
        try {
            const contents = await fs.readFile(filePath, "utf8");
            const parsed = JSON.parse(contents);
            if (!isValidState(parsed)) {
                throw new Error(`Data file has an unsupported or invalid structure: ${filePath}`);
            }
            state = parsed;
        } catch (error) {
            if (error.code !== "ENOENT") {
                throw error;
            }
            state = clone(initialState);
            await persist(state);
        }
    }

    async function read() {
        await writeQueue;
        if (!state) {
            throw new Error("Data store has not been initialized.");
        }
        return clone(state);
    }

    function mutate(mutator) {
        const operation = writeQueue.then(async () => {
            if (!state) {
                throw new Error("Data store has not been initialized.");
            }
            const nextState = clone(state);
            const result = await mutator(nextState);
            await persist(nextState);
            state = nextState;
            return result;
        });
        writeQueue = operation.catch(() => {});
        return operation;
    }

    return { initialize, read, mutate, filePath };
}

module.exports = { createDataStore };
