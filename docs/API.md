# API reference

This reference covers the customer, kitchen, floor, admin and shared operational routes in `src/app/api`. Paths use brackets for dynamic segments. Requests and responses are JSON unless a download or multipart upload is noted.

## Conventions

Staff routes use the active restaurant membership. The server selects the restaurant from the current session; a client-supplied restaurant ID does not select the staff tenant. Dining operations use the joined table context. Public menu browsing can use a restaurant slug. Resource IDs in paths identify the requested resource within the applicable context.

Access labels describe the route-level role and permission checks. Business rules may also restrict individual operations. Staff can use the account or PIN session supported by their portal. Customer operations may use an account or a joined dining session as indicated.

Successful responses usually use HTTP 200, with 201 for creation where shown. Errors generally return `{ "error": "message" }`. Common statuses include 400 for invalid input, 401 for missing or expired context, 403 for denied access, 404 for missing resources, 409 for state conflicts, 429 for rate limits and 503 for unavailable dependencies. Individual routes may return other statuses.

## Endpoints

### Customer

| Method and path | Purpose | Request | Success response | Access |
|---|---|---|---|---|
| `GET /api/customer/context` | Get current dining context | — | user, dining, openRequests | Dining session / customer context |
| `GET /api/customer/feedback` | Load feedback workspace | — | feedback workspace | Customer or dining context |
| `POST /api/customer/feedback` | Submit or update order feedback | submitFeedback | {feedback} | Customer or dining context |
| `GET /api/customer/games` | List table games | — | games workspace | Active dining session |
| `POST /api/customer/games` | Start a game | createGame | {game} (201) | Active dining session |
| `GET /api/customer/games/[gameId]` | Get game detail | gameId | game detail | Active dining session |
| `POST /api/customer/games/[gameId]/move` | Submit a game move | game-specific move; see game service | {game} | Active dining session |
| `POST /api/customer/games/[gameId]/respond` | Respond to an invitation | respondGame | {game} | Active dining session |
| `GET /api/customer/menu` | Browse menu | slug optional for public browsing | restaurant, categories, items, canOrder | Public or dining context |
| `GET /api/customer/orders` | List customer orders | — | orders, activeSessionId | Customer or dining context |
| `POST /api/customer/orders` | Place a table order | placeOrder | {order} (201) | Active dining session |
| `GET /api/customer/orders/[orderId]` | Get order detail | orderId | {order} | Customer or dining context |
| `POST /api/customer/orders/[orderId]/cancel` | Cancel an eligible order | orderId | {order} | Customer or dining context |
| `GET /api/customer/profile` | Read customer profile | — | {profile} | Customer account |
| `PATCH /api/customer/profile` | Update customer profile | customerProfileUpdate | {profile} | Customer account |
| `GET /api/customer/requests` | List table requests | — | {requests} | Dining context |
| `POST /api/customer/requests` | Request table assistance or bill | customerRequest | alert result (201 or deduplicated 200) | Active dining session |

### Kitchen

| Method and path | Purpose | Request | Success response | Access |
|---|---|---|---|---|
| `GET /api/kitchen/orders` | List kitchen tickets | view=active or history; status, search optional | tickets, stockAlerts, overdueThresholdMinutes | Staff: KITCHEN, MANAGER, OWNER · ORDERS_VIEW |

### Staff

