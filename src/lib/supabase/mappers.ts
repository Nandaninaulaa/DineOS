import { normalizeLanguageConfig } from '@/lib/i18n/locales';
import type {
  AlertModel,
  BillSplitModel,
  DbAlertRow,
  DbBillSplitRow,
  DbFeedbackRow,
  DbGameMoveRow,
  DbGamePlayerRow,
  DbGameRow,
  DbIngredientRow,
  DbInventoryRow,
  DbMenuCategoryRow,
  DbMenuItemCustomizationRow,
  DbMenuItemRow,
  DbNotificationRow,
  DbOrderItemRow,
  DbOrderRow,
  DbOrderStatusHistoryRow,
  DbPaymentRefundRow,
  DbPaymentRow,
  DbProfileRow,
  DbReceiptRow,
  DbRecipeIngredientRow,
  DbRecipeRow,
  DbRestaurantMemberRow,
  DbRestaurantRow,
  DbRestaurantTableRow,
  DbSplitItemRow,
  DbSplitParticipantRow,
  DbStaffInvitationRow,
  DbStockMovementRow,
  DbTableSessionParticipantRow,
  DbTableSessionRow,
  FeedbackModel,
  GameModel,
  GameMoveModel,
  GamePlayerModel,
  IngredientModel,
  InventoryModel,
  MenuCategoryModel,
  MenuItemCustomizationModel,
  MenuItemModel,
  NotificationModel,
  OrderItemModel,
  OrderModel,
  OrderStatusHistoryModel,
  PaymentModel,
  PaymentRefundModel,
  ProfileModel,
  ReceiptModel,
  RecipeIngredientModel,
  RecipeModel,
  RestaurantMemberModel,
  RestaurantModel,
  RestaurantTableModel,
  SplitItemModel,
  SplitParticipantModel,
  StaffInvitationModel,
  StockMovementModel,
  TableSessionModel,
  TableSessionParticipantModel,
} from '@/types/database';

export function unwrapRelation<T>(rel: T | T[] | null | undefined): T | null {
  if (!rel) return null;
  return Array.isArray(rel) ? (rel[0] ?? null) : rel;
}

