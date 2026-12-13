const path = require("node:path");
const { promisify } = require("node:util");
const { randomBytes, scrypt, timingSafeEqual, createHash } = require("node:crypto");
const express = require("express");
const { createDataStore } = require("./data-store");
require("dotenv").config();

const app = express();
const port = Number(process.env.PORT || 5000);
const sessionCookieName = "swiftcart_session";
const adminCookieName = "swiftcart_admin";
const sessionDurationSeconds = 60 * 60 * 24 * 30;
const adminSessionDurationMs = 8 * 60 * 60 * 1000;
const adminSessions = new Map();
const customerSessions = new Map();
const scryptAsync = promisify(scrypt);
const store = createDataStore();

const hubMapPositions = {
    "ind-04": { x: 0.35, y: 0.32, radiusKm: 2.2 },
    "ind-02": { x: 0.65, y: 0.52, radiusKm: 2.0 },
    "ind-07": { x: 0.42, y: 0.76, radiusKm: 2.4 },
    "ind-09": { x: 0.22, y: 0.18, radiusKm: 2.8 }
};
const publicPages = new Map([
    ["index.html", "index.html"],
    ["swiftcart_app.html", "index.html"],
    ["admin_analytics.html", "admin_analytics.html"],
    ["profile.html", "profile.html"],
    ["rider_tracking.html", "rider_tracking.html"]
]);
const activeOrderStatuses = new Set(["PACKED", "IN_TRANSIT", "OUT_FOR_DELIVERY", "READY_FOR_PICKUP"]);
const productCategories = new Set(["produce", "dairy", "snacks", "drinks", "meat"]);

app.use(express.json({ limit: "10kb" }));
app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Access-Control-Allow-Credentials", "true");
        res.setHeader("Vary", "Origin");
    }
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
    if (req.method === "OPTIONS") {
        return res.sendStatus(204);
    }
    next();
});

app.get("/api/health", (req, res) => {
    res.json({ status: "ok", storage: "json-file" });
});

app.get("/api/products", async (req, res, next) => {
    try {
        const state = await store.read();
        res.json(state.products
            .filter((product) => product.active !== false)
            .sort((left, right) => left.id - right.id)
            .map(({ id, name, category, weight, price, stock, imageUrl }) =>
                ({ id, name, category, weight, price, stock, imageUrl: imageUrl || "" })));
    } catch (error) {
        next(error);
    }
});

function normalizePhone(value) {
    const phone = String(value || "").trim();
    if (!/^\+?[\d\s()-]{8,20}$/.test(phone)) {
        return null;
    }

    const digits = phone.replace(/\D/g, "");
    return digits.length >= 10 && digits.length <= 15 ? digits : null;
}

