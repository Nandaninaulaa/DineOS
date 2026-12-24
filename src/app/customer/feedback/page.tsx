'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Star } from 'lucide-react';
import { Badge, Button, Card, EmptyState, Select, Spinner } from '@/components/ui/primitives';
import { useToast } from '@/components/ui/Toast';
import { useLocale } from '@/contexts/LocaleContext';
import { formatDateTime } from '@/lib/utils';

interface EligibleOrder {
  id: string;
  orderNumber: number;
  status: string;
  restaurantName: string;
  tableNumber: string | null;
  createdAt: string;
  feedback: {
    id: string;
    overallRating: number;
    foodRating: number;
    serviceRating: number;
    waitTimeRating: number;
    review: string | null;
    isComplaint: boolean;
    editCount: number;
  } | null;
}

function RatingGroup({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
}) {
  return (
    <fieldset className="space-y-1.5">
      <legend className="text-xs font-medium text-[#525252]">{label}</legend>
      <div className="flex gap-1.5">
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            aria-pressed={value === n}
            onClick={() => onChange(n)}
            className={`flex h-9 w-10 items-center justify-center rounded-lg border text-xs font-medium transition-colors ${
              n <= value
                ? 'border-[#c2410c] bg-orange-50 text-[#c2410c]'
                : 'border-[#171717]/15 bg-white text-[#737373]'
            }`}
          >
            {n}★
          </button>
        ))}
      </div>
    </fieldset>
  );
}

export default function CustomerFeedbackPage() {
  const { toast } = useToast();
  const { t } = useLocale();
  const [loading, setLoading] = useState(true);
  const [orders, setOrders] = useState<EligibleOrder[]>([]);
  const [selectedOrderId, setSelectedOrderId] = useState('');
  const [overallRating, setOverallRating] = useState(5);
  const [foodRating, setFoodRating] = useState(5);
  const [serviceRating, setServiceRating] = useState(5);
  const [waitTimeRating, setWaitTimeRating] = useState(5);
  const [review, setReview] = useState('');
  const [isComplaint, setIsComplaint] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const syncFormForOrder = (ord: EligibleOrder | undefined) => {
    if (!ord?.feedback) {
      setOverallRating(5);
      setFoodRating(5);
      setServiceRating(5);
      setWaitTimeRating(5);
      setReview('');
      setIsComplaint(false);
      return;
    }
    setOverallRating(ord.feedback.overallRating);
    setFoodRating(ord.feedback.foodRating);
    setServiceRating(ord.feedback.serviceRating);
    setWaitTimeRating(ord.feedback.waitTimeRating);
    setReview(ord.feedback.review || '');
    setIsComplaint(ord.feedback.isComplaint);
  };

  const loadWorkspace = useCallback(async () => {
    try {
      const res = await fetch('/api/customer/feedback', { cache: 'no-store' });
      const json = await res.json();
      if (res.ok) {
        const list: EligibleOrder[] = json.orders || [];
        setOrders(list);
        if (list[0]) {
          setSelectedOrderId((prev) => prev || list[0].id);
          syncFormForOrder(list[0]);
        }
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => void loadWorkspace(), 0);
    return () => clearTimeout(t);
  }, [loadWorkspace]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedOrderId) return;
    setSubmitting(true);
    try {
      const res = await fetch('/api/customer/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderId: selectedOrderId,
          overallRating,
          foodRating,
          serviceRating,
          waitTimeRating,
          review,
          isComplaint,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        toast({ title: t('feedback.failed'), kind: 'error' });
        return;
      }
      toast({ title: t('feedback.success'), kind: 'success' });
      await loadWorkspace();
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) return <Spinner label="Loading eligible orders..." />;

  const selectedOrder = orders.find((o) => o.id === selectedOrderId);

  return (
    <div className="max-w-xl space-y-6">
      <div>
        <h1 className="text-2xl font-medium tracking-tight text-[#1f1b16]">{t('feedback.title')}</h1>
        <p className="text-xs text-[#5e554a]">
          Share your rating once an order has been served or completed
        </p>
      </div>

      {orders.length === 0 ? (
        <EmptyState
          icon={<Star className="h-8 w-8" strokeWidth={1.5} />}
          title={t('feedback.empty')}
          subtitle={t('feedback.emptyDescription')}
          action={
            <Link
              href="/customer/orders"
              className="inline-flex h-9 items-center rounded-lg bg-[#c2410c] px-4 text-xs font-medium text-white"
            >
              {t('common.orders')}
            </Link>
          }
        />
      ) : (
        <Card className="p-6">
          <form onSubmit={handleSubmit} className="space-y-4">
            <Select
              label="Select served order"
              value={selectedOrderId}
              onChange={(e) => {
                const nextId = e.target.value;
                setSelectedOrderId(nextId);
                syncFormForOrder(orders.find((o) => o.id === nextId));
              }}
            >
              {orders.map((o) => (
                <option key={o.id} value={o.id}>
                  {t('orders.orderNumber', { number: o.orderNumber })} · {o.restaurantName} ({formatDateTime(o.createdAt)})
                </option>
              ))}
            </Select>

            {selectedOrder?.feedback && (
              <Badge tone="blue">
                Editing existing submission ({selectedOrder.feedback.editCount}/2 edits used)
              </Badge>
            )}

            <div className="grid gap-4 sm:grid-cols-2">
              <RatingGroup
                label="Overall experience"
                value={overallRating}
                onChange={setOverallRating}
              />
              <RatingGroup label="Food quality" value={foodRating} onChange={setFoodRating} />
              <RatingGroup
                label="Service quality"
                value={serviceRating}
                onChange={setServiceRating}
              />
              <RatingGroup
                label="Waiting time"
                value={waitTimeRating}
                onChange={setWaitTimeRating}
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="feedback-review" className="block text-xs font-medium text-[#525252]">
                Review or suggestion (optional)
              </label>
              <textarea
                id="feedback-review"
                rows={3}
                maxLength={1000}
                value={review}
                onChange={(e) => setReview(e.target.value)}
                placeholder="Tell us what stood out or how we can improve..."
                className="w-full rounded-lg border border-[#171717]/15 p-3 text-sm"
              />
            </div>

            <label className="flex items-center gap-2 text-xs text-[#525252]">
              <input
                type="checkbox"
                checked={isComplaint}
                onChange={(e) => setIsComplaint(e.target.checked)}
                className="h-4 w-4 accent-[#c2410c]"
              />
              Flag this as a complaint for manager follow-up
            </label>

            <Button type="submit" loading={submitting} className="w-full">
              {selectedOrder?.feedback ? t('feedback.update') : t('feedback.submit')}
            </Button>
          </form>
        </Card>
      )}
    </div>
  );
}
