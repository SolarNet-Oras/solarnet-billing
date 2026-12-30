<?php

namespace App\Services;

use App\Models\Invoice;
use App\Models\Customer;
use App\Models\PaymongoCheckout;
use App\Models\OtherServiceInvoice;
use App\Models\Tenant;
use App\Support\CustomerPortalUrl;
use App\Support\CurrentTenant;
use Closure;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;
use RuntimeException;

class PaymongoService
{
    public function __construct(private InvoiceService $invoices) {}

    public function createGcashCheckout(Invoice $invoice, ?string $returnUrl = null): array
    {
        $invoice->loadMissing('customer');
        $key = config('services.paymongo.secret_key');
        if (!$key) throw new RuntimeException('Online payments are not configured yet. Ask SolarNet to add PAYMONGO_SECRET_KEY on the server.');
        if ($invoice->balance <= 0) throw new RuntimeException('This invoice is already paid.');
        if (!$invoice->customer?->account_number) throw new RuntimeException('This invoice cannot be paid online because its customer account number is missing.');

        $customer = $invoice->customer;
        $accountNumber = $customer->account_number;
        $reference = 'SLR-' . $accountNumber . '-' . $invoice->invoice_number . '-' . Str::upper(Str::random(8));
        $origin = CustomerPortalUrl::base();
        $returnUrl = $returnUrl && str_starts_with($returnUrl, $origin . '/pay/')
            ? $returnUrl
            : $origin . '/customer/billing';
        $payload = ['data' => ['attributes' => [
            'line_items' => [[
                'currency' => 'PHP', 'amount' => (int) round($invoice->balance * 100), 'name' => "SolarNet {$accountNumber} - {$invoice->invoice_number}", 'quantity' => 1,
            ]],
            // PayMongo exposes one DOB selector; its hosted page lists only
            // banks activated for this merchant (for example BPI and UBP).
            'payment_method_types' => ['card', 'gcash', 'paymaya', 'dob'],
            'description' => "SolarNet account {$accountNumber}: {$customer->full_name} - invoice {$invoice->invoice_number}",
            'reference_number' => $reference,
            'success_url' => $returnUrl . '?payment=success',
            'cancel_url' => $returnUrl . '?payment=cancelled',
            'billing' => ['name' => $customer->full_name, 'email' => $customer->email, 'phone' => $customer->contact_number],
        ]]];
        $response = Http::withBasicAuth($key, '')->acceptJson()->post(rtrim(config('services.paymongo.base_url'), '/') . '/checkout_sessions', $payload);
        if (!$response->successful()) throw new RuntimeException('PayMongo could not start the online checkout: ' . ($response->json('errors.0.detail') ?? $response->body()));
        $data = $response->json('data');
        $checkoutUrl = $data['attributes']['checkout_url'] ?? null;
        if (!$checkoutUrl) throw new RuntimeException('PayMongo did not return a checkout URL.');
        PaymongoCheckout::create(['invoice_id' => $invoice->id, 'customer_id' => $invoice->customer_id, 'account_number' => $accountNumber, 'checkout_session_id' => $data['id'], 'reference_number' => $reference, 'amount' => $invoice->balance]);
        return ['checkout_url' => $checkoutUrl, 'checkout_session_id' => $data['id'], 'reference_number' => $reference, 'account_number' => $accountNumber, 'customer_name' => $customer->full_name, 'invoice_number' => $invoice->invoice_number];
    }