function validateCustomer(value, phoneValue = value?.phone) {
    const name = String(value?.name || "").trim();
    const phone = normalizePhone(phoneValue);
    const email = String(value?.email || "").trim();
    const address = String(value?.address || "").trim();

    if (name.length < 2 || name.length > 255 || !phone ||
        (email && (email.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) ||
        address.length < 5 || address.length > 2000) {
        return null;
    }

    return { name, phone, email: email || null, address };
}

function validatePassword(value) {
    return typeof value === "string" && value.length >= 8 && value.length <= 128;
}

function validateProduct(value) {
    const name = String(value?.name || "").trim();
    const category = String(value?.category || "").trim();
    const weight = String(value?.weight || "").trim();
    const aisle = String(value?.aisle || "").trim();
    const rawPrice = String(value?.price ?? "").trim();
    const rawStock = String(value?.stock ?? "").trim();
    const price = Number(rawPrice);
    const stock = Number(rawStock);
    const imageUrl = String(value?.imageUrl || "").trim();

    if (name.length < 2 || name.length > 120 ||
        !productCategories.has(category) ||
        weight.length < 1 || weight.length > 50 ||
        aisle.length < 1 || aisle.length > 100 ||
        !/^\d+$/.test(rawPrice) || !Number.isSafeInteger(price) || price < 1 || price > 10000000 ||
        !/^\d+$/.test(rawStock) || !Number.isSafeInteger(stock) || stock > 1000000 ||
        imageUrl.length > 2000) {
        return null;
    }

    if (imageUrl) {
        let parsedImageUrl;
        try {
            parsedImageUrl = new URL(imageUrl);
        } catch {
            return null;
        }
        if (!["http:", "https:"].includes(parsedImageUrl.protocol) ||
            parsedImageUrl.username || parsedImageUrl.password) {
            return null;
        }
    }

    return { name, category, weight, price, stock, aisle, imageUrl };
}

async function hashPassword(password) {
    const salt = randomBytes(16).toString("hex");
    const derivedKey = await scryptAsync(password, salt, 64);
    return `scrypt$${salt}$${derivedKey.toString("hex")}`;
}

async function verifyPassword(password, storedHash) {
    const [algorithm, salt, key] = String(storedHash || "").split("$");
    if (algorithm !== "scrypt" || !salt || !/^[a-f0-9]{128}$/i.test(key || "")) {
        return false;
    }
    const derivedKey = await scryptAsync(password, salt, 64);
    return timingSafeEqual(derivedKey, Buffer.from(key, "hex"));
}

function phoneAliases(phone) {
    const aliases = new Set([phone]);
    if (phone.length === 10) {
        aliases.add(`91${phone}`);
    } else if (phone.length === 11 && phone.startsWith("0")) {
        aliases.add(phone.slice(1));
        aliases.add(`91${phone.slice(1)}`);
    } else if (phone.length === 12 && phone.startsWith("91")) {
        aliases.add(phone.slice(2));
    }
    return [...aliases];
}

function findCustomerByPhone(state, phone) {
    const aliases = new Set(phoneAliases(phone));
    return state.customers.find((customer) => aliases.has(customer.phone)) || null;
}

function customerResponse(customer) {
    return {
        phone: customer.phone,
        name: customer.fullName,
        email: customer.email,
        address: customer.address
    };
}

function readCookie(req, name) {
    const cookie = String(req.headers.cookie || "")
        .split(";")
        .map((part) => part.trim())
        .find((part) => part.startsWith(`${name}=`));
    if (!cookie) return null;
    return decodeURIComponent(cookie.slice(name.length + 1));
}

function hashSessionToken(token) {
    return createHash("sha256").update(token).digest("hex");
}

function readSessionToken(req) {
    return readCookie(req, sessionCookieName);
}

function sessionCookie(token, maxAge = sessionDurationSeconds) {
    const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
    return `${sessionCookieName}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

function requireAdmin(req, res, next) {
    const token = readCookie(req, adminCookieName);
    const session = token ? adminSessions.get(token) : null;
    if (!session || session.expiresAt <= Date.now()) {
        if (token) adminSessions.delete(token);
        return res.status(401).json({ error: "Admin sign-in required." });
    }
    return next();
}

async function getAuthenticatedCustomer(req) {
    const token = readSessionToken(req);
    const session = token ? customerSessions.get(hashSessionToken(token)) : null;
    if (!session || session.expiresAt <= Date.now()) {
        if (token) customerSessions.delete(hashSessionToken(token));
        return null;
    }
    const state = await store.read();
    const customer = state.customers.find((record) => record.phone === session.phone);
    return customer ? customerResponse(customer) : null;
}

function createCustomerSession(phone, res) {
    const token = randomBytes(32).toString("hex");
    customerSessions.set(hashSessionToken(token), {
        phone,
        expiresAt: Date.now() + sessionDurationSeconds * 1000
    });
    res.setHeader("Set-Cookie", sessionCookie(token));
}

async function getCustomerOrders(phone) {
    const state = await store.read();
    return state.orders
        .filter((order) => order.customerPhone === phone)
        .sort((left, right) => new Date(right.createdAt) - new Date(left.createdAt))
        .slice(0, 50)
        .map((order) => ({
            orderId: order.orderId,
            orderStatus: order.orderStatus,
            paymentStatus: order.paymentStatus,
            totalAmount: order.totalAmount,
            createdAt: order.createdAt,
            items: order.items.map((item) => ({
                productName: item.productName,
                qty: item.qty,
                price: item.price
            }))
        }));
}

app.post("/api/auth/register", async (req, res, next) => {
    const customer = validateCustomer(req.body?.profile);
    const password = req.body?.password;
    if (!customer || !validatePassword(password)) {
        return res.status(400).json({
            error: "Enter a valid name, phone, delivery address, and a password of at least 8 characters."
        });
    }
    try {
        const passwordHash = await hashPassword(password);
        const createdAt = new Date().toISOString();
        const result = await store.mutate((state) => {
            if (findCustomerByPhone(state, customer.phone)) {
                return false;
            }
            state.customers.push({
                phone: customer.phone,
                fullName: customer.name,
                email: customer.email,
                address: customer.address,
                passwordHash,
                createdAt,
                updatedAt: createdAt
            });
            return true;
        });
        if (!result) {
            return res.status(409).json({ error: "An account with this phone number already exists. Sign in instead." });
        }

        createCustomerSession(customer.phone, res);
        res.status(201).json({ customer });
    } catch (error) {
        next(error);
    }
});

app.post("/api/auth/login", async (req, res, next) => {
    const phone = normalizePhone(req.body?.phone);
    const password = req.body?.password;
    if (!phone || typeof password !== "string" || password.length > 128) {
        return res.status(400).json({ error: "Enter a valid phone number and password." });
    }

    try {
        const state = await store.read();
        const existingCustomer = findCustomerByPhone(state, phone);
        if (!existingCustomer || !await verifyPassword(password, existingCustomer.passwordHash)) {
            return res.status(401).json({ error: "Phone number or password is incorrect." });
        }

        createCustomerSession(existingCustomer.phone, res);
        res.json({ customer: customerResponse(existingCustomer) });
    } catch (error) {
        next(error);
    }
});

app.post("/api/auth/logout", (req, res) => {
    const token = readSessionToken(req);
    if (token) customerSessions.delete(hashSessionToken(token));
    res.setHeader("Set-Cookie", sessionCookie("", 0));
    res.json({ message: "Signed out." });
});

app.post("/api/admin/login", (req, res) => {
    const username = String(req.body?.username || "").trim();
    const password = String(req.body?.password || "");
    const expectedUsername = process.env.ADMIN_USERNAME ||
        (process.env.NODE_ENV === "production" ? "" : "admin");
    const expectedPassword = process.env.ADMIN_PASSWORD ||
        (process.env.NODE_ENV === "production" ? "" : "admin123");
    if (!expectedUsername || !expectedPassword) {
        return res.status(503).json({ error: "Admin credentials are not configured on this server." });
    }

    if (username !== expectedUsername || password !== expectedPassword) {
        return res.status(401).json({ error: "Invalid admin username or password." });
    }

    const token = randomBytes(32).toString("hex");
    adminSessions.set(token, { username, expiresAt: Date.now() + adminSessionDurationMs });
    res.setHeader("Set-Cookie", `${adminCookieName}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${adminSessionDurationMs / 1000}`);
    res.json({ authenticated: true, username });
});

app.post("/api/admin/logout", (req, res) => {
    const token = readCookie(req, adminCookieName);
    if (token) adminSessions.delete(token);
    res.setHeader("Set-Cookie", `${adminCookieName}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
    res.json({ authenticated: false });
});