| Method and path | Purpose | Request | Success response | Access |
|---|---|---|---|---|
| `GET /api/staff/floor` | Load floor overview | — | tables, orders, alerts | Staff: OWNER, MANAGER, WAITER · ORDERS_VIEW |
| `GET /api/staff/alerts` | List floor alerts | includeResolved=true optional | {alerts} | Staff: OWNER, MANAGER, WAITER · ALERTS_MANAGE |
| `PATCH /api/staff/alerts/[alertId]` | Acknowledge or resolve alert | alertAction | {alert} | Staff: OWNER, MANAGER, WAITER · ALERTS_MANAGE |
| `POST /api/staff/orders/[orderId]/confirm-cash` | Confirm cash collection | confirmCashPayment optional | payment confirmation result | Staff: OWNER, MANAGER, WAITER · PAYMENTS_CONFIRM_CASH |
| `GET /api/staff` | List staff and invitations | — | staff workspace | Staff: OWNER, MANAGER · STAFF_MANAGE_FLOOR |
| `POST /api/staff` | Invite staff | staffInvite | invitation result (201) | Staff: OWNER, MANAGER · STAFF_MANAGE_FLOOR |
| `PATCH /api/staff/[memberId]` | Update staff member | staffUpdate | {member} | Staff: OWNER, MANAGER · STAFF_MANAGE_FLOOR |
| `POST /api/staff/[memberId]/pin` | Set staff terminal PIN | setStaffPin | {ok} | Staff: OWNER, MANAGER, WAITER, KITCHEN |
| `GET /api/staff/bookings` | List floor bookings | date, status optional | timezone, date, bookings | Staff: OWNER, MANAGER, WAITER · ORDERS_WAITER_UPDATE |
| `POST /api/staff/bookings` | Create floor booking or waitlist entry | booking request | {booking} (201) | Staff: OWNER, MANAGER, WAITER · ORDERS_WAITER_UPDATE |
| `PATCH /api/staff/bookings/[bookingId]` | Edit floor booking | booking request | {booking} | Staff: OWNER, MANAGER, WAITER · ORDERS_WAITER_UPDATE |
| `POST /api/staff/bookings/[bookingId]` | Confirm, cancel, seat, or mark no-show | bookingAction | {booking} | Staff: OWNER, MANAGER, WAITER · ORDERS_WAITER_UPDATE |
| `DELETE /api/staff/invitations/[invitationId]` | Revoke invitation | invitationId | {ok} | Staff: OWNER, MANAGER · STAFF_MANAGE_FLOOR |

### Admin