    /** Create and fully attach a PayMongo Dynamic QR Ph Payment Intent. */
    public function createQrPhPayment(Invoice $invoice): array
    {
        $invoice->loadMissing('customer');
        $secret = config('services.paymongo.secret_key');
        $public = config('services.paymongo.public_key');
        if (!$secret || !$public) {
            throw new RuntimeException('QR Ph payments are not configured. Add PAYMONGO_SECRET_KEY and PAYMONGO_PUBLIC_KEY on the server.');
        }
        if ($invoice->balance <= 0) throw new RuntimeException('This invoice is already paid.');
        if (!$invoice->customer?->account_number) throw new RuntimeException('This invoice cannot be paid online because its customer account number is missing.');

        $customer = $invoice->customer;
        $existing = PaymongoCheckout::query()
            ->where('invoice_id', $invoice->id)
            ->where('checkout_type', 'qr_ph')
            ->whereIn('status', ['pending', 'processing'])
            ->where(function ($query) { $query->whereNull('expires_at')->orWhere('expires_at', '>', now()); })
            ->latest()
            ->first();
        if ($existing) {
            $existing = $this->ensureQrPhImage($existing, $public);
            return $this->qrPhResponse($existing, $customer->full_name, $invoice->invoice_number, $public);
        }

        $accountNumber = $customer->account_number;
        $reference = 'SLR-' . $accountNumber . '-' . $invoice->invoice_number . '-' . Str::upper(Str::random(8));
        $amount = (int) round((float) $invoice->balance * 100);
        if ($amount < 100) throw new RuntimeException('QR Ph requires a minimum payment of PHP 1.00.');
        Log::info('PayMongo QR Ph creation started', ['invoice_id' => $invoice->id, 'account_number' => $accountNumber, 'amount' => $invoice->balance]);
        $response = Http::withBasicAuth($secret, '')->acceptJson()->timeout(20)->post(
            rtrim(config('services.paymongo.base_url'), '/') . '/payment_intents',
            ['data' => ['attributes' => [
                'amount' => $amount,
                'currency' => 'PHP',
                'payment_method_allowed' => ['qrph'],
                'description' => "SolarNet {$accountNumber} - {$invoice->invoice_number}",
            ]]],
        );
        if (!$response->successful()) throw new RuntimeException('PayMongo could not create the QR Ph payment: ' . ($response->json('errors.0.detail') ?? $response->body()));
        $data = $response->json('data', []);
        $intentId = $data['id'] ?? null;
        $clientKey = data_get($data, 'attributes.client_key');
        if (!$intentId || !$clientKey) throw new RuntimeException('PayMongo did not return a QR Ph Payment Intent client key.');

        $checkout = PaymongoCheckout::create([
            'invoice_id' => $invoice->id,
            'customer_id' => $invoice->customer_id,
            'account_number' => $accountNumber,
            'checkout_session_id' => 'qrph-' . Str::lower(Str::random(32)),
            'checkout_type' => 'qr_ph',
            'payment_intent_id' => $intentId,
            'payment_intent_client_key' => $clientKey,
            'reference_number' => $reference,
            'amount' => $invoice->balance,
            'status' => 'pending',
            'expires_at' => now()->addMinutes(30),
        ]);
        Log::info('PayMongo QR Ph Payment Intent created', ['invoice_id' => $invoice->id, 'payment_intent_id' => $intentId, 'reference_number' => $reference, 'amount' => $invoice->balance]);
        $checkout = $this->ensureQrPhImage($checkout, $public);
        return $this->qrPhResponse($checkout, $customer->full_name, $invoice->invoice_number, $public);
    }

    /** Create a Dynamic QR Ph payment for a separate other-services statement. */
    public function createOtherServiceQrPhPayment(OtherServiceInvoice $statement): array
    {
        $statement->loadMissing('customer');
        $secret = config('services.paymongo.secret_key');
        $public = config('services.paymongo.public_key');
        if (! $secret || ! $public) {
            throw new RuntimeException('QR Ph payments are not configured. Add PAYMONGO_SECRET_KEY and PAYMONGO_PUBLIC_KEY on the server.');
        }
        if ((float) $statement->balance <= 0) {
            throw new RuntimeException('This statement is already paid.');
        }
        if ((float) $statement->balance < 1) {
            throw new RuntimeException('QR Ph requires a minimum payment of PHP 1.00.');
        }
        if (! $statement->customer?->account_number) {
            throw new RuntimeException('This statement cannot be paid online because the customer account number is missing.');
        }

        $existing = PaymongoCheckout::query()
            ->where('other_service_invoice_id', $statement->id)
            ->where('checkout_type', 'other_service_qr_ph')
            ->whereIn('status', ['pending', 'processing'])
            ->where(function ($query): void {
                $query->whereNull('expires_at')->orWhere('expires_at', '>', now());
            })
            ->latest()
            ->first();
        if ($existing) {
            $existing = $this->ensureQrPhImage($existing, $public);

            return $this->qrPhResponse(
                $existing,
                $statement->customer->full_name,
                $statement->invoice_number,
                $public,
            );
        }

        $accountNumber = $statement->customer->account_number;
        $reference = 'OS-QR-' . $statement->invoice_number . '-' . Str::upper(Str::random(8));
        $response = Http::withBasicAuth($secret, '')
            ->acceptJson()
            ->timeout(20)
            ->post(rtrim(config('services.paymongo.base_url'), '/') . '/payment_intents', [
                'data' => ['attributes' => [
                    'amount' => (int) round((float) $statement->balance * 100),
                    'currency' => 'PHP',
                    'payment_method_allowed' => ['qrph'],
                    'description' => "SolarNet other service {$accountNumber} - {$statement->invoice_number}",
                ]],
            ]);
        if (! $response->successful()) {
            throw new RuntimeException('PayMongo could not create the QR Ph payment: ' . ($response->json('errors.0.detail') ?? $response->body()));
        }

        $data = $response->json('data', []);
        $intentId = $data['id'] ?? null;
        $clientKey = data_get($data, 'attributes.client_key');
        if (! $intentId || ! $clientKey) {
            throw new RuntimeException('PayMongo did not return a QR Ph Payment Intent client key.');
        }

        $checkout = PaymongoCheckout::create([
            'invoice_id' => null,
            'other_service_invoice_id' => $statement->id,
            'customer_id' => $statement->customer_id,
            'account_number' => $accountNumber,
            'checkout_session_id' => 'other-service-qrph-' . Str::lower(Str::random(32)),
            'checkout_type' => 'other_service_qr_ph',
            'payment_intent_id' => $intentId,
            'payment_intent_client_key' => $clientKey,
            'reference_number' => $reference,
            'amount' => $statement->balance,
            'status' => 'pending',
            'expires_at' => now()->addMinutes(30),
        ]);

        $checkout = $this->ensureQrPhImage($checkout, $public);

        return $this->qrPhResponse(
            $checkout,
            $statement->customer->full_name,
            $statement->invoice_number,
            $public,
        );
    }

