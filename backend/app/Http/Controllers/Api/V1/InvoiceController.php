<?php

namespace App\Http\Controllers\Api\V1;

use App\Http\Controllers\Controller;
use App\Models\Customer;
use App\Models\Invoice;
use App\Models\ActivityLog;
use App\Models\PaymentAllocation;
use App\Models\PaymongoCheckout;
use App\Models\Setting;
use App\Services\CashTenderCalculator;
use App\Services\InvoiceService;
use App\Services\InvoicePaymentLinkService;
use App\Services\OfficeCashLiquidationService;
use Carbon\Carbon;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Validator;
use Illuminate\Validation\Rule;

class InvoiceController extends Controller
{
    protected InvoiceService $invoiceService;
    protected CashTenderCalculator $cashTender;
    protected InvoicePaymentLinkService $paymentLinks;

    public function __construct(
        InvoiceService $invoiceService,
        CashTenderCalculator $cashTender,
        InvoicePaymentLinkService $paymentLinks,
    )
    {
        $this->invoiceService = $invoiceService;
        $this->cashTender = $cashTender;
        $this->paymentLinks = $paymentLinks;
    }

    /**
     * Get all invoices with filters
     */
    public function index(Request $request): JsonResponse
    {
        $validator = Validator::make($request->only('due_date'), [
            'due_date' => ['nullable', 'date_format:Y-m-d'],
        ]);
        if ($validator->fails()) {
            return response()->json([
                'message' => 'The selected invoice due date is invalid.',
                'errors' => $validator->errors(),
            ], 422);
        }

        $hasSearch = $request->filled('q');
        $searchOperator = DB::connection()->getDriverName() === 'pgsql' ? 'ilike' : 'like';
        $query = Invoice::with([
            'customer', 'items',
            'payments.paymongoCheckout', 'payments.allocations', 'payments.refunds', 'payments.receiver:id,name', 'payments.collector:id,name',
            'paymentAllocations.payment.paymongoCheckout', 'paymentAllocations.payment.refunds', 'paymentAllocations.payment.receiver:id,name', 'paymentAllocations.payment.collector:id,name',
        ]);

        if ($hasSearch) {
            $search = preg_replace('/\s+/', ' ', trim($request->string('q')->toString()));
            $nameTokens = preg_split('/[\s\/,\.\-]+/u', mb_strtolower($search), -1, PREG_SPLIT_NO_EMPTY) ?: [];
            $normalizedNameSql = DB::connection()->getDriverName() === 'pgsql'
                ? "LOWER(TRANSLATE(full_name, '/-,.', '    '))"
                : "LOWER(REPLACE(REPLACE(REPLACE(REPLACE(full_name, '/', ' '), '-', ' '), ',', ' '), '.', ' '))";

            $query->where(function ($builder) use ($search, $searchOperator, $nameTokens, $normalizedNameSql) {
                $builder->where('invoice_number', $searchOperator, '%' . $search . '%')
                    ->orWhereHas('customer', function ($customer) use ($search, $searchOperator) {
                        $customer->where('account_number', $searchOperator, '%' . $search . '%')
                            ->orWhereRaw('CAST(id AS TEXT) ' . $searchOperator . ' ?', ['%' . $search . '%']);
                    });

                if ($nameTokens !== []) {
                    $builder->orWhereHas('customer', function ($customer) use ($nameTokens, $normalizedNameSql) {
                        $customer->where(function ($nameQuery) use ($nameTokens, $normalizedNameSql) {
                            foreach ($nameTokens as $token) {
                                // Every entered name token is required. Separators in
                                // the stored customer name are treated as spaces.
                                $nameQuery->whereRaw($normalizedNameSql . ' LIKE ?', ['%' . $token . '%']);
                            }
                        });
                    });
                }
            });
        }

        // Filter by customer
        if ($request->has('customer_id')) {
            $query->where('customer_id', $request->customer_id);
        }

        // Preserve an unfiltered-by-status scope for the monitoring cards. A
        // search intentionally ignores the calendar so old billing records
        // remain discoverable from the same search box.
        $historyScope = clone $query;
        $selectedDueDate = null;
        if (!$hasSearch && $request->filled('due_date')) {
            $selectedDueDate = Carbon::parse($request->string('due_date')->toString(), 'Asia/Manila')->toDateString();
            $query->whereDate('due_date', $selectedDueDate);
        }
        // Status totals audit the complete permitted history (or the complete
        // search result). The calendar has its own selected-day count.
        $summaryScope = clone $historyScope;

        // Filter by status
        if ($request->filled('status')) {
            $status = $request->string('status')->toString();
            if ($status === 'discounted') {
                $query->where('discount', '>', 0)->where('status', '!=', 'cancelled');
            } elseif (in_array($status, ['draft', 'sent', 'partial', 'paid', 'cancelled'], true)) {
                $query->where('status', $status);
            }
        }

        // Filter by date range
        if ($request->has('from_date')) {
            $query->where('issue_date', '>=', $request->from_date);
        }
        if ($request->has('to_date')) {
            $query->where('issue_date', '<=', $request->to_date);
        }

        // Filter overdue
        if ($request->boolean('overdue')) {
            $query->overdue();
        }

        // Filter unpaid
        if ($request->boolean('unpaid')) {
            $query->unpaid();
        }

        $sort = $request->string('sort', 'newest')->toString();
        match ($sort) {
            'oldest' => $query->orderBy('issue_date')->orderBy('created_at')->orderBy('id'),
            'due_soon' => $query->orderBy('due_date')->orderBy('issue_date')->orderBy('id'),
            'due_latest' => $query->orderByDesc('due_date')->orderByDesc('issue_date')->orderByDesc('id'),
            'customer_az' => $query->orderBy(
                Customer::select('full_name')->whereColumn('customers.id', 'invoices.customer_id')->limit(1)
            )->orderBy('due_date')->orderBy('id'),
            'balance_high' => $query->orderByDesc('balance')->orderBy('due_date')->orderBy('id'),
            'balance_low' => $query->orderBy('balance')->orderBy('due_date')->orderBy('id'),
            default => $query->orderByDesc('issue_date')->orderByDesc('created_at')->orderByDesc('id'),
        };

        $perPage = min(max((int) $request->input('per_page', 25), 1), 100);
        $invoices = $query->paginate($perPage)->withQueryString();
        $invoices->getCollection()->each(function (Invoice $invoice): void {
            $this->appendPaymentHistory($invoice);
            $invoice->setAttribute('payment_url', (float) $invoice->balance > 0 && $invoice->status !== 'cancelled'
                ? $this->paymentLinks->url($invoice)
                : null);
        });
        $this->appendInvoiceActivity($invoices->getCollection());

        $today = Carbon::now('Asia/Manila')->toDateString();
        $payload = $invoices->toArray();
        $payload['summary'] = [
            'scope' => $hasSearch ? 'search' : ($selectedDueDate ? 'due_date' : 'all'),
            'selected_due_date' => $selectedDueDate,
            'due_today' => (clone $historyScope)->whereDate('due_date', $today)->unpaid()->count(),
            'selected_due' => $selectedDueDate
                ? (clone $historyScope)->whereDate('due_date', $selectedDueDate)->unpaid()->count()
                : null,
            'all' => (clone $summaryScope)->count(),
            'unpaid' => (clone $summaryScope)->unpaid()->count(),
            'paid' => (clone $summaryScope)->where('status', 'paid')->count(),
            'partial' => (clone $summaryScope)->where('status', 'partial')->count(),
            'cancelled' => (clone $summaryScope)->where('status', 'cancelled')->count(),
            'discounted' => (clone $summaryScope)
                ->where('discount', '>', 0)
                ->whereNotIn('status', Invoice::NON_FULFILLING_CYCLE_STATUSES)
                ->count(),
        ];
        $payload['payment_methods'] = collect($this->availableManualPaymentMethods())
            ->map(fn (string $label, string $value) => ['value' => $value, 'label' => $label])
            ->values()
            ->all();

        return response()->json($payload);
    }