app.get("/api/admin/session", (req, res) => {
    const token = readCookie(req, adminCookieName);
    const session = token ? adminSessions.get(token) : null;
    if (!session || session.expiresAt <= Date.now()) {
        if (token) adminSessions.delete(token);
        return res.status(401).json({ authenticated: false });
    }
    res.json({ authenticated: true, username: session.username });
});

app.get("/api/me", async (req, res, next) => {
    try {
        const customer = await getAuthenticatedCustomer(req);
        if (!customer) {
            return res.status(401).json({ error: "Sign in to view your account." });
        }
        const orders = await getCustomerOrders(customer.phone);
        res.json({ customer, orders });
    } catch (error) {
        next(error);
    }
});

app.post("/api/orders", async (req, res, next) => {
    try {
        const customer = await getAuthenticatedCustomer(req);
        const items = req.body?.items;
        if (!customer) {
            return res.status(401).json({ error: "Sign in before placing an order." });
        }
        if (!Array.isArray(items) || items.length < 1 || items.length > 30 ||
            items.some((item) => !Number.isSafeInteger(Number(item?.productId)) ||
                Number(item.productId) < 1 || !Number.isSafeInteger(Number(item?.quantity)) ||
                Number(item.quantity) < 1 || Number(item.quantity) > 100)) {
            return res.status(400).json({ error: "Add at least one valid item to your cart." });
        }

        const quantities = new Map();
        for (const item of items) {
            const productId = Number(item.productId);
            quantities.set(productId, (quantities.get(productId) || 0) + Number(item.quantity));
        }
        const order = await store.mutate((state) => {
            const products = [...quantities.keys()].map((productId) =>
                state.products.find((product) => product.id === productId));
            if (products.some((product) => !product || product.active === false)) {
                return { error: "One or more cart products are not available.", status: 400 };
            }

            const unavailableProduct = products.find((product) => product.stock < quantities.get(product.id));
            if (unavailableProduct) {
                return {
                    error: `Not enough stock for ${unavailableProduct.name}. Please update your cart and try again.`,
                    status: 409
                };
            }

            const subtotal = products.reduce((sum, product) => sum + product.price * quantities.get(product.id), 0);
            if (!Number.isSafeInteger(subtotal) || subtotal < 1 || subtotal > 10000000) {
                return { error: "The order total is invalid.", status: 400 };
            }

            const orderId = `SC-${Date.now()}-${randomBytes(3).toString("hex").toUpperCase()}`;
            const createdAt = new Date().toISOString();
            const handlingFee = 5;
            const orderItems = products.map((product) => {
                const quantity = quantities.get(product.id);
                product.stock -= quantity;
                return {
                    productId: product.id,
                    productName: product.name,
                    qty: quantity,
                    price: product.price
                };
            });
            state.orders.push({
                orderId,
                customerPhone: customer.phone,
                customerName: customer.name,
                customerAddress: customer.address,
                subtotal,
                handlingFee,
                totalAmount: subtotal + handlingFee,
                paymentStatus: "PAID_VIA_UPI",
                orderStatus: "PACKED",
                deliveryOtp: String(randomBytes(4).readUInt32BE(0) % 10000).padStart(4, "0"),
                riderName: "Ramesh Patidar",
                riderPhone: "+91 98XXX-XX120",
                riderVehicle: "EV Scooter (MP-09-EV-4821)",
                createdAt,
                items: orderItems
            });
            return { orderId, totalAmount: subtotal + handlingFee };
        });

        if (order.error) {
            return res.status(order.status).json({ error: order.error });
        }
        res.status(201).json(order);
    } catch (error) {
        next(error);
    }
});