    /** Create a direct-online-banking intent for one explicitly selected bank. */
    public function createDobPayment(Invoice $invoice, string $bankCode): array
    {
        $invoice->loadMissing('customer');
        $secret = config('services.paymongo.secret_key');
        $public = config('services.paymongo.public_key');
        if (! $secret || ! $public) throw new RuntimeException('Direct Online Banking is not configured.');
        if (! in_array($bankCode, ['bpi', 'ubp'], true)) throw new RuntimeException('Unsupported online bank.');
        if ($invoice->balance <= 0) throw new RuntimeException('This invoice is already paid.');
        if (! $invoice->customer?->account_number) throw new RuntimeException('The customer account number is missing.');

        $accountNumber = $invoice->customer->account_number;
        $reference = 'SLR-' . $accountNumber . '-' . $invoice->invoice_number . '-' . strtoupper($bankCode) . '-' . Str::upper(Str::random(6));
        $amount = (int) round((float) $invoice->balance * 100);
        $response = Http::withBasicAuth($secret, '')->acceptJson()->timeout(20)->post(
            rtrim(config('services.paymongo.base_url'), '/') . '/payment_intents',
            ['data' => ['attributes' => [
                'amount' => $amount,
                'currency' => 'PHP',
                'payment_method_allowed' => ['dob'],
                'description' => "SolarNet {$accountNumber} - {$invoice->invoice_number} - " . strtoupper($bankCode),
            ]]],
        );
        if (! $response->successful()) throw new RuntimeException('PayMongo could not start Direct Online Banking: ' . ($response->json('errors.0.detail') ?? $response->body()));
        $intentId = $response->json('data.id');
        $clientKey = $response->json('data.attributes.client_key');
        if (! $intentId || ! $clientKey) throw new RuntimeException('PayMongo did not return Direct Online Banking credentials.');

        $checkout = PaymongoCheckout::create([
            'invoice_id' => $invoice->id,
            'customer_id' => $invoice->customer_id,
            'account_number' => $accountNumber,
            'checkout_session_id' => 'dob-' . $bankCode . '-' . Str::lower(Str::random(28)),
            'checkout_type' => 'dob_' . $bankCode,
            'payment_intent_id' => $intentId,
            'payment_intent_client_key' => $clientKey,
            'reference_number' => $reference,
            'amount' => $invoice->balance,
            'status' => 'pending',
            'expires_at' => now()->addMinutes(30),
        ]);

        return [
            'checkout_id' => $checkout->id,
            'payment_intent_id' => $intentId,
            'client_key' => $clientKey,
            'public_key' => $public,
            'base_url' => rtrim((string) config('services.paymongo.base_url'), '/'),
            'bank_code' => $bankCode,
        ];
    }

    /** Create a QR Ph intent that becomes an advance payment only after provider confirmation. */
    public function createAdvanceQrPhPayment(
        Customer $customer,
        float $amount,
        string $paymentDate,
        string $coveredCycleDate,
        ?string $initiatedBy,
    ): array {
        $secret = config('services.paymongo.secret_key');
        $public = config('services.paymongo.public_key');
        if (! $secret || ! $public) {
            throw new RuntimeException('QR Ph payments are not configured. Add PAYMONGO_SECRET_KEY and PAYMONGO_PUBLIC_KEY on the server.');
        }
        if (! $customer->account_number) {
            throw new RuntimeException('This advance payment requires a customer account number.');
        }
        $amount = round($amount, 2);
        if ($amount < 1) throw new RuntimeException('QR Ph requires a minimum payment of PHP 1.00.');

        $existing = PaymongoCheckout::query()
            ->where('customer_id', $customer->id)
            ->where('checkout_type', 'advance_qr_ph')
            ->where('amount', $amount)
            ->whereDate('advance_payment_date', $paymentDate)
            ->whereDate('covered_cycle_date', $coveredCycleDate)
            ->whereIn('status', ['pending', 'processing'])
            ->where(function ($query) { $query->whereNull('expires_at')->orWhere('expires_at', '>', now()); })
            ->latest()
            ->first();
        if ($existing) {
            $existing = $this->ensureQrPhImage($existing, $public);
            return $this->qrPhResponse($existing, $customer->full_name, 'Advance payment', $public);
        }

        $reference = 'SLR-ADV-' . $customer->account_number . '-' . Str::upper(Str::random(8));
        $response = Http::withBasicAuth($secret, '')->acceptJson()->timeout(20)->post(
            rtrim(config('services.paymongo.base_url'), '/') . '/payment_intents',
            ['data' => ['attributes' => [
                'amount' => (int) round($amount * 100),
                'currency' => 'PHP',
                'payment_method_allowed' => ['qrph'],
                'description' => "SolarNet {$customer->account_number} - advance payment",
            ]]],
        );
        if (! $response->successful()) {
            throw new RuntimeException('PayMongo could not create the advance QR Ph payment: ' . ($response->json('errors.0.detail') ?? $response->body()));
        }
        $data = $response->json('data', []);
        $intentId = $data['id'] ?? null;
        $clientKey = data_get($data, 'attributes.client_key');
        if (! $intentId || ! $clientKey) throw new RuntimeException('PayMongo did not return a QR Ph Payment Intent client key.');

        $checkout = PaymongoCheckout::create([
            'invoice_id' => null,
            'customer_id' => $customer->id,
            'account_number' => $customer->account_number,
            'checkout_session_id' => 'advance-qrph-' . Str::lower(Str::random(32)),
            'checkout_type' => 'advance_qr_ph',
            'payment_intent_id' => $intentId,
            'payment_intent_client_key' => $clientKey,
            'reference_number' => $reference,
            'amount' => $amount,
            'advance_payment_date' => $paymentDate,
            'covered_cycle_date' => $coveredCycleDate,
            'initiated_by' => $initiatedBy,
            'status' => 'pending',
            'expires_at' => now()->addMinutes(30),
        ]);

        $checkout = $this->ensureQrPhImage($checkout, $public);
        return $this->qrPhResponse($checkout, $customer->full_name, 'Advance payment', $public);
    }