    /** Return every currently open invoice for the printable receivables register. */
    public function openForPrint(): JsonResponse
    {
        $invoices = Invoice::query()
            ->with([
                'customer:id,full_name,account_number,address',
                'payments.allocations', 'payments.refunds', 'payments.paymongoCheckout', 'payments.receiver:id,name', 'payments.collector:id,name',
                'paymentAllocations.payment.refunds', 'paymentAllocations.payment.paymongoCheckout', 'paymentAllocations.payment.receiver:id,name', 'paymentAllocations.payment.collector:id,name',
            ])
            ->where('balance', '>', 0)
            ->whereIn('status', ['draft', 'sent', 'partial', 'overdue'])
            ->orderBy('due_date')
            ->orderBy('invoice_number')
            ->get([
                'id', 'invoice_number', 'customer_id', 'issue_date', 'due_date',
                'total', 'paid_amount', 'balance', 'status',
            ]);

        $invoices->each(fn (Invoice $invoice) => $this->appendPaymentHistory($invoice));
        $this->appendInvoiceActivity($invoices);

        return response()->json([
            'generated_at' => now('Asia/Manila')->toIso8601String(),
            'count' => $invoices->count(),
            'total_balance' => round((float) $invoices->sum('balance'), 2),
            'data' => $invoices,
        ]);
    }

