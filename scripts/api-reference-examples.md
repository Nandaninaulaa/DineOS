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

