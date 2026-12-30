<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class PaymongoCheckout extends Model
{
    use HasUuids;

    protected $fillable = [
        'invoice_id', 'customer_id', 'account_number', 'checkout_session_id', 'checkout_type',
        'other_service_invoice_id',
        'payment_intent_id', 'payment_method_id', 'paymongo_payment_id', 'payment_intent_client_key',
        'qr_image_url', 'webhook_event_id', 'reference_number', 'amount', 'status', 'paid_at',
        'expires_at', 'payment_id',
        'advance_payment_date', 'covered_cycle_date', 'initiated_by',
        'provider_gross_amount', 'provider_fee', 'provider_net_amount',
        'provider_payment_method', 'provider_balance_transaction_id',
        'settlement_status', 'settlement_captured_at',
    ];
    protected function casts(): array { return ['amount' => 'float', 'provider_gross_amount' => 'float', 'provider_fee' => 'float', 'provider_net_amount' => 'float', 'paid_at' => 'datetime', 'expires_at' => 'datetime', 'settlement_captured_at' => 'datetime', 'advance_payment_date' => 'date', 'covered_cycle_date' => 'date']; }
    public function invoice(): BelongsTo { return $this->belongsTo(Invoice::class); }
    public function otherServiceInvoice(): BelongsTo { return $this->belongsTo(OtherServiceInvoice::class); }
    public function customer(): BelongsTo { return $this->belongsTo(Customer::class); }
    public function payment(): BelongsTo { return $this->belongsTo(Payment::class); }
}