    /**
     * Get a single invoice
     */
    public function show(string $id): JsonResponse
    {
        $invoice = Invoice::with([
            'customer', 'items',
            'payments.paymongoCheckout', 'payments.allocations', 'payments.refunds', 'payments.receiver:id,name', 'payments.collector:id,name',
            'paymentAllocations.payment.paymongoCheckout', 'paymentAllocations.payment.refunds', 'paymentAllocations.payment.receiver:id,name', 'paymentAllocations.payment.collector:id,name',
        ])
                         ->findOrFail($id);

        $this->appendPaymentHistory($invoice);
        $this->appendInvoiceActivity(collect([$invoice]));

        return response()->json($invoice);
    }

    /**
     * Add the authoritative payment timestamps for this invoice. Allocations
     * take precedence over the payment's original/direct invoice pointer.
     */
    private function appendPaymentHistory(Invoice $invoice): void
    {
        $allocatedPayments = $invoice->paymentAllocations
            ->pluck('payment')
            ->filter();
        $legacyDirectPayments = $invoice->payments
            ->filter(fn ($payment) => $payment->allocations->isEmpty());

        $history = $allocatedPayments
            ->concat($legacyDirectPayments)
            ->unique('id')
            ->sortBy('created_at')
            ->values()
            ->map(function ($payment) use ($invoice): array {
                $allocatedAmount = $invoice->paymentAllocations
                    ->where('payment_id', $payment->id)
                    ->sum('amount');

                return [
                    'id' => $payment->id,
                    'payment_number' => $payment->payment_number,
                    'payment_method' => $payment->payment_method,
                    'payment_date' => $payment->payment_date?->toDateString(),
                    'recorded_at' => $payment->created_at?->copy()->utc()->toIso8601String(),
                    'recorded_at_manila' => $payment->created_at?->copy()->timezone('Asia/Manila')->format('M j, Y h:i A'),
                    'amount' => (float) $payment->amount,
                    'allocated_amount' => round((float) $allocatedAmount, 2),
                    'refunded_amount' => round((float) $payment->refunds->sum('amount'), 2),
                    'transacted_by' => $payment->receiver?->name
                        ?? $payment->collector?->name
                        ?? ($payment->paymongoCheckout ? 'Customer via PayMongo' : 'Staff record unavailable'),
                    'transaction_source' => $payment->receiver
                        ? 'office'
                        : ($payment->collector ? 'collector' : ($payment->paymongoCheckout ? 'online' : 'unknown')),
                ];
            });

        $invoice->setAttribute('payment_history', $history->all());
    }