    /**
     * Complete QR attachment on the trusted backend. This avoids leaving QR
     * creation dependent on browser CORS, ad blockers, or captive networks.
     */
    private function ensureQrPhImage(PaymongoCheckout $checkout, string $publicKey): PaymongoCheckout
    {
        if (filled($checkout->qr_image_url)) {
            return $checkout;
        }

        $baseUrl = rtrim((string) config('services.paymongo.base_url'), '/');
        $secret = (string) config('services.paymongo.secret_key');

        // Recover an attachment that PayMongo accepted before SolarNet saved
        // the response (for example, when an earlier browser request stopped).
        $intent = Http::withBasicAuth($secret, '')->acceptJson()->timeout(20)
            ->get($baseUrl.'/payment_intents/'.$checkout->payment_intent_id);
        if (! $intent->successful()) {
            throw new RuntimeException('PayMongo could not read the QR Ph payment: '.($intent->json('errors.0.detail') ?? $intent->body()));
        }

        $image = data_get($intent->json(), 'data.attributes.next_action.code.image_url');
        if (is_string($image) && str_starts_with($image, 'data:image/')) {
            $checkout->update(['qr_image_url' => $image]);
            return $checkout->fresh();
        }

        $paymentMethod = Http::withBasicAuth($publicKey, '')->acceptJson()->timeout(20)
            ->post($baseUrl.'/payment_methods', [
                'data' => ['attributes' => ['type' => 'qrph']],
            ]);
        if (! $paymentMethod->successful() || blank($paymentMethod->json('data.id'))) {
            throw new RuntimeException('PayMongo could not create the QR Ph payment method: '.($paymentMethod->json('errors.0.detail') ?? $paymentMethod->body()));
        }

        $paymentMethodId = (string) $paymentMethod->json('data.id');
        $attachment = Http::withBasicAuth($publicKey, '')->acceptJson()->timeout(20)
            ->post($baseUrl.'/payment_intents/'.$checkout->payment_intent_id.'/attach', [
                'data' => ['attributes' => [
                    'payment_method' => $paymentMethodId,
                    'client_key' => $checkout->payment_intent_client_key,
                ]],
            ]);
        if (! $attachment->successful()) {
            throw new RuntimeException('PayMongo could not attach the QR Ph payment method: '.($attachment->json('errors.0.detail') ?? $attachment->body()));
        }

        $image = data_get($attachment->json(), 'data.attributes.next_action.code.image_url');
        if (! is_string($image) || ! str_starts_with($image, 'data:image/')) {
            throw new RuntimeException('PayMongo attached the payment method but did not return a QR Ph image.');
        }

        $checkout->update([
            'payment_method_id' => $paymentMethodId,
            'qr_image_url' => $image,
        ]);

        return $checkout->fresh();
    }

