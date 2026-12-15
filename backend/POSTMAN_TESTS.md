# SwapX Backend — Postman End-to-End Test Sequence

## Prerequisites
1. Install dependencies inside `backend/`:
   ```bash
   cd backend
   npm install
   ```
2. Create `backend/.env` from `backend/.env.example` and update `DB_PASSWORD` if needed.
3. Import schema and test students into MySQL:
   ```bash
   mysql -u root -p < database/swapx_db.sql
   mysql -u root -p < database/seed_test_data.sql
   ```
4. Start the server (`npm run dev`) and generate test tokens:
   ```bash
   node scripts/generateTestTokens.js
   ```

Save the printed tokens as `SELLER_TOKEN` (`01FE23BCS001`) and `BUYER_TOKEN` (`01FE23BCS002`).

---

## Step-by-Step Test Flow

### 0. Health Check
- **GET** `http://localhost:5000/api/health`
- Expected `200`: `{ "status": "ok", "db": "connected" }`

### 1. Create Product 1 with Image + PDF (Seller)
- **POST** `http://localhost:5000/api/products`
- **Auth**: `Authorization: Bearer <SELLER_TOKEN>`
- **Body** (`form-data`):
  - `product_name`: `DBMS Textbook + Handwritten Notes`
  - `category`: `Books`
  - `product_type`: `SELL`
  - `listed_price`: `500`
  - `product_description`: `5th sem DBMS textbook with unit-wise PDF notes`
  - `image`: *(File — JPEG/PNG/WEBP <= 5 MB)*
  - `notesPdf`: *(File — PDF <= 5 MB)*
- Expected `201`: Product created with `product_id` (e.g. `1`), `product_status: "AVAILABLE"`, and `/uploads/...` paths. Verify the uploaded image opens in browser at `http://localhost:5000<image_url>`.

### 2. Filter & Inspect Products (Public / Seller)
- **GET** `http://localhost:5000/api/products?category=Books&type=SELL&status=AVAILABLE&search=DBMS`
- Expected `200`: Array containing Product `1` with `seller_name` and `seller_trust_score`.
- **GET** `http://localhost:5000/api/products/1` -> Expected `200` with seller `branch`, `sem`, and `trust_score`.
- **GET** `http://localhost:5000/api/products/my-listings` (`Authorization: Bearer <SELLER_TOKEN>`) -> Expected `200`.

### 3. Buyer Submits Offer of ₹450
- **POST** `http://localhost:5000/api/offers`
- **Auth**: `Authorization: Bearer <BUYER_TOKEN>`
- **Body** (`raw JSON`):
  ```json
  {
    "product_id": 1,
    "offered_price": 450
  }
  ```
- Expected `201`: Offer created (`order_id`, `last_offered_by: "BUYER"`, `order_status: "PENDING"`).

### 4. Seller Counters with ₹480
- **PATCH** `http://localhost:5000/api/offers/<order_id>/counter`
- **Auth**: `Authorization: Bearer <SELLER_TOKEN>`
- **Body** (`raw JSON`):
  ```json
  {
    "counter_price": 480
  }
  ```
- Expected `200`: `negotiated_price: "480.00"`, `order_value: "480.00"`, `last_offered_by: "SELLER"`.
- *(Optional turn check)* Calling counter again as Seller returns `400` (`Waiting for the other party to respond.`).

### 5. Buyer Accepts Counter-Offer
- **PATCH** `http://localhost:5000/api/offers/<order_id>/accept`
- **Auth**: `Authorization: Bearer <BUYER_TOKEN>`
- Expected `200`:
  ```json
  {
    "message": "Offer accepted and price locked. Proceed to JPVM settlement.",
    "order_id": 1,
    "locked_price": 480,
    "order_status": "CONFIRMED"
  }
  ```
- Verify **GET** `http://localhost:5000/api/products/1` now shows `product_status: "RESERVED"` and `listed_price` unchanged at `"500.00"`.
- Verify **GET** `http://localhost:5000/api/offers/my-offers` (`BUYER_TOKEN` / `SELLER_TOKEN`) shows `user_role`, `is_my_turn: false`, and `summary_message`.

### 6. Test Direct Buy on a 2nd Product
1. **POST** `http://localhost:5000/api/products` (`SELLER_TOKEN`, `form-data`):
   - `product_name`: `Casio fx-991EX Scientific Calculator`
   - `category`: `Electronics`
   - `product_type`: `SELL`
   - `listed_price`: `750`
   - Note the returned `product_id` (e.g. `2`).
2. **POST** `http://localhost:5000/api/offers/direct-buy` (`BUYER_TOKEN`, `raw JSON`):
   ```json
   {
     "product_id": 2
   }
   ```
   - Expected `201`:
     ```json
     {
       "message": "Direct purchase confirmed. Proceed to JPVM settlement.",
       "order_id": 2,
       "product_id": 2,
       "order_value": 750,
       "order_status": "CONFIRMED"
     }
     ```
   - Verify `GET /api/products/2` now shows `product_status: "RESERVED"`.