    /** Attach successful authenticated discount and cancellation audit events. */
    private function appendInvoiceActivity($invoices): void
    {
        if ($invoices->isEmpty() || ! Schema::hasTable('activity_logs')) {
            $invoices->each(fn (Invoice $invoice) => $invoice->setAttribute('invoice_activity', []));
            return;
        }

        $logs = ActivityLog::query()
            ->whereIn('subject_id', $invoices->pluck('id'))
            ->where('category', 'invoices')
            ->where('response_status', '<', 400)
            ->whereIn('method', ['POST', 'PUT', 'PATCH', 'DELETE'])
            ->oldest('created_at')
            ->get()
            ->groupBy('subject_id');

        $invoices->each(function (Invoice $invoice) use ($logs): void {
            $events = collect($logs->get($invoice->id, collect()))
                ->flatMap(function (ActivityLog $log): array {
                    $changes = is_array($log->changes) ? $log->changes : [];
                    $base = [
                        'actor_name' => $log->actor_name ?: 'Staff record unavailable',
                        'occurred_at' => $log->created_at?->copy()->utc()->toIso8601String(),
                        'occurred_at_manila' => $log->created_at?->copy()->timezone('Asia/Manila')->format('M j, Y h:i A'),
                    ];
                    $events = [];
                    if (array_key_exists('discount', $changes)) {
                        $events[] = [...$base, 'type' => 'discount', 'value' => (float) $changes['discount']];
                    }
                    if (($changes['status'] ?? null) === 'cancelled' || $log->method === 'DELETE') {
                        $events[] = [...$base, 'type' => 'cancellation', 'reason' => $changes['reason'] ?? $changes['correction_reason'] ?? null];
                    }
                    return $events;
                })
                ->values();

            $invoice->setAttribute('invoice_activity', $events->all());
        });
    }

    /**
     * Generate a new invoice for a customer
     */
    public function store(Request $request): JsonResponse
    {
        $validator = Validator::make($request->all(), [
            'customer_id' => 'required|uuid|exists:customers,id',
            'billing_period_start' => 'required|date',
            'billing_period_end' => 'required|date|after_or_equal:billing_period_start',
            'additional_items' => 'nullable|array',
            'additional_items.*.description' => 'required|string',
            'additional_items.*.quantity' => 'nullable|integer|min:1',
            'additional_items.*.unit_price' => 'required|numeric|min:0',
            'discount' => 'nullable|numeric|min:0',
            'notes' => 'nullable|string|max:1000',
        ]);

        if ($validator->fails()) {
            return response()->json([
                'message' => 'Validation failed',
                'errors' => $validator->errors(),
            ], 422);
        }

        $customer = Customer::with('servicePlan')->findOrFail($request->customer_id);
        if ($customer->hasCompanyOwnedPlan()) {
            return response()->json(['message' => 'Company Owned plans cannot receive invoices.'], 422);
        }

        $billingPeriodStart = Carbon::parse($request->billing_period_start);
        $billingPeriodEnd = Carbon::parse($request->billing_period_end);
        $additionalItems = $request->additional_items ?? [];

        // Generate invoice
        $invoice = $this->invoiceService->generateInvoice(
            $customer,
            $billingPeriodStart,
            $billingPeriodEnd,
            $additionalItems
        );

        // Apply discount if provided
        if ($request->has('discount')) {
            $invoice->discount = $request->discount;
            $invoice->save();
            $this->invoiceService->calculateInvoiceTotals($invoice);
        }

        // Add notes if provided
        if ($request->has('notes')) {
            $invoice->notes = $request->notes;
            $invoice->save();
        }

        // A newly created invoice becomes a sent invoice only after its final
        // due date, discount, and notes are stored. This sends the one-time
        // PDF email without risking an incomplete attachment.
        $this->invoiceService->markAsSent($invoice->fresh(['customer', 'items', 'payments']));

        // The create route has no invoice identifier in its URL, so attach a
        // creation-time discount directly to the new invoice for audit display.
        if ((float) $invoice->discount > 0 && Schema::hasTable('activity_logs')) {
            $actor = $request->user();
            ActivityLog::create([
                'actor_id' => $actor?->getKey(),
                'actor_name' => $actor?->name ?? $actor?->email ?? 'Authenticated user',
                'actor_type' => $actor ? class_basename($actor) : 'User',
                'category' => 'invoices',
                'action' => 'InvoiceController / storeDiscount',
                'method' => 'POST',
                'path' => '/api/v1/invoices',
                'subject_type' => 'Invoice',
                'subject_id' => (string) $invoice->id,
                'response_status' => 201,
                'changes' => [
                    'invoice_number' => $invoice->invoice_number,
                    'discount' => (float) $invoice->discount,
                ],
                'ip_address' => $request->ip(),
                'user_agent' => mb_substr((string) $request->userAgent(), 0, 500),
                'duration_ms' => 0,
            ]);
        }

        return response()->json([
            'message' => 'Invoice generated successfully',
            'invoice' => $invoice->fresh(['customer', 'items', 'payments']),
        ], 201);
    }