| Method and path | Purpose | Request | Success response | Access |
|---|---|---|---|---|
| `GET /api/admin/analytics` | Get analytics report | range=today,7d,30d,90d,custom; from,to for custom | range, analytics | Staff: OWNER, MANAGER · ANALYTICS_VIEW |
| `GET /api/admin/audit-logs` | View owner staff audit logs | from,to (UTC YYYY-MM-DD), action, actorUserId, page, pageSize optional | logs, total, page, pageSize, filterOptions | Staff: OWNER |
| `GET /api/admin/categories` | List menu categories | — | {categories} | Staff: OWNER, MANAGER · MENU_MANAGE |
| `POST /api/admin/categories` | Create category | menuCategory | {category} (201) | Staff: OWNER, MANAGER · MENU_MANAGE |
| `PATCH /api/admin/categories/[categoryId]` | Update category | partial menuCategory | {category} | Staff: OWNER, MANAGER · MENU_MANAGE |
| `DELETE /api/admin/categories/[categoryId]` | Remove category | categoryId | {category} | Staff: OWNER, MANAGER · MENU_MANAGE |
| `POST /api/admin/categories/reorder` | Reorder categories | reorderCategories | {ok} | Staff: OWNER, MANAGER · MENU_MANAGE |
| `GET /api/admin/menu` | List menu and categories | — | menu workspace | Staff: OWNER, MANAGER · MENU_MANAGE |
| `POST /api/admin/menu` | Create menu item | menuItem | {item} (201) | Staff: OWNER, MANAGER · MENU_MANAGE |
| `PATCH /api/admin/menu/[itemId]` | Update menu item | partial menuItem | {item} | Staff: OWNER, MANAGER · MENU_MANAGE |
| `DELETE /api/admin/menu/[itemId]` | Remove menu item | itemId | {item} | Staff: OWNER, MANAGER · MENU_MANAGE |
| `PATCH /api/admin/menu/translations` | Update menu translations | menuTranslationUpdate | {ok,id} | Staff: OWNER, MANAGER · MENU_MANAGE |
| `POST /api/admin/menu/upload` | Upload menu image | multipart file (up to 5 MB) | {url} | Staff: OWNER, MANAGER · MENU_MANAGE |
| `GET /api/admin/menu/csv` | Download menu CSV | download=template or export | CSV attachment | Staff: OWNER, MANAGER · MENU_MANAGE |
| `POST /api/admin/menu/csv` | Preview or apply CSV import | {csv: string, mode: preview or apply} | {preview} or {report} | Staff: OWNER, MANAGER · MENU_MANAGE |
| `GET /api/admin/orders` | List paginated orders | status, paymentStatus, search, from, to, page, pageSize (10–100) | orders, total, page, pageSize | Staff: OWNER, MANAGER · ORDERS_VIEW |
| `GET /api/admin/payment-reconciliation` | Get payment reconciliation report | from, to, method, status optional | from, to, timeZone, rows, groups | Staff: OWNER, MANAGER · PAYMENTS_VIEW |
| `GET /api/admin/payments` | List payment records | status, method optional | {payments} | Staff: OWNER, MANAGER · PAYMENTS_VIEW |
| `POST /api/admin/payments/[paymentId]/refund` | Record refund | refundPayment | {payment, refund} | Staff: OWNER, MANAGER · PAYMENTS_REFUND |
| `GET /api/admin/procurement` | List procurement workspace | search optional | procurement workspace | Staff: OWNER, MANAGER · INVENTORY_MANAGE |
| `POST /api/admin/procurement/orders` | Create purchase order | {supplierId, expectedDate, notes, lines} | {order} (201) | Staff: OWNER, MANAGER · INVENTORY_MANAGE |
| `PATCH /api/admin/procurement/orders/[id]` | Edit draft purchase order | {supplierId, expectedDate, notes, lines} | {order} | Staff: OWNER, MANAGER · INVENTORY_MANAGE |
| `POST /api/admin/procurement/orders/[id]` | Submit, receive, or cancel purchase order | order action payload | {order} | Staff: OWNER, MANAGER · INVENTORY_MANAGE |
| `POST /api/admin/procurement/suppliers` | Create supplier | supplier details | {supplier} (201) | Staff: OWNER, MANAGER · INVENTORY_MANAGE |
| `PATCH /api/admin/procurement/suppliers/[id]` | Update supplier | supplier details | {supplier} | Staff: OWNER, MANAGER · INVENTORY_MANAGE |
| `GET /api/admin/schedule` | List staff schedule | date optional; view=day or week | schedule workspace | Staff: OWNER, MANAGER · STAFF_MANAGE_FLOOR |
| `POST /api/admin/schedule` | Create or update staff schedule | schedule action payload | {result} | Staff: OWNER, MANAGER · STAFF_MANAGE_FLOOR |
| `GET /api/admin/feedback` | List feedback analytics | from, to, complaintsOnly=true optional | feedback workspace | Staff: OWNER, MANAGER · FEEDBACK_VIEW |
| `GET /api/admin/inventory` | List inventory workspace | — | inventory workspace | Staff: OWNER, MANAGER, KITCHEN · INVENTORY_VIEW |
| `POST /api/admin/inventory` | Create ingredient | createIngredient | {ingredient} (201) | Staff: OWNER, MANAGER · INVENTORY_MANAGE |
| `POST /api/admin/inventory/[ingredientId]/adjust` | Record stock movement | adjustStock | movement result | Staff: OWNER, MANAGER · INVENTORY_MANAGE |
| `GET /api/admin/inventory/export` | Download inventory CSV | type=stock or movements; from,to optional | CSV attachment | Staff: OWNER, MANAGER, KITCHEN · INVENTORY_VIEW |
| `POST /api/admin/recipes` | Create or update recipe | upsertRecipe | {recipe} | Staff: OWNER, MANAGER · INVENTORY_MANAGE |

### Shared

