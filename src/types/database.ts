import type { LanguageConfig, MenuTranslations } from '@/lib/i18n/locales';
import type { AvailabilityWindow, MenuAvailabilityReason } from '@/services/menu/availability';

export type MemberRole = 'OWNER' | 'MANAGER' | 'WAITER' | 'KITCHEN' | 'CUSTOMER';
export type MemberStatus = 'INVITED' | 'ACTIVE' | 'SUSPENDED' | 'REVOKED';
export type InvitationStatus = 'PENDING' | 'ACCEPTED' | 'EXPIRED' | 'REVOKED';
export type TableSessionStatus = 'ACTIVE' | 'CLOSING' | 'CLOSED';
export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'READY'
  | 'SERVED'
  | 'COMPLETED'
  | 'CANCELLED';
export type PaymentMethod = 'UPI' | 'CASH' | 'CARD' | 'NETBANKING';
export type PaymentStatus =
  | 'PENDING'
  | 'SUCCESS'
  | 'FAILED'
  | 'REFUNDED'
  | 'PARTIALLY_REFUNDED';
export type RefundStatus = 'PENDING' | 'PROCESSED' | 'FAILED';
export type DocumentType = 'ORDER_CONFIRMATION' | 'PAYMENT_RECEIPT' | 'GST_TAX_INVOICE';
export type SplitType = 'EQUAL' | 'ITEM_BASED' | 'CUSTOM';
export type BillSplitStatus = 'OPEN' | 'PARTIALLY_PAID' | 'SETTLED' | 'CANCELLED';
export type AlertType =
  | 'NEW_ORDER'
  | 'ORDER_READY'
  | 'CALL_WAITER'
  | 'BILL_REQUEST'
  | 'LOW_STOCK'
  | 'PAYMENT_FAILED'
  | 'ORDER_DELAYED'
  | 'CUSTOMER_FEEDBACK';
export type AlertPriority = 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
export type AlertStatus = 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED';
export type StockMovementType =
  | 'RESTOCK'
  | 'ORDER_DEDUCTION'
  | 'ORDER_CANCEL_RESTORE'
  | 'ADJUSTMENT'
  | 'WASTAGE';
export type GameType = 'TIC_TAC_TOE' | 'TRIVIA' | 'ROCK_PAPER_SCISSORS' | 'CONNECT_FOUR';
export type GameMode = 'SAME_TABLE' | 'CROSS_TABLE';
export type GameStatus = 'PENDING_INVITE' | 'ACTIVE' | 'COMPLETED' | 'DECLINED' | 'EXPIRED';
export type GamePlayerStatus = 'INVITED' | 'ACCEPTED' | 'DECLINED';
export type DietaryType = 'VEG' | 'NON_VEG' | 'EGG' | 'VEGAN';
export type CustomizationType = 'VARIANT' | 'ADDON';

export interface OpeningHoursConfig {
  mon: string;
  tue: string;
  wed: string;
  thu: string;
  fri: string;
  sat: string;
  sun: string;
}

export interface TaxConfig {
  taxRatePercent: number;
  serviceChargePercent: number;
  gstin?: string | null;
  legalName?: string | null;
  cgstPercent?: number;
  sgstPercent?: number;
  pricesIncludeTax?: boolean;
  serviceChargeApplyAfterDiscount?: boolean;
  discountRules?: Array<{ id: string; label: string; enabled: boolean; type: 'PERCENTAGE' | 'FIXED'; value: number; priority: number; startsAt?: string | null; endsAt?: string | null; minimumSubtotalPaise?: number; menuItemIds?: string[]; categoryIds?: string[]; requiresCustomer?: boolean }>;
}

export interface PaymentConfig {
  allowCash: boolean;
  allowOnline: boolean;
  upiId?: string | null;
  razorpayKeyId?: string | null;
  razorpayKeySecretEncrypted?: string | null;
}

export interface OrderingPreferences {
  autoAcceptOrders: boolean;
  allowGuestOrders: boolean;
  enableGames: boolean;
  autoOutOfStockOnZeroInventory: boolean;
  overdueThresholdMinutes: number;
}

