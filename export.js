const fs = require("node:fs");
const path = require("node:path");
const xlsx = require("xlsx");
require("dotenv").config();

const dataPath = process.env.DATA_FILE || path.join(__dirname, "data", "swiftcart.json");
const outputPath = path.join(process.cwd(), "swiftcart-export.xlsx");
const data = JSON.parse(fs.readFileSync(dataPath, "utf8"));
const workbook = xlsx.utils.book_new();

function addSheet(name, rows) {
    const worksheet = xlsx.utils.json_to_sheet(rows);
    xlsx.utils.book_append_sheet(workbook, worksheet, name);
}

addSheet("Hubs", data.hubs);
addSheet("Products", data.products);
addSheet("Customers", data.customers.map(({ passwordHash, ...customer }) => customer));
addSheet("Orders", data.orders.map(({ deliveryOtp, items, ...order }) => order));
addSheet("Order Items", data.orders.flatMap((order) =>
    order.items.map((item) => ({ orderId: order.orderId, ...item }))));
addSheet("Purchase Orders", data.purchaseOrders);

xlsx.writeFile(workbook, outputPath);
console.log(`Data exported to ${outputPath}`);