| Method and path | Purpose | Request | Success response | Access |
|---|---|---|---|---|
| `POST /api/r/[restaurantSlug]/table/[qrToken]/join` | Join a table session | restaurantSlug, qrToken; optional join body | joined session response | Table QR entry |
| `PATCH /api/orders/[orderId]/status` | Advance or cancel an order | updateOrderStatus | {order} | Staff: OWNER, MANAGER, KITCHEN, WAITER |
| `POST /api/table-sessions/[sessionId]/transfer` | Transfer a table session | {toTableId: UUID} | {session} | Staff: OWNER, MANAGER, WAITER · ORDERS_WAITER_UPDATE |
| `POST /api/table-sessions/[sessionId]/close` | Close a table session | sessionId | {session} | Staff: OWNER, MANAGER, WAITER · ORDERS_WAITER_UPDATE |
| `GET /api/tables` | List restaurant tables | — | tables, restaurantSlug | Staff: OWNER, MANAGER, WAITER |
| `POST /api/tables` | Create table | createTable | {table} (201) | Staff: OWNER, MANAGER · TABLES_MANAGE |
| `PATCH /api/tables/[tableId]` | Update table | updateTable | {table} | Staff: OWNER, MANAGER · TABLES_MANAGE |
| `POST /api/tables/[tableId]/regenerate-qr` | Regenerate table QR | tableId | {table} | Staff: OWNER, MANAGER · QR_MANAGE |
| `GET /api/tables/[tableId]/qr` | Download table QR | format=svg or png (default png) | SVG or PNG file | Staff: OWNER, MANAGER · QR_MANAGE |
| `GET /api/tables/qr-bundle` | Download QR bundle | format=pdf or zip | PDF or ZIP file | Staff: OWNER, MANAGER · QR_MANAGE |
| `GET /api/restaurants/settings` | Read restaurant settings | — | {restaurant} | Staff: OWNER, MANAGER |
| `PATCH /api/restaurants/settings` | Update restaurant settings | restaurantSettings | {restaurant} | Staff: OWNER · SETTINGS_MANAGE |
| `GET /api/notifications` | List current user notifications | — | {notifications} | Staff context; empty list without actor |
| `PATCH /api/notifications` | Mark notification(s) read | {notificationId?: string}; omit to mark all | {ok} | Staff context |
| `GET /api/orders/[orderId]/split` | Read bill split | orderId | order, billSplit, participants, items | Order context |
| `POST /api/orders/[orderId]/split` | Create bill split | createBillSplit | order, billSplit, participants, items (201) | Order context |
| `GET /api/receipts` | List receipts | scope=admin or customer; search, from, to optional | {receipts} | Customer context or receipt-view permission |
| `GET /api/receipts/[receiptId]` | Read receipt detail | receiptId | receipt detail | Receipt context |
| `GET /api/receipts/[receiptId]/pdf` | Download receipt PDF | receiptId | PDF file | Receipt context |
| `POST /api/split-participants/[participantId]/confirm-cash` | Confirm split cash payment | participantId | confirmation result | Staff: OWNER, MANAGER, WAITER · PAYMENTS_CONFIRM_CASH |

### Payments

| Method and path | Purpose | Request | Success response | Access |
|---|---|---|---|---|
| `POST /api/payments/razorpay/create-order` | Create checkout order | createRazorpayOrder | provider order result | Order context |
| `POST /api/payments/razorpay/verify` | Verify checkout result | verifyRazorpayPayment | payment result | Order context |
| `POST /api/payments/razorpay/webhook` | Receive provider event | provider event JSON; see payment section | {ok,...result} | Provider event verification |

## Request schemas

Named request schemas below correspond to exports in [schemas.ts](../src/lib/validations/schemas.ts). A question mark means optional. Update endpoints use partial schemas where indicated. Amounts named `Paise` are integer minor units.