app.post("/api/orders/:orderId/cancel", async (req, res, next) => {
    try {
        const customer = await getAuthenticatedCustomer(req);
        if (!customer) {
            return res.status(401).json({ error: "Sign in to cancel an order." });
        }

        const orderId = String(req.params.orderId || "").trim();
        if (!/^SC-[A-Za-z0-9-]{1,45}$/.test(orderId)) {
            return res.status(400).json({ error: "Enter a valid order number." });
        }

        const result = await store.mutate((state) => {
            const order = state.orders.find((record) =>
                record.orderId === orderId && record.customerPhone === customer.phone);
            if (!order) {
                return { error: "Order not found for your account.", status: 404 };
            }
            if (String(order.orderStatus).toUpperCase() !== "PACKED") {
                return {
                    error: "This order can no longer be cancelled. Orders can only be cancelled before dispatch.",
                    status: 409
                };
            }
            if (order.items.length === 0) {
                return { error: "This order has no items to return to inventory.", status: 409 };
            }
            for (const item of order.items) {
                const product = state.products.find((record) => record.id === item.productId);
                if (product) product.stock += item.qty;
            }
            order.orderStatus = "CANCELLED";
            return { orderId, orderStatus: "CANCELLED" };
        });
        if (result.error) {
            return res.status(result.status).json({ error: result.error });
        }
        res.json(result);
    } catch (error) {
        next(error);
    }
});

