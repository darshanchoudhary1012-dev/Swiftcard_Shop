const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { createDataStore } = require("../data-store");

test("stores customer accounts, orders, stock, and purchase orders in JSON", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "swiftcart-api-"));
    process.env.DATA_FILE = path.join(directory, "swiftcart.json");
    process.env.NODE_ENV = "development";
    const { app, store } = require("../backend");
    let server;
    try {
        await store.initialize();
        server = app.listen(0);
        await new Promise((resolve) => server.once("listening", resolve));
        const baseUrl = `http://127.0.0.1:${server.address().port}`;

        const preflight = await fetch(`${baseUrl}/api/auth/login`, {
            method: "OPTIONS",
            headers: { Origin: "http://127.0.0.1:3000" }
        });
        assert.equal(preflight.status, 204);
        assert.equal(preflight.headers.get("access-control-allow-origin"), "http://127.0.0.1:3000");
        assert.equal(preflight.headers.get("access-control-allow-credentials"), "true");

        const adminLogin = await fetch(`${baseUrl}/api/admin/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username: "admin", password: "admin123" })
        });
        assert.equal(adminLogin.status, 200);
        const adminCookie = adminLogin.headers.get("set-cookie").split(";")[0];

        const initialCatalogResponse = await fetch(`${baseUrl}/api/products`);
        assert.equal(initialCatalogResponse.status, 200);
        assert.equal((await initialCatalogResponse.json()).length, 11);

        const createProductResponse = await fetch(`${baseUrl}/api/admin/products`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Cookie: adminCookie
            },
            body: JSON.stringify({
                name: "Test Apples",
                category: "produce",
                weight: "500 g",
                price: 80,
                stock: 12,
                aisle: "A5-Bin01",
                imageUrl: "https://example.com/apples.jpg"
            })
        });
        assert.equal(createProductResponse.status, 201);
        const createdProduct = await createProductResponse.json();
        assert.equal(createdProduct.id, 13);

        const updateProductResponse = await fetch(`${baseUrl}/api/admin/products/${createdProduct.id}`, {
            method: "PUT",
            headers: {
                "Content-Type": "application/json",
                Cookie: adminCookie
            },
            body: JSON.stringify({
                name: "Updated Test Apples",
                category: "produce",
                weight: "1 kg",
                price: 95,
                stock: 20,
                aisle: "A5-Bin02",
                imageUrl: "https://example.com/updated-apples.jpg"
            })
        });
        assert.equal(updateProductResponse.status, 200);
        const updatedProduct = await updateProductResponse.json();
        assert.equal(updatedProduct.name, "Updated Test Apples");
        assert.equal(updatedProduct.price, 95);
        assert.equal(updatedProduct.stock, 20);

        const register = await fetch(`${baseUrl}/api/auth/register`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                profile: {
                    name: "Test Customer",
                    phone: "9876543210",
                    email: "test@example.com",
                    address: "123 Example Street, Indore"
                },
                password: "password123"
            })
        });
        assert.equal(register.status, 201);
        const customerCookie = register.headers.get("set-cookie").split(";")[0];

        const updatedCatalog = await fetch(`${baseUrl}/api/products`).then((response) => response.json());
        assert.equal(updatedCatalog.some((product) => product.id === createdProduct.id), true);

        const deleteProductResponse = await fetch(`${baseUrl}/api/admin/products/${createdProduct.id}`, {
            method: "DELETE",
            headers: { Cookie: adminCookie }
        });
        assert.equal(deleteProductResponse.status, 200);
        const visibleCatalog = await fetch(`${baseUrl}/api/products`).then((response) => response.json());
        assert.equal(visibleCatalog.some((product) => product.id === createdProduct.id), false);

        const deletedProductOrder = await fetch(`${baseUrl}/api/orders`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Cookie: customerCookie
            },
            body: JSON.stringify({ items: [{ productId: createdProduct.id, quantity: 1 }] })
        });
        assert.equal(deletedProductOrder.status, 400);

        const orderResponse = await fetch(`${baseUrl}/api/orders`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Cookie: customerCookie
            },
            body: JSON.stringify({ items: [{ productId: 1, quantity: 2 }] })
        });
        assert.equal(orderResponse.status, 201);
        const order = await orderResponse.json();
        assert.equal(order.totalAmount, 75);

        const purchaseOrderResponse = await fetch(`${baseUrl}/api/admin/purchase-orders`, {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Cookie: adminCookie
            },
            body: JSON.stringify({ productId: 1, quantity: 50 })
        });
        assert.equal(purchaseOrderResponse.status, 201);

        const cancelResponse = await fetch(`${baseUrl}/api/orders/${order.orderId}/cancel`, {
            method: "POST",
            headers: { Cookie: customerCookie }
        });
        assert.equal(cancelResponse.status, 200);
        assert.deepEqual(await cancelResponse.json(), {
            orderId: order.orderId,
            orderStatus: "CANCELLED"
        });

        const exportedStore = createDataStore(process.env.DATA_FILE);
        await exportedStore.initialize();
        const state = await exportedStore.read();
        assert.equal(state.customers.length, 1);
        assert.equal(state.orders[0].orderStatus, "CANCELLED");
        assert.equal(state.products[0].stock, 45);
        assert.equal(state.products.find((product) => product.id === createdProduct.id).active, false);
        assert.equal(state.purchaseOrders.length, 1);

        const dashboardResponse = await fetch(`${baseUrl}/api/admin/dashboard`, {
            headers: { Cookie: adminCookie }
        });
        assert.equal(dashboardResponse.status, 200);
        const dashboard = await dashboardResponse.json();
        assert.equal(dashboard.todayOrders, 1);
        assert.equal(dashboard.todayGmv, 75);

        const exportResponse = await fetch(`${baseUrl}/api/admin/export`, {
            headers: { Cookie: adminCookie }
        });
        assert.equal(exportResponse.status, 200);
        assert.match(exportResponse.headers.get("content-disposition"), /swiftcart-export\.json/);
        const exportedData = await exportResponse.json();
        assert.equal(exportedData.customers.length, 1);
        assert.match(exportedData.customers[0].passwordHash, /^scrypt\$/);
        assert.equal(Object.hasOwn(exportedData, "customerSessions"), false);
    } finally {
        if (server) {
            await new Promise((resolve, reject) => server.close((error) =>
                error ? reject(error) : resolve()));
        }
        await fs.rm(directory, { recursive: true, force: true });
    }
});
