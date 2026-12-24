# Suppliers and purchase orders

Open **Suppliers & purchases** in the admin portal. Owners and managers with inventory-management permission can manage suppliers and orders. Search suppliers by name and deactivate a supplier to prevent new orders.

Create a draft with one supplier and one or more inventory ingredients. Quantities use the ingredient's existing unit and support three decimal places. Unit costs are stored in paise. Expected delivery dates are optional.

## Order lifecycle

- Draft orders can be edited, submitted or cancelled.
- Submitted orders can receive goods or be cancelled.
- Each receipt records quantities and notes. A partial receipt leaves the order open for further receiving.
- Fully received orders are complete. Cancelling a partially received order preserves its receipts and stock movements and cancels the remaining quantity.

Creating or submitting an order leaves stock unchanged. Receiving calls the existing inventory RESTOCK function in the same transaction as the receipt and order updates. Repeating the same receipt request ID and payload returns the existing result without adding stock again. Order details show receipt history.

Apply `supabase/migrations/00009_supplier_purchase_orders.sql` before deploying. Run `npm test` for the purchase-order transaction tests. These use an in-process PostgreSQL fixture and the existing inventory RPC.