    /**
     * Update invoice details (status, notes, etc.)
     */
    public function update(Request $request, string $id): JsonResponse
    {
        $invoice = Invoice::findOrFail($id);

        if ($invoice->status === 'cancelled') {
            return response()->json([
                'message' => 'Cancelled invoices are immutable. Create or use the correct invoice instead.',
            ], 422);
        }

        $validator = Validator::make($request->all(), [
            'status' => 'nullable|in:draft,sent,partial,paid,overdue,cancelled',
            'due_date' => 'nullable|date',
            'discount' => 'nullable|numeric|min:0',
            'notes' => 'nullable|string|max:1000',
            'correction_reason' => 'nullable|string|min:10|max:500',
        ]);

        if ($validator->fails()) {
            return response()->json([
                'message' => 'Validation failed',
                'errors' => $validator->errors(),
            ], 422);
        }

        if ($request->input('status') === 'cancelled') {
            return response()->json([
                'message' => 'Use the protected Cancel invoice action so the cancellation is authorized and audited.',
            ], 422);
        }

        $invoice->fill($request->only(['status', 'due_date', 'discount', 'notes']));
        if ($request->filled('correction_reason')) {
            abort_unless($request->user()?->hasRole('super_admin'), 403, 'Only the Super Administrator can record an invoice correction.');
            $invoice->notes = trim(($invoice->notes ? $invoice->notes."\n" : '').sprintf(
                '[Correction %s by %s] %s',
                now()->toDateTimeString(),
                $request->user()->name,
                trim($request->string('correction_reason')->toString())
            ));
        }

        if ($request->has('discount')) {
            $invoice->save();
            $this->invoiceService->calculateInvoiceTotals($invoice);
        } else {
            $invoice->save();
        }

        return response()->json([
            'message' => 'Invoice updated successfully',
            'invoice' => $invoice->fresh(['customer', 'items', 'payments']),
        ]);
    }

    /**
     * Delete/Cancel an invoice
     */
    public function destroy(Request $request, string $id): JsonResponse
    {
        $actor = $request->user();
        $authorizedEmail = mb_strtolower(trim((string) config('billing.invoice_cancellation_authorized_email')));
        abort_unless(
            $actor?->hasRole('super_admin')
                && $authorizedEmail !== ''
                && mb_strtolower(trim((string) $actor->email)) === $authorizedEmail,
            403,
            'Only the authorized Super Administrator, Luke Lombendencio, can cancel an invoice.'
        );

        $validated = $request->validate([
            'invoice_number' => ['required', 'string', 'max:50'],
            'reason' => ['required', 'string', 'min:10', 'max:500'],
        ]);

        $invoice = DB::transaction(function () use ($id, $validated, $actor): Invoice {
            // Both immutable identifiers must resolve to the same single row.
            // This prevents a customer-wide or multi-invoice cancellation.
            $invoice = Invoice::query()
                ->whereKey($id)
                ->where('invoice_number', trim($validated['invoice_number']))
                ->lockForUpdate()
                ->first();

            abort_unless($invoice, 422, 'Invoice number confirmation does not match the selected invoice.');

            if ($invoice->status === 'cancelled') {
                return $invoice;
            }

            $hasPaymentActivity = (float) $invoice->paid_amount > 0
                || $invoice->payments()->exists()
                || PaymentAllocation::query()->where('invoice_id', $invoice->id)->exists()
                || PaymongoCheckout::query()->where('invoice_id', $invoice->id)
                    ->whereNotIn('status', ['expired', 'failed', 'cancelled', 'canceled'])
                    ->exists();

            abort_if($hasPaymentActivity, 422, 'This invoice has payment activity or an active checkout and cannot be cancelled. Correct the payment first.');

            $invoice->forceFill([
                'status' => 'cancelled',
                'notes' => trim(($invoice->notes ? $invoice->notes."\n" : '').sprintf(
                    '[Cancellation %s by %s] %s',
                    now()->toDateTimeString(),
                    $actor->name,
                    trim($validated['reason'])
                )),
            ])->save();

            return $invoice;
        });

        return response()->json([
            'message' => $invoice->wasChanged('status') ? 'Invoice cancelled successfully' : 'Invoice was already cancelled',
            'invoice' => $invoice->fresh(['customer', 'items', 'payments']),
        ]);
    }