app.put("/api/me", async (req, res, next) => {
    try {
        const authenticatedCustomer = await getAuthenticatedCustomer(req);
        if (!authenticatedCustomer) {
            return res.status(401).json({ error: "Sign in to update your profile." });
        }
        const customer = validateCustomer(req.body, authenticatedCustomer.phone);
        if (!customer) {
            return res.status(400).json({ error: "Enter a valid name, email, and delivery address." });
        }

        await store.mutate((state) => {
            const account = state.customers.find((record) => record.phone === authenticatedCustomer.phone);
            if (account) {
                account.fullName = customer.name;
                account.email = customer.email;
                account.address = customer.address;
                account.updatedAt = new Date().toISOString();
            }
        });
        res.json({ customer });
    } catch (error) {
        next(error);
    }
});

app.put("/api/me/password", async (req, res, next) => {
    try {
        const customer = await getAuthenticatedCustomer(req);
        const currentPassword = req.body?.currentPassword;
        const newPassword = req.body?.newPassword;
        if (!customer) {
            return res.status(401).json({ error: "Sign in to change your password." });
        }
        if (!validatePassword(newPassword)) {
            return res.status(400).json({ error: "Your new password must be between 8 and 128 characters." });
        }

        const state = await store.read();
        const account = state.customers.find((record) => record.phone === customer.phone);
        if (!account) {
            return res.status(404).json({ error: "Customer account not found." });
        }
        if (account.passwordHash &&
            (typeof currentPassword !== "string" || !await verifyPassword(currentPassword, account.passwordHash))) {
            return res.status(401).json({ error: "Your current password is incorrect." });
        }

        const passwordHash = await hashPassword(newPassword);
        await store.mutate((nextState) => {
            const storedAccount = nextState.customers.find((record) => record.phone === customer.phone);
            if (storedAccount) {
                storedAccount.passwordHash = passwordHash;
                storedAccount.updatedAt = new Date().toISOString();
            }
        });
        res.json({ message: "Password updated." });
    } catch (error) {
        next(error);
    }
});

app.get("/api/admin/dashboard", requireAdmin, async (req, res, next) => {
    try {
        const state = await store.read();
        const now = new Date();
        const todaysOrders = state.orders.filter((order) =>
            new Date(order.createdAt).toDateString() === now.toDateString());
        res.json({
            activeOrders: state.orders.filter((order) =>
                activeOrderStatuses.has(String(order.orderStatus).toUpperCase())).length,
            todayGmv: todaysOrders.reduce((sum, order) => sum + order.totalAmount, 0),
            todayOrders: todaysOrders.length,
            criticalSkus: state.products.filter((product) =>
                product.active !== false && product.stock <= 15).length,
            averageOrderValue: todaysOrders.length
                ? Math.round(todaysOrders.reduce((sum, order) => sum + order.totalAmount, 0) / todaysOrders.length)
                : 0
        });
    } catch (error) {
        next(error);
    }
});

app.get("/api/admin/hubs", requireAdmin, async (req, res, next) => {
    try {
        const state = await store.read();
        res.json(state.hubs
            .slice()
            .sort((left, right) => left.id.localeCompare(right.id))
            .map((hub) => ({
                ...hub,
                ...(hubMapPositions[hub.id] || { x: 0.5, y: 0.5, radiusKm: 2 })
            })));
    } catch (error) {
        next(error);
    }
});