    /** Save the PayMongo-generated QR image after the public-key attach flow. */
    public function finalizeQrPhAttachment(PaymongoCheckout $checkout, string $paymentMethodId, ?string $imageUrl = null): array
    {
        if (! in_array($checkout->checkout_type, ['qr_ph', 'advance_qr_ph'], true) || !$checkout->payment_intent_id) throw new RuntimeException('This is not a QR Ph payment.');
        $checkout->loadMissing(['invoice.customer', 'customer']);
        $customerName = $checkout->invoice?->customer?->full_name ?? $checkout->customer?->full_name ?? '';
        $invoiceNumber = $checkout->invoice?->invoice_number ?? 'Advance payment';
        if ($checkout->status === 'paid') {
            if ($imageUrl && str_starts_with($imageUrl, 'data:image/')) {
                $checkout->update(['payment_method_id' => $paymentMethodId, 'qr_image_url' => $imageUrl]);
            }
            return $this->qrPhResponse($checkout->fresh(), $customerName, $invoiceNumber, config('services.paymongo.public_key'));
        }
        $secret = config('services.paymongo.secret_key');
        $response = Http::withBasicAuth($secret, '')->acceptJson()->timeout(20)->get(rtrim(config('services.paymongo.base_url'), '/') . '/payment_intents/' . $checkout->payment_intent_id);
        if (!$response->successful()) throw new RuntimeException('PayMongo could not verify the QR Ph attachment.');
        $attributes = $response->json('data.attributes', []);
        $status = strtolower((string) ($attributes['status'] ?? ''));
        $actualAmount = (int) ($attributes['amount'] ?? 0);
        if ($actualAmount !== (int) round($checkout->amount * 100) || strtoupper((string) ($attributes['currency'] ?? '')) !== 'PHP') {
            throw new RuntimeException('PayMongo QR Ph amount or currency did not match this invoice.');
        }
        $image = data_get($attributes, 'next_action.code.image_url') ?: $imageUrl;
        if (!$image || !str_starts_with($image, 'data:image/')) throw new RuntimeException('PayMongo did not return a QR Ph image.');
        $checkout->update(['payment_method_id' => $paymentMethodId, 'qr_image_url' => $image, 'status' => in_array($status, ['succeeded', 'paid'], true) ? 'processing' : 'pending']);
        return $this->qrPhResponse($checkout->fresh(), $customerName, $invoiceNumber, config('services.paymongo.public_key'));
    }

    private function qrPhResponse(PaymongoCheckout $checkout, string $customerName, string $invoiceNumber, ?string $publicKey): array
    {
        return [
            'checkout_id' => $checkout->id,
            'payment_intent_id' => $checkout->payment_intent_id,
            'client_key' => $checkout->payment_intent_client_key,
            'public_key' => $publicKey,
            'base_url' => rtrim((string) config('services.paymongo.base_url'), '/'),
            'payment_method_id' => $checkout->payment_method_id,
            'qr_image_url' => $checkout->qr_image_url,
            'reference_number' => $checkout->reference_number,
            'account_number' => $checkout->account_number,
            'customer_name' => $customerName,
            'invoice_number' => $invoiceNumber,
            'amount' => (float) $checkout->amount,
            'currency' => 'PHP',
            'status' => $checkout->status,
            'expires_at' => optional($checkout->expires_at)->toIso8601String(),
        ];
    }

    public function markPaidByCheckoutId(string $sessionId, ?string $providerPaymentId = null, ?array $settlement = null): void
    {
        $candidate = PaymongoCheckout::query()->where('checkout_session_id', $sessionId)->first();
        if (! $candidate) {
            return;
        }

        $this->withinCheckoutTenant($candidate, function () use ($sessionId, $providerPaymentId, $settlement): void {
            DB::transaction(function () use ($sessionId, $providerPaymentId, $settlement) {
                $checkout = PaymongoCheckout::with('invoice.customer')->where('checkout_session_id', $sessionId)->lockForUpdate()->first();
                if (! $checkout || $checkout->payment_id) {
                    return;
                }
                $invoice = $checkout->invoice->fresh();
                if (! $invoice || $invoice->customer_id !== $checkout->customer_id || ($checkout->account_number && $invoice->customer?->account_number !== $checkout->account_number)) {
                    throw new RuntimeException('PayMongo checkout account verification failed. No payment was recorded.');
                }
                $payment = $this->invoices->recordPayment($invoice, ['amount' => $checkout->amount, 'payment_method' => 'mobile_money', 'payment_date' => now(), 'transaction_id' => $sessionId, 'reference' => $checkout->reference_number, 'notes' => 'PayMongo hosted checkout (Card / GCash / Maya / DOB) | Account '.$checkout->account_number.' | '.$invoice->customer->full_name]);
                $checkout->update(array_merge(['status' => 'paid', 'paid_at' => now(), 'payment_id' => $payment->id, 'paymongo_payment_id' => $providerPaymentId], $this->settlementColumns($settlement)));
            });
        });
    }