    /**
     * Mark invoice as sent
     */
    public function markAsSent(string $id): JsonResponse
    {
        $invoice = Invoice::findOrFail($id);
        $this->invoiceService->markAsSent($invoice);

        return response()->json([
            'message' => 'Invoice marked as sent',
            'invoice' => $invoice->fresh(['customer', 'items', 'payments']),
        ]);
    }

    /**
     * Record a payment for an invoice
     */
    public function recordPayment(Request $request, string $id): JsonResponse
    {
        $invoice = Invoice::findOrFail($id);

        $availablePaymentMethods = $this->availableManualPaymentMethods();
        $validator = Validator::make($request->all(), [
            'amount' => 'required|numeric|min:0.01',
            'payment_method' => ['required', Rule::in(array_keys($availablePaymentMethods))],
            'payment_date' => 'nullable|date',
            'transaction_id' => 'nullable|string|max:255',
            'reference' => 'nullable|string|max:255',
            'notes' => 'nullable|string|max:1000',
            'cash_breakdown' => 'required_if:payment_method,cash|array',
            'cash_breakdown.*.denomination' => 'required_with:cash_breakdown|integer|in:1000,500,200,100,50,20,10,5,1',
            'cash_breakdown.*.count' => 'required_with:cash_breakdown|integer|min:0|max:100000',
            'cash_change_breakdown' => 'nullable|array',
            'cash_change_breakdown.*.denomination' => 'required_with:cash_change_breakdown|integer|in:1000,500,200,100,50,20,10,5,1',
            'cash_change_breakdown.*.count' => 'required_with:cash_change_breakdown|integer|min:0|max:100000',
            'cash_change_to_advance' => 'nullable|boolean',
        ]);

        if ($validator->fails()) {
            return response()->json([
                'message' => 'Validation failed',
                'errors' => $validator->errors(),
            ], 422);
        }

        $paymentData = $request->all();
        if ($request->input('payment_method') === 'cash') {
            $paymentData['cash_breakdown'] = $this->normalizedCashBreakdown($request->input('cash_breakdown', []));
            $paymentData['cash_counted_amount'] = $this->cashTender->tenderedAmount($paymentData['cash_breakdown']);
            if (!$this->cashTender->covers((float) $paymentData['cash_counted_amount'], (float) $request->amount)) {
                return response()->json(['message' => 'Cash received must cover the payment amount before it can be recorded.'], 422);
            }
            $cashChange = $this->cashTender->change((float) $paymentData['cash_counted_amount'], (float) $request->amount);
            // Exactly PHP 1 is retained automatically. Any larger change is
            // returned by default and can be retained only with an explicit
            // cashier selection. Retained money settles open invoices first;
            // only the true remainder becomes advance credit.
            $retainExcess = $cashChange === 1.00 || ($cashChange > 1.00 && $request->boolean('cash_change_to_advance'));
            if ($retainExcess) {
                $paymentData['amount'] = $paymentData['cash_counted_amount'];
                $paymentData['cash_change_amount'] = 0;
                $paymentData['cash_change_advance_amount'] = 0;
                $paymentData['cash_change_breakdown'] = null;
                $paymentData['notes'] = trim(($paymentData['notes'] ?? '').($cashChange === 1.00
                    ? "\nPHP 1 cash excess was retained automatically and allocated oldest-first."
                    : "\nCash excess was retained with cashier approval, allocated to other open invoices oldest-first, and any remainder became customer advance credit."));
            } else {
                $paymentData['cash_change_amount'] = $cashChange;
                $paymentData['cash_change_advance_amount'] = 0;
                $paymentData['cash_change_breakdown'] = $cashChange > 0
                    ? $this->normalizedCashBreakdown($request->input('cash_change_breakdown', []))
                    : null;
                if ($cashChange > 0 && abs($this->cashTender->tenderedAmount($paymentData['cash_change_breakdown']) - $cashChange) > 0.001) {
                    return response()->json(['message' => 'Returned-change denominations must equal the cash change due.'], 422);
                }
            }
        }
        $paymentData['received_by'] = $request->user()->id;
        [$payment, $remittance] = DB::transaction(function () use ($invoice, $paymentData, $request) {
            $payment = $this->invoiceService->recordPayment($invoice, $paymentData);
            $remittance = $payment->payment_method === 'cash'
                ? app(OfficeCashLiquidationService::class)->submit($payment, $request->user())
                : null;

            return [$payment, $remittance];
        });

        return response()->json([
            'message' => $remittance
                ? 'Cash payment recorded and added to pending office liquidation.'
                : 'Payment recorded successfully',
            'payment' => $payment,
            'remittance' => $remittance,
            'invoice' => $invoice->fresh(['customer', 'items', 'payments']),
        ], 201);
    }

