# SwiftCart backend setup

The Express API serves the storefront, customer profile, and admin dashboard. All business data is stored locally in a JSON file; MySQL is not required.

## Requirements

- Node.js 18 or later

## Run locally

1. Install dependencies:

   ```powershell
   npm install
   ```

2. Start the API:

   ```powershell
   npm start
   ```

3. Open `http://localhost:5000/admin_analytics.html` or `http://localhost:5000/`.

The first start creates `data/swiftcart.json` and seeds the hubs and product catalog. Customer accounts, orders, stock changes, and purchase orders are saved there and remain after a server restart. Keep this file backed up; the `data` directory is excluded from Git because it can contain personal customer data.

Admins can add products from the Product Catalog Management section. Active products are loaded by the storefront from the API; deleting a product hides it from shoppers while preserving its historical order records.

Set `DATA_FILE` to choose another JSON-file location. For example, in PowerShell:

```powershell
$env:DATA_FILE = "D:\swiftcart-data\swiftcart.json"
npm start
```

The admin panel requires sign-in. Set `ADMIN_USERNAME` and `ADMIN_PASSWORD` before exposing the app; local development defaults to `admin` / `admin123`. Admin sessions expire after 8 hours. Customer password hashes use scrypt. Customer sign-in sessions are kept in memory and customers must sign in again after a server restart.

Use the download button in the admin header to export the stored business data as JSON for a future PostgreSQL import. The export includes account password hashes so existing accounts can be migrated; it does not include active sessions. Treat the export as sensitive and store it securely.

`GET /api/health` reports whether the JSON-backed API is available. The project is intended for local use; add appropriate authentication, authorization, and durable storage before exposing it publicly. Hosting platforms with ephemeral filesystems can discard the JSON file during restarts or redeploys, so configure `DATA_FILE` to point to a persistent disk if hosting remotely.