- **adjustStock** — `{ movementType: RESTOCK / ADJUSTMENT / WASTAGE; quantityDelta: number; lowStockThreshold?: number [0–…]; notes?: string […–300] }`
- **alertAction** — `{ action: ACKNOWLEDGE / RESOLVE }`
- **confirmCashPayment** — `{ collectedAmountPaise?: integer (> 0); notes?: string […–300] }`
- **createBillSplit** — `{ splitType: EQUAL / ITEM_BASED / CUSTOM; participants: array of { participantName: string [1–80]; amountDuePaise?: integer (> 0); items?: array of { orderItemId: uuid; quantityAllocated: number (> 0) } } [2–20 items] }`
- **createGame** — `{ gameType: TIC_TAC_TOE / TRIVIA / ROCK_PAPER_SCISSORS / CONNECT_FOUR; mode?: SAME_TABLE / CROSS_TABLE = "SAME_TABLE"; invitedTableId?: uuid; displayName?: string [1–40] }`
- **createIngredient** — `{ name: string [2–100]; sku?: string […–40] or ; unit: string [1–20]; costPerUnitPaise?: integer [0–9007199254740991] = 0; supplier?: string […–120] or ; initialQuantity?: number [0–…] = 0; lowStockThreshold?: number [0–…] = 0 }`
- **createRazorpayOrder** — `{ orderId: uuid; splitParticipantId?: uuid }`
- **createTable** — `{ tableNumber: string [1–24]; section?: string […–60] = "Main"; capacity?: integer [1–40] = 4 }`
- **customerProfileUpdate** — `{ fullName: string [2–120]; phone?: string [7–25] or  }`
- **customerRequest** — `{ type: CALL_WAITER / BILL_REQUEST; note?: string […–240] }`
- **menuCategory** — `{ name: string [2–80]; description?: string […–240] or ; displayOrder?: integer [0–9007199254740991] = 0; isActive?: boolean = true }`
- **menuItem** — `{ categoryId: uuid; name: string [2–120]; description?: string […–500] or ; pricePaise: integer [0–9007199254740991]; imageUrl?: uri or ; dietaryType?: VEG / NON_VEG / EGG / VEGAN = "VEG"; prepTimeMinutes?: integer [0–240] = 15; isAvailable?: boolean = true; isPopular?: boolean = false; isRecommended?: boolean = false; customizations?: array of { groupName: string [1–60]; optionType: VARIANT / ADDON; name: string [1–80]; priceDeltaPaise: integer [-9007199254740991–9007199254740991]; isRequired?: boolean = false; maxSelections?: integer [1–20] = 1; isAvailable?: boolean = true; displayOrder?: integer [0–9007199254740991] = 0 } }`
- **menuTranslationUpdate** — `{ kind: category / item / customization; id: uuid; translations: { en?: { name?: string […–120]; description?: string […–500]; groupName?: string […–60] }; hi?: { name?: string […–120]; description?: string […–500]; groupName?: string […–60] }; es?: { name?: string […–120]; description?: string […–500]; groupName?: string […–60] } } }`
- **placeOrder** — `{ items: array of { menuItemId: uuid; quantity: integer [1–50]; customizationIds?: array of uuid = []; specialInstructions?: string […–250] } [1–50 items]; specialInstructions?: string […–500]; paymentMethod?: CASH / UPI = "CASH"; idempotencyKey?: string [8–128] }`
- **refundPayment** — `{ requestKey: uuid; amountPaise: integer (> 0); reason: string [3–300] }`
- **reorderCategories** — `{ orderedIds: array of uuid [1–… items] }`
- **respondGame** — `{ action: ACCEPT / DECLINE; displayName?: string [1–40] }`
- **restaurantSettings** — `{ name: string [2–120]; address: string [5–300]; phone: string [7–25]; email?: email or null or ; logoUrl?: uri or null or ; coverImageUrl?: uri or null or ; currency: string [3–6]; timezone: string [2–64]; restaurantType: string [2–40]; openingHours: record of string; taxConfig: { taxRatePercent: number [0–50]; serviceChargePercent: number [0–30]; gstin?: string […–20] or null or ; legalName?: string […–150] or null or ; cgstPercent?: number [0–25]; sgstPercent?: number [0–25]; pricesIncludeTax?: boolean }; paymentConfig: { allowCash: boolean; allowOnline: boolean; upiId?: string […–100] or null or ; razorpayKeyId?: string […–80] or null or ; razorpayKeySecret?: string […–120] }; languageConfig?: { defaultLocale: en / hi / es; supportedLocales: array of en / hi / es [1–3 items] }; orderingPreferences: { autoAcceptOrders: boolean; allowGuestOrders: boolean; enableGames: boolean; autoOutOfStockOnZeroInventory: boolean; overdueThresholdMinutes: integer [3–120] } }`
- **setStaffPin** — `{ pin: string }`
- **staffInvite** — `{ fullName: string [2–120]; email?: email or ; phone?: string [7–25] or ; role: OWNER / MANAGER / WAITER / KITCHEN; department?: string […–80] or ; assignedSection?: string […–80] or ; permissions?: array of string = [] }`
- **staffUpdate** — `{ fullName?: string [2–120]; role?: OWNER / MANAGER / WAITER / KITCHEN; department?: string […–80] or null; assignedSection?: string […–80] or null; permissions?: array of string; status?: ACTIVE / SUSPENDED / REVOKED }`
- **submitFeedback** — `{ orderId: uuid; overallRating: integer [1–5]; foodRating: integer [1–5]; serviceRating: integer [1–5]; waitTimeRating: integer [1–5]; review?: string […–1000] or ; isComplaint?: boolean = false }`
- **updateOrderStatus** — `{ status: ACCEPTED / PREPARING / READY / SERVED / COMPLETED / CANCELLED; notes?: string […–300] }`
- **updateTable** — `{ tableNumber?: string [1–24]; section?: string […–60]; capacity?: integer [1–40]; isActive?: boolean; assignedWaiterId?: uuid or null }`
- **upsertRecipe** — `{ menuItemId: uuid; instructions?: string […–1000] or ; ingredients: array of { ingredientId: uuid; quantityRequired: number (> 0) } }`
- **verifyRazorpayPayment** — `{ razorpayOrderId: string [4–…]; razorpayPaymentId: string [4–…]; razorpaySignature: string [16–…] }`