    /** Normalize all denominations so every cash payment has an auditable count. */
    private function normalizedCashBreakdown(array $rows): array
    {
        $counts = collect($rows)->mapWithKeys(fn (array $row) => [(int) $row['denomination'] => (int) $row['count']]);
        return collect([1000, 500, 200, 100, 50, 20, 10, 5, 1])->map(fn (int $denomination) => [
            'denomination' => $denomination,
            'count' => (int) ($counts[$denomination] ?? 0),
            'amount' => $denomination * (int) ($counts[$denomination] ?? 0),
        ])->all();
    }

    /**
     * Payment methods available to office staff when recording an invoice
     * payment. Cash and PayMongo are application channels; bank wallets are
     * included only when enabled in the tenant's payment settings.
     *
     * @return array<string, string>
     */
    private function availableManualPaymentMethods(): array
    {
        $methods = [
            'cash' => 'Cash',
            'paymongo' => 'PayMongo',
        ];

        if ((bool) Setting::get('payments.bpi_enabled', true)) {
            $methods['bank_bpi'] = 'BPI';
        }

        if ((bool) Setting::get('payments.landbank_enabled', true)) {
            $methods['bank_landbank'] = 'LandBank';
        }

        return $methods;
    }

    /**
     * Generate and download PDF
     */
    public function downloadPdf(string $id)
    {
        $invoice = Invoice::with(['customer', 'items', 'payments'])
                         ->findOrFail($id);

        $pdf = $this->invoiceService->generatePdf($invoice);

        return $pdf->download("billing-statement-{$invoice->invoice_number}.pdf");
    }

    /**
     * Generate recurring invoices for all active customers
     */
    public function generateRecurring(Request $request): JsonResponse
    {
        $billingDate = $request->has('billing_date')
            ? Carbon::parse($request->billing_date)
            : now();

        $results = $this->invoiceService->generateRecurringInvoices($billingDate);

        return response()->json([
            'message' => 'Recurring invoices generation completed',
            'results' => $results,
        ]);
    }

    /**
     * Get invoice statistics
     */
    public function statistics(Request $request): JsonResponse
    {
        $query = Invoice::query();

        // Filter by date range if provided
        if ($request->has('from_date')) {
            $query->where('issue_date', '>=', $request->from_date);
        }
        if ($request->has('to_date')) {
            $query->where('issue_date', '<=', $request->to_date);
        }

        $totalInvoices = (clone $query)->count();
        $totalAmount = (clone $query)->sum('total');
        $paidAmount = (clone $query)->where('status', 'paid')->sum('total');
        $unpaidAmount = (clone $query)->whereIn('status', ['sent', 'partial', 'overdue'])->sum('balance');
        $overdueCount = (clone $query)->where('status', 'overdue')->count();
        $overdueAmount = (clone $query)->where('status', 'overdue')->sum('balance');

        $statusBreakdown = Invoice::selectRaw('status, count(*) as count, sum(total) as total')
            ->groupBy('status')
            ->get();

        return response()->json([
            'total_invoices' => $totalInvoices,
            'total_amount' => $totalAmount,
            'paid_amount' => $paidAmount,
            'unpaid_amount' => $unpaidAmount,
            'overdue_count' => $overdueCount,
            'overdue_amount' => $overdueAmount,
            'status_breakdown' => $statusBreakdown,
        ]);
    }
}