app.get("/api/admin/stockouts", requireAdmin, async (req, res, next) => {
    try {
        const state = await store.read();
        res.json(state.products
            .filter((product) => product.active !== false && product.stock <= 15)
            .sort((left, right) => left.stock - right.stock || left.name.localeCompare(right.name))
            .map((product) => ({
                id: product.id,
                name: product.name,
                stock: product.stock,
                aisle: product.aisle,
                suggestedQuantity: Math.max(25, 100 - product.stock),
                estimatedMinutesLeft: Math.max(5, product.stock * 2)
            })));
    } catch (error) {
        next(error);
    }
});

app.get("/api/admin/orders", requireAdmin, async (req, res, next) => {
    try {
        const state = await store.read();
        const rows = state.orders
            .filter((order) => activeOrderStatuses.has(String(order.orderStatus).toUpperCase()))
            .sort((left, right) => new Date(right.createdAt) - new Date(left.createdAt))
            .slice(0, 10)
            .map((order) => ({
                orderId: order.orderId,
                status: order.orderStatus,
                riderName: order.riderName,
                itemLines: order.items.length,
                itemCount: order.items.reduce((sum, item) => sum + item.qty, 0)
            }));
        res.json(rows);
    } catch (error) {
        next(error);
    }
});

app.post("/api/admin/products", requireAdmin, async (req, res, next) => {
    const product = validateProduct(req.body);
    if (!product) {
        return res.status(400).json({
            error: "Enter a product name, valid category, weight, positive price, non-negative stock, aisle, and an optional HTTP(S) image URL."
        });
    }

    try {
        const createdProduct = await store.mutate((state) => {
            const record = {
                id: state.products.reduce((highest, item) => Math.max(highest, item.id), 0) + 1,
                ...product,
                active: true,
                createdAt: new Date().toISOString()
            };
            state.products.push(record);
            return record;
        });
        res.status(201).json(createdProduct);
    } catch (error) {
        next(error);
    }
});

app.put("/api/admin/products/:productId", requireAdmin, async (req, res, next) => {
    const productId = Number(req.params.productId);
    if (!Number.isSafeInteger(productId) || productId < 1) {
        return res.status(400).json({ error: "Enter a valid product ID." });
    }

    const product = validateProduct(req.body);
    if (!product) {
        return res.status(400).json({
            error: "Enter a product name, valid category, weight, positive price, non-negative stock, aisle, and an optional HTTP(S) image URL."
        });
    }

    try {
        const updatedProduct = await store.mutate((state) => {
            const existing = state.products.find((record) => record.id === productId);
            if (!existing) {
                return null;
            }
            Object.assign(existing, product, { updatedAt: new Date().toISOString() });
            return existing;
        });
        if (!updatedProduct) {
            return res.status(404).json({ error: "Product not found." });
        }
        res.json(updatedProduct);
    } catch (error) {
        next(error);
    }
});

app.delete("/api/admin/products/:productId", requireAdmin, async (req, res, next) => {
    const productId = Number(req.params.productId);
    if (!Number.isSafeInteger(productId) || productId < 1) {
        return res.status(400).json({ error: "Enter a valid product ID." });
    }

    try {
        const result = await store.mutate((state) => {
            const product = state.products.find((record) => record.id === productId);
            if (!product || product.active === false) {
                return null;
            }
            product.active = false;
            product.updatedAt = new Date().toISOString();
            return { id: product.id, name: product.name };
        });
        if (!result) {
            return res.status(404).json({ error: "Active product not found." });
        }
        res.json({ deleted: true, product: result });
    } catch (error) {
        next(error);
    }
});