## Example exchanges

These examples use fictional identifiers and show selected response fields. Actual responses may contain additional fields.

### Customer order

```http
POST /api/customer/orders
Content-Type: application/json

{
  "items": [
    { "menuItemId": "00000000-0000-4000-8000-000000000001", "quantity": 2 }
  ],
  "paymentMethod": "CASH"
}
```

A successful creation returns 201 with an order object, for example

```json
{ "order": { "id": "00000000-0000-4000-8000-000000000002", "status": "PLACED" } }
```

### Kitchen queue and floor overview

`GET /api/kitchen/orders?view=active` returns a queue. An empty response can look like

```json
{ "tickets": [], "stockAlerts": [], "overdueThresholdMinutes": 15 }
```

`GET /api/staff/floor` returns tables, orders and alerts. An empty overview can look like

```json
{ "tables": [], "orders": [], "alerts": [] }
```

### Admin orders

`GET /api/admin/orders?page=1&pageSize=25` returns a page of orders and the total count.

```json
{ "orders": [], "total": 0, "page": 1, "pageSize": 25 }
```

### Errors

For example, an invalid order body can return 400 with a message:

```json
{ "error": "Cart cannot be empty" }
```

A missing dining session on order creation returns 401. A missing resource can return 404, while an invalid order-state transition may return 409. Error messages can vary by validation failure.

### Game moves

The move body depends on the game. Tic-tac-toe uses `cell`, connect four uses `column`, rock-paper-scissors uses `choice` with `ROCK`, `PAPER` or `SCISSORS`, and trivia uses `questionId` and `optionIndex`. The game service validates the move against the current game state.

The table join body may contain `displayName` (1–60 characters). An empty body is also accepted.


## Payment and webhook notes

The checkout routes return application payment results. The webhook accepts the provider event body with the `x-razorpay-signature` header and optionally `x-razorpay-event-id`. Deliver events through the provider integration. The synthetic fragment below illustrates event structure only and is not a signed event.

```json
{ "event": "payment.captured", "payload": { "payment": { "entity": { "id": "example-payment", "order_id": "example-order", "status": "captured" } } } }
```

## Maintaining this reference

When changing a route or its validation, update `scripts/api-reference-catalog.txt` and the relevant schema reference, then run `npm run docs:api`. Run `npm run docs:api:check` in review to detect missing routes or stale generated documentation. Review response descriptions and conditional access manually when business rules change.