export function mapRestaurant(row: DbRestaurantRow): RestaurantModel {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    logoUrl: row.logo_url,
    coverImageUrl: row.cover_image_url,
    address: row.address,
    phone: row.phone,
    email: row.email,
    currency: row.currency,
    timezone: row.timezone,
    restaurantType: row.restaurant_type,
    openingHours: row.opening_hours,
    taxConfig: row.tax_config,
    paymentConfig: row.payment_config,
    orderingPreferences: row.ordering_preferences,
    languageConfig: normalizeLanguageConfig(row.language_config),
    onboardingProgress: row.onboarding_progress,
    orderSequence: Number(row.order_sequence),
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapProfile(row: DbProfileRow): ProfileModel {
  return {
    id: row.id,
    fullName: row.full_name,
    phone: row.phone,
    email: row.email,
    avatarUrl: row.avatar_url,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapMember(row: DbRestaurantMemberRow): RestaurantMemberModel {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    userId: row.user_id,
    role: row.role,
    status: row.status,
    permissions: Array.isArray(row.permissions) ? row.permissions : [],
    department: row.department,
    assignedSection: row.assigned_section,
    pinHash: row.pin_hash,
    pinFailedAttempts: Number(row.pin_failed_attempts ?? 0),
    pinLockedUntil: row.pin_locked_until,
    invitedBy: row.invited_by,
    joinedAt: row.joined_at,
    lastActiveAt: row.last_active_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapInvitation(row: DbStaffInvitationRow): StaffInvitationModel {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    fullName: row.full_name,
    email: row.email,
    phone: row.phone,
    role: row.role,
    department: row.department,
    assignedSection: row.assigned_section,
    permissions: Array.isArray(row.permissions) ? row.permissions : [],
    invitationTokenHash: row.invitation_token_hash,
    invitedBy: row.invited_by,
    status: row.status,
    expiresAt: row.expires_at,
    acceptedAt: row.accepted_at,
    acceptedByUserId: row.accepted_by_user_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapTable(row: DbRestaurantTableRow): RestaurantTableModel {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    tableNumber: row.table_number,
    section: row.section,
    capacity: Number(row.capacity),
    qrToken: row.qr_token,
    isActive: row.is_active,
    assignedWaiterId: row.assigned_waiter_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapTableSession(row: DbTableSessionRow): TableSessionModel {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    tableId: row.table_id,
    status: row.status,
    openedAt: row.opened_at,
    closedAt: row.closed_at,
    closedBy: row.closed_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapParticipant(row: DbTableSessionParticipantRow): TableSessionParticipantModel {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    tableSessionId: row.table_session_id,
    customerId: row.customer_id,
    guestSessionId: row.guest_session_id,
    displayName: row.display_name,
    joinedAt: row.joined_at,
  };
}

export function mapCategory(row: DbMenuCategoryRow): MenuCategoryModel {
  return {
    translations: row.translations ?? {},
    id: row.id,
    restaurantId: row.restaurant_id,
    name: row.name,
    description: row.description,
    displayOrder: Number(row.display_order ?? 0),
    isActive: row.is_active,
    archivedAt: row.archived_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapMenuItem(row: DbMenuItemRow): MenuItemModel {
  return {
    translations: row.translations ?? {},
    id: row.id,
    restaurantId: row.restaurant_id,
    categoryId: row.category_id,
    name: row.name,
    description: row.description,
    pricePaise: Number(row.price_paise),
    imageUrl: row.image_url,
    dietaryType: row.dietary_type,
    prepTimeMinutes: Number(row.prep_time_minutes ?? 15),
    availabilityWindows: row.availability_windows ?? null,
    isAvailable: row.is_available,
    isPopular: row.is_popular,
    isRecommended: row.is_recommended,
    isArchived: row.is_archived,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapCustomization(row: DbMenuItemCustomizationRow): MenuItemCustomizationModel {
  return {
    translations: row.translations ?? {},
    id: row.id,
    restaurantId: row.restaurant_id,
    menuItemId: row.menu_item_id,
    groupName: row.group_name,
    optionType: row.option_type,
    name: row.name,
    priceDeltaPaise: Number(row.price_delta_paise ?? 0),
    isRequired: row.is_required,
    maxSelections: Number(row.max_selections ?? 1),
    isAvailable: row.is_available,
    displayOrder: Number(row.display_order ?? 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapOrder(row: DbOrderRow): OrderModel {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    tableId: row.table_id,
    tableSessionId: row.table_session_id,
    customerId: row.customer_id,
    guestSessionId: row.guest_session_id,
    orderNumber: Number(row.order_number),
    status: row.status,
    subtotalPaise: Number(row.subtotal_paise),
    taxAmountPaise: Number(row.tax_amount_paise ?? 0),
    serviceChargePaise: Number(row.service_charge_paise ?? 0),
    discountAmountPaise: Number(row.discount_amount_paise ?? 0),
    totalAmountPaise: Number(row.total_amount_paise),
    paymentStatus: row.payment_status,
    preferredPaymentMethod: row.preferred_payment_method,
    specialInstructions: row.special_instructions,
    idempotencyKey: row.idempotency_key ?? null,
    pricingSnapshot: row.pricing_snapshot ?? {},
    inventoryDeductedAt: row.inventory_deducted_at,
    inventoryRestoredAt: row.inventory_restored_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapOrderItem(row: DbOrderItemRow): OrderItemModel {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    orderId: row.order_id,
    menuItemId: row.menu_item_id,
    itemNameSnapshot: row.item_name_snapshot,
    quantity: Number(row.quantity),
    unitPriceSnapshotPaise: Number(row.unit_price_snapshot_paise),
    customizationSnapshot: Array.isArray(row.customization_snapshot)
      ? row.customization_snapshot
      : [],
    specialInstructions: row.special_instructions,
    totalPricePaise: Number(row.total_price_paise),
    createdAt: row.created_at,
  };
}

export function mapOrderStatusHistory(row: DbOrderStatusHistoryRow): OrderStatusHistoryModel {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    orderId: row.order_id,
    previousStatus: row.previous_status,
    newStatus: row.new_status,
    changedBy: row.changed_by,
    notes: row.notes,
    changedAt: row.changed_at,
  };
}

export function mapBillSplit(row: DbBillSplitRow): BillSplitModel {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    orderId: row.order_id,
    splitType: row.split_type,
    totalAmountPaise: Number(row.total_amount_paise),
    status: row.status,
    createdBy: row.created_by,
    settledAt: row.settled_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapSplitParticipant(row: DbSplitParticipantRow): SplitParticipantModel {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    billSplitId: row.bill_split_id,
    participantName: row.participant_name,
    customerId: row.customer_id,
    guestSessionId: row.guest_session_id,
    subtotalPaise: Number(row.subtotal_paise ?? 0),
    taxPaise: Number(row.tax_paise ?? 0),
    discountPaise: Number(row.discount_paise ?? 0),
    amountDuePaise: Number(row.amount_due_paise),
    amountPaidPaise: Number(row.amount_paid_paise ?? 0),
    paymentMethod: row.payment_method,
    paymentStatus: row.payment_status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapSplitItem(row: DbSplitItemRow): SplitItemModel {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    billSplitId: row.bill_split_id,
    splitParticipantId: row.split_participant_id,
    orderItemId: row.order_item_id,
    quantityAllocated: String(row.quantity_allocated),
    amountPaise: Number(row.amount_paise),
    createdAt: row.created_at,
  };
}

export function mapPayment(row: DbPaymentRow): PaymentModel {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    orderId: row.order_id,
    splitParticipantId: row.split_participant_id,
    amountPaise: Number(row.amount_paise),
    method: row.method,
    status: row.status,
    idempotencyKey: row.idempotency_key,
    razorpayOrderId: row.razorpay_order_id,
    razorpayPaymentId: row.razorpay_payment_id,
    razorpaySignature: row.razorpay_signature,
    confirmedBy: row.confirmed_by,
    confirmedAt: row.confirmed_at,
    failureReason: row.failure_reason,
    refundedAmountPaise: Number(row.refunded_amount_paise ?? 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapPaymentRefund(row: DbPaymentRefundRow): PaymentRefundModel {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    paymentId: row.payment_id,
    requestKey: row.request_key,
    amountPaise: Number(row.amount_paise),
    reason: row.reason,
    status: row.status,
    providerRefundId: row.provider_refund_id,
    failureReason: row.failure_reason,
    actorUserId: row.actor_user_id,
    actorMemberId: row.actor_member_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapReceipt(row: DbReceiptRow): ReceiptModel {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    orderId: row.order_id,
    customerId: row.customer_id,
    receiptNumber: row.receipt_number,
    documentType: row.document_type,
    snapshotData: row.snapshot_data,
    storagePath: row.storage_path,
    generatedAt: row.generated_at,
  };
}

export function mapIngredient(row: DbIngredientRow): IngredientModel {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    name: row.name,
    sku: row.sku,
    unit: row.unit,
    costPerUnitPaise: Number(row.cost_per_unit_paise ?? 0),
    supplier: row.supplier,
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapInventory(row: DbInventoryRow): InventoryModel {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    ingredientId: row.ingredient_id,
    currentQuantity: String(row.current_quantity ?? '0.000'),
    lowStockThreshold: String(row.low_stock_threshold ?? '0.000'),
    updatedAt: row.updated_at,
  };
}

export function mapRecipe(row: DbRecipeRow): RecipeModel {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    menuItemId: row.menu_item_id,
    instructions: row.instructions,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapRecipeIngredient(row: DbRecipeIngredientRow): RecipeIngredientModel {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    recipeId: row.recipe_id,
    ingredientId: row.ingredient_id,
    quantityRequired: String(row.quantity_required),
    createdAt: row.created_at,
  };
}

export function mapStockMovement(row: DbStockMovementRow): StockMovementModel {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    ingredientId: row.ingredient_id,
    movementType: row.movement_type,
    quantityDelta: String(row.quantity_delta),
    balanceAfter: String(row.balance_after),
    referenceOrderId: row.reference_order_id,
    idempotencyKey: row.idempotency_key,
    notes: row.notes,
    performedBy: row.performed_by,
    createdAt: row.created_at,
  };
}

export function mapFeedback(row: DbFeedbackRow): FeedbackModel {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    orderId: row.order_id,
    customerId: row.customer_id,
    guestSessionId: row.guest_session_id,
    overallRating: Number(row.overall_rating),
    foodRating: Number(row.food_rating),
    serviceRating: Number(row.service_rating),
    waitTimeRating: Number(row.wait_time_rating),
    review: row.review,
    isComplaint: row.is_complaint,
    editCount: Number(row.edit_count ?? 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapAlert(row: DbAlertRow): AlertModel {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    type: row.type,
    priority: row.priority,
    status: row.status,
    title: row.title,
    description: row.description,
    relatedEntityType: row.related_entity_type,
    relatedEntityId: row.related_entity_id,
    dedupeKey: row.dedupe_key,
    assignedTo: row.assigned_to,
    acknowledgedBy: row.acknowledged_by,
    acknowledgedAt: row.acknowledged_at,
    resolvedBy: row.resolved_by,
    resolvedAt: row.resolved_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapNotification(row: DbNotificationRow): NotificationModel {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    userId: row.user_id,
    type: row.type,
    title: row.title,
    body: row.body,
    link: row.link,
    isRead: row.is_read,
    readAt: row.read_at,
    createdAt: row.created_at,
  };
}

export function mapGame(row: DbGameRow): GameModel {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    gameType: row.game_type,
    mode: row.mode,
    status: row.status,
    hostTableId: row.host_table_id,
    hostSessionId: row.host_session_id,
    invitedTableId: row.invited_table_id,
    invitedSessionId: row.invited_session_id,
    state: row.state ?? {},
    currentTurnPlayerId: row.current_turn_player_id,
    winnerPlayerId: row.winner_player_id,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function mapGamePlayer(row: DbGamePlayerRow): GamePlayerModel {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    gameId: row.game_id,
    tableId: row.table_id,
    tableSessionId: row.table_session_id,
    customerId: row.customer_id,
    guestSessionId: row.guest_session_id,
    displayName: row.display_name,
    symbolOrSlot: row.symbol_or_slot,
    score: Number(row.score ?? 0),
    status: row.status,
    createdAt: row.created_at,
  };
}

export function mapGameMove(row: DbGameMoveRow): GameMoveModel {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    gameId: row.game_id,
    playerId: row.player_id,
    moveNumber: Number(row.move_number),
    movePayload: row.move_payload ?? {},
    createdAt: row.created_at,
  };
}