app.get("/api/admin/details", requireAdmin, async (req, res, next) => {
    try {
        const state = await store.read();
        const customers = state.customers
            .slice()
            .sort((left, right) => new Date(right.createdAt) - new Date(left.createdAt))
            .map((customer) => ({
                phone: customer.phone,
                name: customer.fullName,
                email: customer.email,
                address: customer.address,
                createdAt: customer.createdAt
            }));
        const orders = state.orders
            .slice()
            .sort((left, right) => new Date(right.createdAt) - new Date(left.createdAt))
            .map((order) => ({
                orderId: order.orderId,
                customerPhone: order.customerPhone,
                customerName: order.customerName,
                customerAddress: order.customerAddress,
                subtotal: order.subtotal,
                handlingFee: order.handlingFee,
                totalAmount: order.totalAmount,
                paymentStatus: order.paymentStatus,
                orderStatus: order.orderStatus,
                riderName: order.riderName,
                riderPhone: order.riderPhone,
                riderVehicle: order.riderVehicle,
                createdAt: order.createdAt
            }));
        const products = state.products
            .slice()
            .sort((left, right) => left.id - right.id)
            .map(({ id, name, category, weight, price, stock, aisle, imageUrl, active }) =>
                ({ id, name, category, weight, price, stock, aisle, imageUrl: imageUrl || "", active: active !== false }));
        const productNames = new Map(state.products.map((product) => [product.id, product.name]));
        const purchaseOrders = state.purchaseOrders
            .slice()
            .sort((left, right) => new Date(right.createdAt) - new Date(left.createdAt))
            .map((purchaseOrder) => ({
                id: purchaseOrder.id,
                poNumber: purchaseOrder.poNumber,
                productId: purchaseOrder.productId,
                productName: productNames.get(purchaseOrder.productId),
                quantity: purchaseOrder.quantity,
                status: purchaseOrder.status,
                createdAt: purchaseOrder.createdAt
            }));
        res.json({ customers, orders, products, purchaseOrders });
    } catch (error) {
        next(error);
    }
});

app.get("/api/admin/export", requireAdmin, async (req, res, next) => {
    try {
        const state = await store.read();
        res.setHeader("Content-Disposition", 'attachment; filename="swiftcart-export.json"');
        res.json({
            version: state.version,
            exportedAt: new Date().toISOString(),
            hubs: state.hubs,
            products: state.products,
            customers: state.customers,
            orders: state.orders,
            purchaseOrders: state.purchaseOrders
        });
    } catch (error) {
        next(error);
    }
});

app.post("/api/admin/purchase-orders", requireAdmin, async (req, res, next) => {
    const productId = Number(req.body?.productId);
    const quantity = Number(req.body?.quantity);

    if (!Number.isSafeInteger(productId) || productId < 1 ||
        !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 10000) {
        return res.status(400).json({
            error: "productId must be a positive integer and quantity must be between 1 and 10000."
        });
    }

    try {
        const purchaseOrder = await store.mutate((state) => {
            if (!state.products.some((product) => product.id === productId && product.active !== false)) {
                return null;
            }
            const record = {
                id: state.purchaseOrders.reduce((highest, order) => Math.max(highest, order.id), 0) + 1,
                poNumber: `PO-${Date.now()}-${randomBytes(3).toString("hex").toUpperCase()}`,
                productId,
                quantity,
                status: "PENDING",
                createdAt: new Date().toISOString()
            };
            state.purchaseOrders.push(record);
            return record;
        });
        if (!purchaseOrder) {
            return res.status(404).json({ error: "Product not found." });
        }
        res.status(201).json({
            purchaseOrderNumber: purchaseOrder.poNumber,
            productId,
            quantity,
            status: purchaseOrder.status
        });
    } catch (error) {
        next(error);
    }
});

app.get("/", (req, res) => {
    res.sendFile(path.join(__dirname, "index.html"));
});

app.get("/:page", (req, res, next) => {
    const page = publicPages.get(req.params.page);
    if (!page) {
        return next();
    }
    res.sendFile(path.join(__dirname, page));
});

app.use((error, req, res, next) => {
    console.error("API request failed:", error);
    if (res.headersSent) {
        return next(error);
    }
    res.status(500).json({ error: "The request could not be completed." });
});

async function startServer() {
    await store.initialize();
    app.listen(port, () => {
        console.log(`SwiftCart server running at http://localhost:${port}`);
        console.log(`JSON data saved to ${store.filePath}`);
    });
}

if (require.main === module) {
    startServer().catch((error) => {
        console.error("Could not initialize the JSON data file.", error);
        process.exitCode = 1;
    });
}

module.exports = { app, store, startServer };