export interface OnboardingProgress {
  profileCompleted: boolean;
  menuAdded: boolean;
  tablesConfigured: boolean;
  qrGenerated: boolean;
  staffInvited: boolean;
  paymentsConfigured: boolean;
  inventoryConfigured: boolean;
}

export interface OrderCustomizationSnapshot {
  customizationId: string;
  groupName: string;
  optionType: 'VARIANT' | 'ADDON';
  name: string;
  priceDeltaPaise: number;
}

export interface ReceiptSnapshotData {
  restaurant: {
    name: string;
    legalName?: string | null;
    gstin?: string | null;
    address: string;
    phone: string;
    email?: string | null;
    currency: string;
  };
  order: {
    id: string;
    orderNumber: number;
    tableNumber?: string | null;
    createdAt: string;
  };
  customer?: {
    fullName?: string | null;
    phone?: string | null;
  };
  items: Array<{
    name: string;
    quantity: number;
    unitPricePaise: number;
    totalPricePaise: number;
    customizations?: string;
  }>;
  financials: {
    subtotalPaise: number;
    taxPaise: number;
    taxRatePercent: number;
    cgstPercent?: number;
    sgstPercent?: number;
    serviceChargePaise: number;
    serviceChargePercent: number;
    discountPaise: number;
    totalPaise: number;
    paidPaise: number;
    paymentMethod?: string | null;
    paymentStatus: string;
  };
}

// ============================================================
// Raw Supabase snake_case Row Interfaces
// ============================================================