    /** Re-read a QR Ph Payment Intent and record it exactly once. */
    public function reconcileQrPhPayment(string $paymentIntentId, ?string $eventId = null): bool
    {
        $secret = config('services.paymongo.secret_key');
        if (!$secret) return false;
        $checkout = PaymongoCheckout::where('payment_intent_id', $paymentIntentId)->first();
        if (!$checkout || ! in_array($checkout->checkout_type, ['qr_ph', 'advance_qr_ph', 'dob_bpi', 'dob_ubp'], true)) return false;
        $response = Http::withBasicAuth($secret, '')->acceptJson()->timeout(20)->get(rtrim(config('services.paymongo.base_url'), '/') . '/payment_intents/' . $paymentIntentId);
        if (!$response->successful()) return false;
        $attributes = $response->json('data.attributes', []);
        $status = strtolower((string) ($attributes['status'] ?? ''));
        if (in_array($status, ['expired', 'failed', 'canceled', 'cancelled'], true)) {
            $checkout->update(['status' => $status === 'canceled' || $status === 'cancelled' ? 'cancelled' : $status]);
            return false;
        }
        if (!in_array($status, ['succeeded', 'paid'], true)) return false;
        $actualAmount = (int) ($attributes['amount'] ?? 0);
        if ($actualAmount !== (int) round($checkout->amount * 100) || strtoupper((string) ($attributes['currency'] ?? '')) !== 'PHP') {
            $checkout->update(['status' => 'amount_mismatch']);
            Log::warning('PayMongo QR Ph amount mismatch', ['payment_intent_id' => $paymentIntentId, 'expected' => $checkout->amount, 'actual_centavos' => $actualAmount]);
            return false;
        }
        $paymongoPaymentId = data_get($attributes, 'payments.0.id') ?: data_get($attributes, 'latest_payment.id') ?: $paymentIntentId;
        return $this->markPaidByQrCheckout($checkout, $paymongoPaymentId, $eventId, $this->retrieveSettlement((string) $paymongoPaymentId, $checkout));
    }

    /** Resolve webhook payloads that identify the PayMongo payment resource. */
    public function reconcileQrPhPaymentResource(string $resourceId, ?string $eventId = null): bool
    {
        if (blank($resourceId)) return false;
        $checkout = PaymongoCheckout::where('paymongo_payment_id', $resourceId)->first();
        if ($checkout?->payment_intent_id) return $this->reconcileQrPhPayment($checkout->payment_intent_id, $eventId);
        $secret = config('services.paymongo.secret_key');
        if (!$secret) return false;
        $response = Http::withBasicAuth($secret, '')->acceptJson()->timeout(20)->get(rtrim(config('services.paymongo.base_url'), '/') . '/payments/' . $resourceId);
        if (!$response->successful()) return false;
        $intentId = data_get($response->json('data.attributes', []), 'payment_intent_id')
            ?? data_get($response->json('data.attributes', []), 'payment_intent.data.id')
            ?? data_get($response->json('data.attributes', []), 'payment_intent.id');
        return $intentId ? $this->reconcileQrPhPayment((string) $intentId, $eventId) : false;
    }

    private function markPaidByQrCheckout(PaymongoCheckout $checkout, string $paymongoPaymentId, ?string $eventId, ?array $settlement = null): bool
    {
        return $this->withinCheckoutTenant($checkout, fn (): bool => DB::transaction(function () use ($checkout, $paymongoPaymentId, $eventId, $settlement): bool {
            $locked = PaymongoCheckout::with(['invoice.customer', 'customer', 'otherServiceInvoice'])->whereKey($checkout->id)->lockForUpdate()->first();
            if (!$locked) return false;
            if ($locked->payment_id || in_array($locked->status, ['paid', 'cancelled', 'amount_mismatch'], true)) {
                return $locked->status === 'paid';
            }
            if ($locked->other_service_invoice_id) {
                $statement = $locked->otherServiceInvoice?->fresh(['customer']);
                if (! $statement
                    || $statement->customer_id !== $locked->customer_id
                    || ($locked->account_number && $statement->customer?->account_number !== $locked->account_number)) {
                    throw new RuntimeException('PayMongo other-services account verification failed. No payment was recorded.');
                }

                $paidAmount = round((float) $statement->paid_amount + (float) $locked->amount, 2);
                $balance = max(0, round((float) $statement->total - $paidAmount, 2));
                $statement->forceFill([
                    'paid_amount' => min((float) $statement->total, $paidAmount),
                    'balance' => $balance,
                    'payment_method' => 'paymongo_qrph',
                    'status' => $balance <= 0 ? 'paid' : 'partial',
                    'paid_at' => $balance <= 0 ? now() : $statement->paid_at,
                    'cash_liquidated' => false,
                ])->save();

                $locked->status = 'paid';
                $locked->paymongo_payment_id = $paymongoPaymentId;
                $locked->webhook_event_id = $eventId ?: $locked->webhook_event_id;
                $locked->paid_at = now();
                $locked->fill($this->settlementColumns($settlement));
                $locked->save();
                Log::info('PayMongo other-services QR Ph payment confirmed', [
                    'payment_intent_id' => $locked->payment_intent_id,
                    'other_service_invoice_id' => $statement->id,
                    'amount' => $locked->amount,
                    'webhook_event_id' => $eventId,
                ]);

                return true;
            }
            if ($locked->checkout_type === 'advance_qr_ph') {
                $customer = $locked->customer;
                if (! $customer || ($locked->account_number && $customer->account_number !== $locked->account_number)) {
                    throw new RuntimeException('PayMongo advance QR Ph account verification failed. No payment was recorded.');
                }
                $payment = $this->invoices->recordAdvancePayment($customer, [
                    'amount' => $locked->amount,
                    'payment_method' => 'mobile_money',
                    'payment_date' => $locked->advance_payment_date ?? now(),
                    'covered_cycle_date' => $locked->covered_cycle_date,
                    'transaction_id' => $paymongoPaymentId,
                    'reference' => $locked->reference_number,
                    'received_by' => $locked->initiated_by,
                    'notes' => 'PayMongo QR Ph advance payment | Payment Intent ' . $locked->payment_intent_id . ' | Account ' . $locked->account_number,
                ]);
                $locked->invoice_id = $payment->invoice_id;
                $locked->payment_id = $payment->id;
                $locked->status = 'paid';
                $locked->paymongo_payment_id = $paymongoPaymentId;
                $locked->webhook_event_id = $eventId ?: $locked->webhook_event_id;
                $locked->paid_at = now();
                $locked->fill($this->settlementColumns($settlement));
                $locked->save();
                Log::info('PayMongo QR Ph advance payment confirmed', ['payment_intent_id' => $locked->payment_intent_id, 'payment_id' => $payment->id, 'customer_id' => $customer->id, 'amount' => $locked->amount]);
                return true;
            }

            $invoice = $locked->invoice?->fresh();
            if (!$invoice || $invoice->customer_id !== $locked->customer_id || ($locked->account_number && $invoice->customer?->account_number !== $locked->account_number)) {
                throw new RuntimeException('PayMongo QR Ph account verification failed. No payment was recorded.');
            }
            $isDob = str_starts_with((string) $locked->checkout_type, 'dob_');
            $payment = $this->invoices->recordPayment($invoice, [
                    'amount' => $locked->amount,
                    'payment_method' => $isDob ? 'bank_transfer' : 'mobile_money',
                    'payment_date' => now(),
                    'transaction_id' => $paymongoPaymentId,
                    'reference' => $locked->reference_number,
                    'notes' => ($isDob ? 'PayMongo Direct Online Banking (' . strtoupper(substr((string) $locked->checkout_type, 4)) . ')' : 'PayMongo QR Ph') . ' | Payment Intent ' . $locked->payment_intent_id . ' | Account ' . $locked->account_number,
                ]);
            $locked->payment_id = $payment->id;
            $locked->status = 'paid';
            $locked->paymongo_payment_id = $paymongoPaymentId;
            $locked->webhook_event_id = $eventId ?: $locked->webhook_event_id;
            $locked->paid_at = now();
            $locked->fill($this->settlementColumns($settlement));
            $locked->save();
            Log::info('PayMongo QR Ph payment confirmed', ['payment_intent_id' => $locked->payment_intent_id, 'payment_id' => $paymongoPaymentId, 'invoice_id' => $invoice->id, 'amount' => $locked->amount, 'webhook_event_id' => $eventId]);
            return true;
        }));
    }

    /** Run provider confirmation inside the tenant that owns its invoice/customer. */
    private function withinCheckoutTenant(PaymongoCheckout $checkout, Closure $callback): mixed
    {
        $tenantIds = collect([
            $checkout->invoice_id
                ? DB::table('invoices')->where('id', $checkout->invoice_id)->value('tenant_id')
                : null,
            $checkout->customer_id
                ? DB::table('customers')->where('id', $checkout->customer_id)->value('tenant_id')
                : null,
        ])->filter()->unique()->values();

        if ($tenantIds->count() !== 1) {
            throw new RuntimeException('PayMongo checkout tenant ownership could not be verified. No payment was recorded.');
        }

        $tenant = Tenant::query()->whereKey($tenantIds->first())->where('status', 'active')->first();
        if (! $tenant) {
            throw new RuntimeException('PayMongo checkout tenant is unavailable. No payment was recorded.');
        }

        $context = app(CurrentTenant::class);
        $previous = $context->get();
        $context->set($tenant);

        try {
            return $callback();
        } finally {
            $previous ? $context->set($previous) : $context->clear();
        }
    }

    /** Ask PayMongo directly; no browser redirect or webhook body is trusted as proof of payment. */
    public function reconcileCheckout(string $sessionId): bool
    {
        $key = config('services.paymongo.secret_key');
        if (!$key) return false;
        $response = Http::withBasicAuth($key, '')->acceptJson()->get(rtrim(config('services.paymongo.base_url'), '/') . '/checkout_sessions/' . $sessionId);
        if (!$response->successful()) return false;
        $attributes = $response->json('data.attributes', []);
        $status = strtolower((string) ($attributes['payment_intent']['attributes']['status'] ?? $attributes['status'] ?? ''));
        if (!in_array($status, ['paid', 'succeeded'], true)) return false;
        $providerPaymentId = data_get($attributes, 'payment_intent.attributes.payments.0.id')
            ?: data_get($attributes, 'payment_intent.attributes.latest_payment.id')
            ?: data_get($attributes, 'payments.0.id');
        $checkout = PaymongoCheckout::where('checkout_session_id', $sessionId)->first();
        $settlement = $providerPaymentId && $checkout ? $this->retrieveSettlement((string) $providerPaymentId, $checkout) : null;
        $this->markPaidByCheckoutId($sessionId, $providerPaymentId ? (string) $providerPaymentId : null, $settlement);
        return true;
    }