export interface DbRestaurantRow {
  id: string;
  slug: string;
  name: string;
  logo_url: string | null;
  cover_image_url: string | null;
  address: string;
  phone: string;
  email: string | null;
  currency: string;
  timezone: string;
  restaurant_type: string;
  opening_hours: OpeningHoursConfig;
  tax_config: TaxConfig;
  payment_config: PaymentConfig;
  ordering_preferences: OrderingPreferences;
  language_config?: LanguageConfig | null;
  onboarding_progress: OnboardingProgress;
  order_sequence: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface DbProfileRow {
  id: string;
  full_name: string | null;
  phone: string | null;
  email: string | null;
  avatar_url: string | null;
  created_at: string;
  updated_at: string;
}

export interface DbRestaurantMemberRow {
  id: string;
  restaurant_id: string;
  user_id: string;
  role: MemberRole;
  status: MemberStatus;
  permissions: string[];
  department: string | null;
  assigned_section: string | null;
  pin_hash: string | null;
  pin_failed_attempts: number;
  pin_locked_until: string | null;
  invited_by: string | null;
  joined_at: string | null;
  last_active_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface DbStaffInvitationRow {
  id: string;
  restaurant_id: string;
  full_name: string;
  email: string | null;
  phone: string | null;
  role: MemberRole;
  department: string | null;
  assigned_section: string | null;
  permissions: string[];
  invitation_token_hash: string;
  invited_by: string;
  status: InvitationStatus;
  expires_at: string;
  accepted_at: string | null;
  accepted_by_user_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface DbStaffAuditLogRow {
  id: string;
  restaurant_id: string | null;
  actor_user_id: string | null;
  actor_member_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  metadata: Record<string, unknown> | null;
  ip_address: string | null;
  created_at: string;
}

export interface DbRestaurantTableRow {
  id: string;
  restaurant_id: string;
  table_number: string;
  section: string | null;
  capacity: number;
  qr_token: string;
  is_active: boolean;
  assigned_waiter_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface DbTableSessionRow {
  id: string;
  restaurant_id: string;
  table_id: string;
  status: TableSessionStatus;
  opened_at: string;
  closed_at: string | null;
  closed_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface DbTableSessionParticipantRow {
  id: string;
  restaurant_id: string;
  table_session_id: string;
  customer_id: string | null;
  guest_session_id: string | null;
  display_name: string;
  joined_at: string;
}

export interface DbMenuCategoryRow {
  translations?: MenuTranslations | null;
  id: string;
  restaurant_id: string;
  name: string;
  description: string | null;
  display_order: number;
  is_active: boolean;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface DbMenuItemRow {
  translations?: MenuTranslations | null;
  id: string;
  restaurant_id: string;
  category_id: string;
  name: string;
  description: string | null;
  price_paise: number;
  image_url: string | null;
  dietary_type: DietaryType;
  prep_time_minutes: number;
  availability_windows?: AvailabilityWindow[] | null;
  is_available: boolean;
  is_popular: boolean;
  is_recommended: boolean;
  is_archived: boolean;
  created_at: string;
  updated_at: string;
}

export interface DbMenuItemCustomizationRow {
  translations?: MenuTranslations | null;
  id: string;
  restaurant_id: string;
  menu_item_id: string;
  group_name: string;
  option_type: CustomizationType;
  name: string;
  price_delta_paise: number;
  is_required: boolean;
  max_selections: number;
  is_available: boolean;
  display_order: number;
  created_at: string;
  updated_at: string;
}

export interface DbOrderRow {
  id: string;
  restaurant_id: string;
  table_id: string | null;
  table_session_id: string | null;
  customer_id: string | null;
  guest_session_id: string | null;
  order_number: number;
  status: OrderStatus;
  subtotal_paise: number;
  tax_amount_paise: number;
  service_charge_paise: number;
  discount_amount_paise: number;
  total_amount_paise: number;
  payment_status: PaymentStatus;
  preferred_payment_method: PaymentMethod | null;
  special_instructions: string | null;
  idempotency_key?: string | null;
  pricing_snapshot?: Record<string, unknown>;
  inventory_deducted_at: string | null;
  inventory_restored_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface DbOrderIdempotencyKeyRow {
  id: string;
  restaurant_id: string;
  table_session_id: string;
  actor_key: string;
  idempotency_key: string;
  payload_hash: string;
  status: 'IN_PROGRESS' | 'COMPLETED';
  order_id: string | null;
  expires_at: string;
  created_at: string;
  updated_at: string;
}

export interface DbOrderItemRow {
  id: string;
  restaurant_id: string;
  order_id: string;
  menu_item_id: string | null;
  item_name_snapshot: string;
  quantity: number;
  unit_price_snapshot_paise: number;
  customization_snapshot: OrderCustomizationSnapshot[];
  special_instructions: string | null;
  total_price_paise: number;
  created_at: string;
}

export interface DbOrderStatusHistoryRow {
  id: string;
  restaurant_id: string;
  order_id: string;
  previous_status: OrderStatus | null;
  new_status: OrderStatus;
  changed_by: string | null;
  notes: string | null;
  changed_at: string;
}

export interface DbBillSplitRow {
  id: string;
  restaurant_id: string;
  order_id: string;
  split_type: SplitType;
  total_amount_paise: number;
  status: BillSplitStatus;
  created_by: string | null;
  settled_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface DbSplitParticipantRow {
  id: string;
  restaurant_id: string;
  bill_split_id: string;
  participant_name: string;
  customer_id: string | null;
  guest_session_id: string | null;
  subtotal_paise: number;
  tax_paise: number;
  discount_paise: number;
  amount_due_paise: number;
  amount_paid_paise: number;
  payment_method: PaymentMethod | null;
  payment_status: PaymentStatus;
  created_at: string;
  updated_at: string;
}

export interface DbSplitItemRow {
  id: string;
  restaurant_id: string;
  bill_split_id: string;
  split_participant_id: string;
  order_item_id: string;
  quantity_allocated: string | number;
  amount_paise: number;
  created_at: string;
}

export interface DbPaymentRow {
  id: string;
  restaurant_id: string;
  order_id: string;
  split_participant_id: string | null;
  amount_paise: number;
  method: PaymentMethod;
  status: PaymentStatus;
  idempotency_key: string;
  razorpay_order_id: string | null;
  razorpay_payment_id: string | null;
  razorpay_signature: string | null;
  confirmed_by: string | null;
  confirmed_at: string | null;
  failure_reason: string | null;
  refunded_amount_paise: number;
  created_at: string;
  updated_at: string;
}

export interface DbPaymentRefundRow {
  id: string;
  restaurant_id: string;
  payment_id: string;
  request_key: string;
  amount_paise: number;
  reason: string;
  status: RefundStatus;
  provider_refund_id: string | null;
  failure_reason: string | null;
  actor_user_id: string | null;
  actor_member_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface DbReceiptRow {
  id: string;
  restaurant_id: string;
  order_id: string;
  customer_id: string | null;
  receipt_number: string;
  document_type: DocumentType;
  snapshot_data: ReceiptSnapshotData;
  storage_path: string | null;
  generated_at: string;
}

export interface DbIngredientRow {
  id: string;
  restaurant_id: string;
  name: string;
  sku: string | null;
  unit: string;
  cost_per_unit_paise: number;
  supplier: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface DbInventoryRow {
  id: string;
  restaurant_id: string;
  ingredient_id: string;
  current_quantity: string | number;
  low_stock_threshold: string | number;
  updated_at: string;
}

export interface DbRecipeRow {
  id: string;
  restaurant_id: string;
  menu_item_id: string;
  instructions: string | null;
  created_at: string;
  updated_at: string;
}

export interface DbRecipeIngredientRow {
  id: string;
  restaurant_id: string;
  recipe_id: string;
  ingredient_id: string;
  quantity_required: string | number;
  created_at: string;
}

export interface DbStockMovementRow {
  id: string;
  restaurant_id: string;
  ingredient_id: string;
  movement_type: StockMovementType;
  quantity_delta: string | number;
  balance_after: string | number;
  reference_order_id: string | null;
  idempotency_key: string | null;
  notes: string | null;
  performed_by: string | null;
  created_at: string;
  wastage_reason?: string | null;
  unit_snapshot?: string | null;
  cost_per_unit_paise_snapshot?: number | null;
}

export interface DbFeedbackRow {
  id: string;
  restaurant_id: string;
  order_id: string;
  customer_id: string | null;
  guest_session_id: string | null;
  overall_rating: number;
  food_rating: number;
  service_rating: number;
  wait_time_rating: number;
  review: string | null;
  is_complaint: boolean;
  edit_count: number;
  created_at: string;
  updated_at: string;
}

export interface DbAlertRow {
  id: string;
  restaurant_id: string;
  type: AlertType;
  priority: AlertPriority;
  status: AlertStatus;
  title: string;
  description: string;
  related_entity_type: string | null;
  related_entity_id: string | null;
  dedupe_key: string | null;
  assigned_to: string | null;
  acknowledged_by: string | null;
  acknowledged_at: string | null;
  resolved_by: string | null;
  resolved_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface DbNotificationRow {
  id: string;
  restaurant_id: string;
  user_id: string;
  type: string;
  title: string;
  body: string;
  link: string | null;
  is_read: boolean;
  read_at: string | null;
  created_at: string;
}

export interface DbGameRow {
  id: string;
  restaurant_id: string;
  game_type: GameType;
  mode: GameMode;
  status: GameStatus;
  host_table_id: string;
  host_session_id: string;
  invited_table_id: string | null;
  invited_session_id: string | null;
  state: Record<string, unknown>;
  current_turn_player_id: string | null;
  winner_player_id: string | null;
  expires_at: string;
  created_at: string;
  updated_at: string;
}

export interface DbGamePlayerRow {
  id: string;
  restaurant_id: string;
  game_id: string;
  table_id: string;
  table_session_id: string;
  customer_id: string | null;
  guest_session_id: string | null;
  display_name: string;
  symbol_or_slot: string;
  score: number;
  status: GamePlayerStatus;
  created_at: string;
}

export interface DbGameMoveRow {
  id: string;
  restaurant_id: string;
  game_id: string;
  player_id: string;
  move_number: number;
  move_payload: Record<string, unknown>;
  created_at: string;
}

// ============================================================
// CamelCase Domain Models (API & Service Layer Contracts)
// ============================================================

export interface RestaurantModel {
  id: string;
  slug: string;
  name: string;
  logoUrl: string | null;
  coverImageUrl: string | null;
  address: string;
  phone: string;
  email: string | null;
  currency: string;
  timezone: string;
  restaurantType: string;
  openingHours: OpeningHoursConfig;
  taxConfig: TaxConfig;
  paymentConfig: PaymentConfig;
  orderingPreferences: OrderingPreferences;
  languageConfig?: LanguageConfig;
  onboardingProgress: OnboardingProgress;
  orderSequence: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProfileModel {
  id: string;
  fullName: string | null;
  phone: string | null;
  email: string | null;
  avatarUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RestaurantMemberModel {
  id: string;
  restaurantId: string;
  userId: string;
  role: MemberRole;
  status: MemberStatus;
  permissions: string[];
  department: string | null;
  assignedSection: string | null;
  pinHash: string | null;
  pinFailedAttempts: number;
  pinLockedUntil: string | null;
  invitedBy: string | null;
  joinedAt: string | null;
  lastActiveAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StaffInvitationModel {
  id: string;
  restaurantId: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  role: MemberRole;
  department: string | null;
  assignedSection: string | null;
  permissions: string[];
  invitationTokenHash: string;
  invitedBy: string;
  status: InvitationStatus;
  expiresAt: string;
  acceptedAt: string | null;
  acceptedByUserId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RestaurantTableModel {
  id: string;
  restaurantId: string;
  tableNumber: string;
  section: string | null;
  capacity: number;
  qrToken: string;
  isActive: boolean;
  assignedWaiterId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TableSessionModel {
  id: string;
  restaurantId: string;
  tableId: string;
  status: TableSessionStatus;
  openedAt: string;
  closedAt: string | null;
  closedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TableSessionParticipantModel {
  id: string;
  restaurantId: string;
  tableSessionId: string;
  customerId: string | null;
  guestSessionId: string | null;
  displayName: string;
  joinedAt: string;
}

export interface MenuCategoryModel {
  translations?: MenuTranslations;
  id: string;
  restaurantId: string;
  name: string;
  description: string | null;
  displayOrder: number;
  isActive: boolean;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface MenuItemModel {
  translations?: MenuTranslations;
  id: string;
  restaurantId: string;
  categoryId: string;
  name: string;
  description: string | null;
  pricePaise: number;
  imageUrl: string | null;
  dietaryType: DietaryType;
  prepTimeMinutes: number;
  availabilityWindows?: AvailabilityWindow[] | null;
  availabilityReason?: MenuAvailabilityReason;
  isAvailable: boolean;
  isPopular: boolean;
  isRecommended: boolean;
  isArchived: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface MenuItemCustomizationModel {
  translations?: MenuTranslations;
  id: string;
  restaurantId: string;
  menuItemId: string;
  groupName: string;
  optionType: CustomizationType;
  name: string;
  priceDeltaPaise: number;
  isRequired: boolean;
  maxSelections: number;
  isAvailable: boolean;
  displayOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface OrderModel {
  id: string;
  restaurantId: string;
  tableId: string | null;
  tableSessionId: string | null;
  customerId: string | null;
  guestSessionId: string | null;
  orderNumber: number;
  status: OrderStatus;
  subtotalPaise: number;
  taxAmountPaise: number;
  serviceChargePaise: number;
  discountAmountPaise: number;
  totalAmountPaise: number;
  paymentStatus: PaymentStatus;
  preferredPaymentMethod: PaymentMethod | null;
  specialInstructions: string | null;
  idempotencyKey?: string | null;
  pricingSnapshot?: Record<string, unknown>;
  inventoryDeductedAt: string | null;
  inventoryRestoredAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface OrderItemModel {
  id: string;
  restaurantId: string;
  orderId: string;
  menuItemId: string | null;
  itemNameSnapshot: string;
  quantity: number;
  unitPriceSnapshotPaise: number;
  customizationSnapshot: OrderCustomizationSnapshot[];
  specialInstructions: string | null;
  totalPricePaise: number;
  createdAt: string;
}

export interface OrderStatusHistoryModel {
  id: string;
  restaurantId: string;
  orderId: string;
  previousStatus: OrderStatus | null;
  newStatus: OrderStatus;
  changedBy: string | null;
  notes: string | null;
  changedAt: string;
}

export interface BillSplitModel {
  id: string;
  restaurantId: string;
  orderId: string;
  splitType: SplitType;
  totalAmountPaise: number;
  status: BillSplitStatus;
  createdBy: string | null;
  settledAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SplitParticipantModel {
  id: string;
  restaurantId: string;
  billSplitId: string;
  participantName: string;
  customerId: string | null;
  guestSessionId: string | null;
  subtotalPaise: number;
  taxPaise: number;
  discountPaise: number;
  amountDuePaise: number;
  amountPaidPaise: number;
  paymentMethod: PaymentMethod | null;
  paymentStatus: PaymentStatus;
  createdAt: string;
  updatedAt: string;
}

export interface SplitItemModel {
  id: string;
  restaurantId: string;
  billSplitId: string;
  splitParticipantId: string;
  orderItemId: string;
  quantityAllocated: string;
  amountPaise: number;
  createdAt: string;
}

export interface PaymentModel {
  id: string;
  restaurantId: string;
  orderId: string;
  splitParticipantId: string | null;
  amountPaise: number;
  method: PaymentMethod;
  status: PaymentStatus;
  idempotencyKey: string;
  razorpayOrderId: string | null;
  razorpayPaymentId: string | null;
  razorpaySignature: string | null;
  confirmedBy: string | null;
  confirmedAt: string | null;
  failureReason: string | null;
  refundedAmountPaise: number;
  createdAt: string;
  updatedAt: string;
}

export interface PaymentRefundModel {
  id: string;
  restaurantId: string;
  paymentId: string;
  requestKey: string;
  amountPaise: number;
  reason: string;
  status: RefundStatus;
  providerRefundId: string | null;
  failureReason: string | null;
  actorUserId: string | null;
  actorMemberId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReceiptModel {
  id: string;
  restaurantId: string;
  orderId: string;
  customerId: string | null;
  receiptNumber: string;
  documentType: DocumentType;
  snapshotData: ReceiptSnapshotData;
  storagePath: string | null;
  generatedAt: string;
}

export interface IngredientModel {
  id: string;
  restaurantId: string;
  name: string;
  sku: string | null;
  unit: string;
  costPerUnitPaise: number;
  supplier: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface InventoryModel {
  id: string;
  restaurantId: string;
  ingredientId: string;
  currentQuantity: string;
  lowStockThreshold: string;
  updatedAt: string;
}

export interface RecipeModel {
  id: string;
  restaurantId: string;
  menuItemId: string;
  instructions: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RecipeIngredientModel {
  id: string;
  restaurantId: string;
  recipeId: string;
  ingredientId: string;
  quantityRequired: string;
  createdAt: string;
}

export interface StockMovementModel {
  id: string;
  restaurantId: string;
  ingredientId: string;
  movementType: StockMovementType;
  quantityDelta: string;
  balanceAfter: string;
  referenceOrderId: string | null;
  idempotencyKey: string | null;
  notes: string | null;
  performedBy: string | null;
  createdAt: string;
}

export interface FeedbackModel {
  id: string;
  restaurantId: string;
  orderId: string;
  customerId: string | null;
  guestSessionId: string | null;
  overallRating: number;
  foodRating: number;
  serviceRating: number;
  waitTimeRating: number;
  review: string | null;
  isComplaint: boolean;
  editCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface AlertModel {
  id: string;
  restaurantId: string;
  type: AlertType;
  priority: AlertPriority;
  status: AlertStatus;
  title: string;
  description: string;
  relatedEntityType: string | null;
  relatedEntityId: string | null;
  dedupeKey: string | null;
  assignedTo: string | null;
  acknowledgedBy: string | null;
  acknowledgedAt: string | null;
  resolvedBy: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationModel {
  id: string;
  restaurantId: string;
  userId: string;
  type: string;
  title: string;
  body: string;
  link: string | null;
  isRead: boolean;
  readAt: string | null;
  createdAt: string;
}

export interface GameModel {
  id: string;
  restaurantId: string;
  gameType: GameType;
  mode: GameMode;
  status: GameStatus;
  hostTableId: string;
  hostSessionId: string;
  invitedTableId: string | null;
  invitedSessionId: string | null;
  state: Record<string, unknown>;
  currentTurnPlayerId: string | null;
  winnerPlayerId: string | null;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface GamePlayerModel {
  id: string;
  restaurantId: string;
  gameId: string;
  tableId: string;
  tableSessionId: string;
  customerId: string | null;
  guestSessionId: string | null;
  displayName: string;
  symbolOrSlot: string;
  score: number;
  status: GamePlayerStatus;
  createdAt: string;
}

export interface GameMoveModel {
  id: string;
  restaurantId: string;
  gameId: string;
  playerId: string;
  moveNumber: number;
  movePayload: Record<string, unknown>;
  createdAt: string;
}