    /**
     * Reconcile recent pending checkouts even when a customer closes PayMongo
     * before returning to SolarNet or a webhook is delayed.
     */
    public function reconcilePendingCheckouts(): array
    {
        $result = ['checked' => 0, 'paid' => 0, 'failed' => 0, 'settlements_captured' => 0];

        PaymongoCheckout::query()
            ->whereIn('status', ['pending', 'processing'])
            ->where('created_at', '>=', now()->subDays(2))
            ->orderBy('created_at')
            ->eachById(function (PaymongoCheckout $checkout) use (&$result): void {
                $result['checked']++;
                try {
                    $paid = in_array($checkout->checkout_type, ['qr_ph', 'advance_qr_ph', 'other_service_qr_ph'], true)
                        ? $this->reconcileQrPhPayment((string) $checkout->payment_intent_id)
                        : $this->reconcileCheckout($checkout->checkout_session_id);
                    if ($paid) {
                        $result['paid']++;
                    }
                } catch (\Throwable $e) {
                    $result['failed']++;
                    report($e);
                }
            });

        PaymongoCheckout::query()
            ->where('status', 'paid')
            ->whereNotNull('paymongo_payment_id')
            ->whereNull('settlement_captured_at')
            ->where('paid_at', '>=', now()->subDays(30))
            ->limit(100)
            ->get()
            ->each(function (PaymongoCheckout $checkout) use (&$result): void {
                try {
                    $settlement = $this->retrieveSettlement((string) $checkout->paymongo_payment_id, $checkout);
                    if ($settlement) {
                        $checkout->update($this->settlementColumns($settlement));
                        $result['settlements_captured']++;
                    }
                } catch (\Throwable $e) {
                    report($e);
                }
            });

        return $result;
    }

    /** Retrieve authoritative amounts from PayMongo; never infer fees from a public rate table. */
    private function retrieveSettlement(string $paymentId, PaymongoCheckout $checkout): ?array
    {
        if (!str_starts_with($paymentId, 'pay_')) return null;
        $response = Http::withBasicAuth((string) config('services.paymongo.secret_key'), '')->acceptJson()->timeout(20)
            ->get(rtrim(config('services.paymongo.base_url'), '/') . '/payments/' . $paymentId);
        if (!$response->successful()) return null;
        $attributes = $response->json('data.attributes', []);
        if (strtoupper((string) ($attributes['currency'] ?? '')) !== 'PHP') return null;
        $gross = $attributes['amount'] ?? null;
        $fee = $attributes['fee'] ?? null;
        $net = $attributes['net_amount'] ?? null;
        if (!is_numeric($gross) || !is_numeric($fee) || !is_numeric($net) || (int) $gross !== (int) round($checkout->amount * 100)) return null;
        return [
            'gross' => ((int) $gross) / 100,
            'fee' => ((int) $fee) / 100,
            'net' => ((int) $net) / 100,
            'method' => data_get($attributes, 'source.type') ?: data_get($attributes, 'payment_method.type') ?: $checkout->checkout_type,
            'balance_transaction_id' => $attributes['balance_transaction_id'] ?? null,
        ];
    }

    private function settlementColumns(?array $settlement): array
    {
        if (!$settlement) return ['settlement_status' => 'pending_provider'];
        return [
            'provider_gross_amount' => $settlement['gross'],
            'provider_fee' => $settlement['fee'],
            'provider_net_amount' => $settlement['net'],
            'provider_payment_method' => $settlement['method'],
            'provider_balance_transaction_id' => $settlement['balance_transaction_id'],
            'settlement_status' => 'provider_confirmed',
            'settlement_captured_at' => now(),
        ];
    }

    /** Verify the authenticated customer's latest checkout after returning from PayMongo. */
    public function reconcileLatestCustomerCheckout(string $customerId): array
    {
        $checkout = PaymongoCheckout::where('customer_id', $customerId)
            ->whereIn('status', ['pending', 'processing'])
            ->latest()
            ->first();
        if (!$checkout) return ['found' => false, 'paid' => false];

        $paid = in_array($checkout->checkout_type, ['qr_ph', 'advance_qr_ph'], true)
            ? $this->reconcileQrPhPayment((string) $checkout->payment_intent_id)
            : $this->reconcileCheckout($checkout->checkout_session_id);
        return ['found' => true, 'paid' => $paid, 'checkout' => $checkout->fresh()];
    }
}
