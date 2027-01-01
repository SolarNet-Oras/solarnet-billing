<?php

namespace App\Services;

use App\Models\CustomerCredit;
use App\Models\FinancialEntry;
use App\Models\Invoice;
use App\Models\Payment;
use App\Models\PaymentRefund;
use App\Models\PaymongoCheckout;
use App\Models\Remittance;
use App\Models\Setting;
use App\Models\StaffCashAdvance;
use App\Models\StaffPayrollDisbursement;
use App\Models\User;
use App\Support\CurrentTenant;
use Carbon\Carbon;

/**
 * Read-only operational finance summary.
 *
 * This service deliberately does not create a second accounting ledger. It
 * derives a concise, period-based view from the same payment, remittance,
 * invoice, credit, and daily-operation records used by the existing system.
 */
class FinancialMonitoringService
{
    private const WALLETS = ['cash', 'gcash', 'paymongo', 'bpi', 'landbank', 'check', 'online'];

    /**
     * PayMongo Send Funds can be reclassified only when the provider says the
     * recipient institution is one of SolarNet's configured internal bank
     * wallets. Other institutions are external expenses and must never expose
     * the internal-transfer action.
     */
    public static function isSolarNetInternalBankInstitution(?string $institution): bool
    {
        $normalized = strtolower((string) $institution);
        $normalized = preg_replace('/[^a-z0-9]+/', ' ', $normalized) ?: '';

        return str_contains($normalized, 'bpi')
            || str_contains($normalized, 'bank of the philippine islands')
            || str_contains($normalized, 'landbank')
            || str_contains($normalized, 'land bank');
    }

    /** PayMongo purpose values that mean the destination is SolarNet-owned. */
    public static function isSolarNetInternalTransferPurpose(?string $purpose): bool
    {
        $normalized = strtolower((string) $purpose);
        $normalized = preg_replace('/[^a-z0-9]+/', ' ', $normalized) ?: '';

        return str_contains($normalized, 'own account')
            || str_contains($normalized, 'own bank account')
            || str_contains($normalized, 'internal transfer')
            || str_contains($normalized, 'transfer to self');
    }

    /**
     * @return array<string, mixed>
     */
    public function summary(?string $month = null, string $periodType = 'month'): array
    {
        $currentTenant = app(CurrentTenant::class)->get();
        $tenantId = $currentTenant && ! $currentTenant->is_primary ? $currentTenant->id : null;
        $period = $this->resolvePeriod($month, $periodType);
        $start = $period['start'];
        $end = $period['end'];

        $entries = FinancialEntry::query()
            ->whereBetween('entry_date', [$start->toDateString(), $end->toDateString()])
            ->get(['id', 'type', 'amount', 'entry_date', 'payment_method', 'effect_type', 'source_wallet', 'destination_wallet']);

        // Collector cash becomes company cash only after cashier liquidation.
        // This is the same control used by Daily Operations and prevents the
        // monitor from overstating Cash before a collector turns it over.
        $regularCollections = Payment::query()
            ->with('paymongoCheckout:id,payment_id,provider_fee,provider_net_amount,settlement_status')
            ->whereBetween('payment_date', [$start->toDateString(), $end->toDateString()])
            ->where(fn ($query) => $query->where('payment_method', '!=', 'cash')->orWhereNull('collector_id'))
            ->get(['id', 'amount', 'payment_date', 'payment_method']);

        $liquidatedCollectorCash = Payment::query()
            ->with('remittance:id,liquidated_at')
            ->where('payment_method', 'cash')
            ->whereNotNull('collector_id')
            ->whereHas('remittance', fn ($query) => $query
                ->whereNotNull('liquidated_at')
                ->whereBetween('liquidated_at', [$start->copy()->startOfDay(), $end->copy()->endOfDay()]))
            ->get(['id', 'remittance_id', 'amount', 'payment_date', 'payment_method']);

        $collections = $regularCollections
            ->map(fn (Payment $payment) => [
                'id' => $payment->id,
                'amount' => (float) $payment->amount,
                'payment_method' => $payment->payment_method,
                'wallet' => $payment->paymongoCheckout ? 'paymongo' : null,
                'processing_fee' => (float) ($payment->paymongoCheckout?->provider_fee ?? 0),
                'recognized_date' => $payment->payment_date?->toDateString(),
            ])
            ->concat($liquidatedCollectorCash->map(fn (Payment $payment) => [
                'id' => $payment->id,
                'amount' => (float) $payment->amount,
                'payment_method' => $payment->payment_method,
                'recognized_date' => $payment->remittance?->liquidated_at?->toDateString(),
            ]))
            ->filter(fn (array $payment) => !empty($payment['recognized_date']))
            ->values();
        $periodWallets = self::calculateWallets($collections, $entries);

        // Channel Position is a running operational balance through today,
        // independent of the selected reporting month. Monthly flow, graph,
        // ratios, and planning below continue to use only the selected period.
        $balanceDate = now(config('app.timezone', 'Asia/Manila'))->toDateString();
        $balanceCutoff = now(config('app.timezone', 'Asia/Manila'))->endOfDay();
        $allRegularCollections = Payment::query()
            ->with('paymongoCheckout:id,payment_id,provider_fee,settlement_status')
            ->whereDate('payment_date', '<=', $balanceDate)
            ->where(fn ($query) => $query->where('payment_method', '!=', 'cash')->orWhereNull('collector_id'))
            ->get(['id', 'amount', 'payment_date', 'payment_method']);
        $allLiquidatedCollectorCash = Payment::query()
            ->with(['remittance:id,liquidated_at', 'paymongoCheckout:id,payment_id,provider_fee,settlement_status'])
            ->where('payment_method', 'cash')
            ->whereNotNull('collector_id')
            ->whereHas('remittance', fn ($query) => $query->whereNotNull('liquidated_at')->where('liquidated_at', '<=', $balanceCutoff))
            ->get(['id', 'remittance_id', 'amount', 'payment_date', 'payment_method']);
        $allCollections = $allRegularCollections->concat($allLiquidatedCollectorCash)->map(fn (Payment $payment) => [
            'amount' => (float) $payment->amount,
            'payment_method' => $payment->payment_method,
            'wallet' => $payment->paymongoCheckout ? 'paymongo' : null,
            'processing_fee' => $payment->paymongoCheckout?->settlement_status === 'provider_confirmed'
                ? (float) $payment->paymongoCheckout->provider_fee
                : 0.0,
        ]);
        $allEntries = FinancialEntry::query()
            ->whereDate('entry_date', '<=', $balanceDate)
            ->get(['type', 'amount', 'payment_method', 'effect_type', 'source_wallet', 'destination_wallet']);
        $wallets = self::calculateWallets($allCollections, $allEntries);

        $settlements = PaymongoCheckout::query()
            ->when($tenantId, fn ($query) => $query->where(function ($query) use ($tenantId) {
                $query->whereHas('invoice', fn ($invoice) => $invoice->where('tenant_id', $tenantId))
                    ->orWhereHas('customer', fn ($customer) => $customer->where('tenant_id', $tenantId));
            }))
            ->with(['payment:id,payment_number', 'customer:id,full_name,account_number', 'invoice:id,invoice_number'])
            ->where('status', 'paid')
            ->whereBetween('paid_at', [$start->copy()->startOfDay(), $end->copy()->endOfDay()])
            ->orderByDesc('paid_at')
            ->get();
        $confirmedSettlements = $settlements->where('settlement_status', 'provider_confirmed');
        $processingFees = self::rounded((float) $confirmedSettlements->sum('provider_fee'));
        $overallSettlement = PaymongoCheckout::query()
            ->when($tenantId, fn ($query) => $query->where(function ($query) use ($tenantId) {
                $query->whereHas('invoice', fn ($invoice) => $invoice->where('tenant_id', $tenantId))
                    ->orWhereHas('customer', fn ($customer) => $customer->where('tenant_id', $tenantId));
            }))
            ->where('settlement_status', 'provider_confirmed')
            ->selectRaw('COUNT(*) as count, COALESCE(SUM(provider_gross_amount), 0) as gross, COALESCE(SUM(provider_fee), 0) as fees, COALESCE(SUM(provider_net_amount), 0) as net, MIN(settlement_captured_at) as tracking_started_at')
            ->first();
        $paymongo = [
            'gross_amount' => self::rounded((float) $confirmedSettlements->sum('provider_gross_amount')),
            'fee_amount' => $processingFees,
            'net_amount' => self::rounded((float) $confirmedSettlements->sum('provider_net_amount')),
            'confirmed_count' => $confirmedSettlements->count(),
            'pending_count' => $settlements->where('settlement_status', '!=', 'provider_confirmed')->count(),
            'overall' => [
                'gross_amount' => self::rounded((float) ($overallSettlement?->gross ?? 0)),
                'fee_amount' => self::rounded((float) ($overallSettlement?->fees ?? 0)),
                'net_amount' => self::rounded((float) ($overallSettlement?->net ?? 0)),
                'confirmed_count' => (int) ($overallSettlement?->count ?? 0),
                'tracking_started_at' => $overallSettlement?->tracking_started_at,
            ],
            'transactions' => $confirmedSettlements->take(100)->map(fn (PaymongoCheckout $checkout) => [
                'payment_number' => $checkout->payment?->payment_number,
                'invoice_number' => $checkout->invoice?->invoice_number,
                'customer_name' => $checkout->customer?->full_name,
                'account_number' => $checkout->customer?->account_number,
                'payment_method' => $checkout->provider_payment_method,
                'gross_amount' => (float) $checkout->provider_gross_amount,
                'fee_amount' => (float) $checkout->provider_fee,
                'net_amount' => (float) $checkout->provider_net_amount,
                'paid_at' => $checkout->paid_at?->toIso8601String(),
            ])->values()->all(),
        ];

        $periodInvoices = Invoice::query()
            ->with('customer:id,full_name,account_number')
            ->whereBetween('issue_date', [$start->toDateString(), $end->toDateString()])
            ->whereNotIn('status', ['draft', 'cancelled'])
            ->get(['id', 'customer_id', 'invoice_number', 'issue_date', 'due_date', 'billing_period_start', 'billing_period_end', 'total', 'balance', 'status']);
        $billed = (float) $periodInvoices->sum('total');

        $liveReceivables = Invoice::query()
            ->whereNotIn('status', ['draft', 'cancelled'])
            ->where('balance', '>', 0);

        $outstanding = (float) (clone $liveReceivables)->sum('balance');
        $overdue = (float) (clone $liveReceivables)
            ->whereDate('due_date', '<=', now(config('app.timezone', 'Asia/Manila'))->startOfDay())
            ->sum('balance');
        $openInvoices = (int) (clone $liveReceivables)->count();
        $archivedCustomerReceivables = Invoice::query()
            ->whereNotIn('status', ['draft', 'cancelled'])
            ->where('balance', '>', 0)
            ->whereHas('customerIncludingArchived', fn ($customer) => $customer->whereNotNull('deleted_at'))
            ->selectRaw('COUNT(*) as count, COALESCE(SUM(balance), 0) as amount')
            ->first();

        $pendingRemittances = Remittance::query()
            ->whereNull('cancelled_at')
            ->whereIn('status', ['submitted', 'discrepancy'])
            ->selectRaw(implode(', ', [
                'COUNT(*) as count',
                'COALESCE(SUM(declared_amount), 0) as amount',
                "COALESCE(SUM(CASE WHEN status = 'submitted' THEN 1 ELSE 0 END), 0) as submitted_count",
                "COALESCE(SUM(CASE WHEN status = 'submitted' THEN declared_amount ELSE 0 END), 0) as submitted_amount",
                "COALESCE(SUM(CASE WHEN status = 'discrepancy' THEN 1 ELSE 0 END), 0) as discrepancy_count",
                "COALESCE(SUM(CASE WHEN status = 'discrepancy' THEN declared_amount ELSE 0 END), 0) as discrepancy_amount",
                "COALESCE(SUM(CASE WHEN status = 'discrepancy' THEN ABS(declared_amount - COALESCE(received_amount, 0)) ELSE 0 END), 0) as discrepancy_variance",
            ]))
            ->first();

        $availableAdvanceCredit = (float) CustomerCredit::query()
            ->where('remaining_amount', '>', 0)
            ->sum('remaining_amount');

        $totalCollections = self::rounded(array_sum(array_column($periodWallets, 'collections')));
        $cashIn = self::rounded(array_sum(array_column($periodWallets, 'cash_in')));
        $expenses = self::rounded(array_sum(array_column($periodWallets, 'expenses')));
        $netMovement = self::rounded($totalCollections + $cashIn - $expenses - $processingFees);
        $dailyMetrics = $this->dailyMetrics($period, $periodInvoices, $collections, $entries);
        $periodPayments = Payment::query()
            ->with(['customer:id,full_name,account_number', 'invoice:id,invoice_number'])
            ->whereBetween('payment_date', [$start->toDateString(), $end->toDateString()])
            ->get(['id', 'invoice_id', 'customer_id', 'payment_number', 'amount', 'payment_method', 'payment_date', 'transaction_id', 'reference']);
        $anomalies = $this->anomalySummary($periodInvoices, $periodPayments, $outstanding, $overdue, $pendingRemittances, $archivedCustomerReceivables);
        $collectionRate = $billed > 0 ? self::rounded(($totalCollections / $billed) * 100) : null;
        $expenseRatio = $totalCollections > 0 ? self::rounded(($expenses / $totalCollections) * 100) : null;
        $study = $this->study($billed, $totalCollections, $expenses, $netMovement, $outstanding, $overdue, $pendingRemittances, $collectionRate);
        $collectorCash = $this->collectorCashAccountability($start, $end, $tenantId);

        return [
            'period' => [
                'month' => $period['month'],
                'type' => $period['type'],
                'label' => $period['label'],
                'start' => $start->toDateString(),
                'end' => $end->toDateString(),
                'timezone' => config('app.timezone', 'Asia/Manila'),
            ],
            'flow' => [
                'billed' => self::rounded($billed),
                'collections' => $totalCollections,
                'cash_in' => $cashIn,
                'expenses' => $expenses,
                'payment_processing_fees' => $processingFees,
                'net_collections_after_fees' => self::rounded($totalCollections - $processingFees),
                'net_operating_movement' => $netMovement,
                'collection_rate_percent' => $collectionRate,
                'expense_ratio_percent' => $expenseRatio,
            ],
            'wallets' => $wallets,
            'wallet_balance_as_of' => $balanceDate,
            'paymongo_settlements' => $paymongo,
            'paymongo_account_position' => $tenantId ? null : app(PaymongoAccountPositionService::class)->snapshot(),
            'daily_metrics' => $dailyMetrics,
            'allocation_plan' => self::allocationPlan(self::rounded($totalCollections - $processingFees)),
            'accounts_receivable' => [
                'open_invoice_count' => $openInvoices,
                'outstanding_balance' => self::rounded($outstanding),
                'overdue_balance' => self::rounded($overdue),
                'available_advance_credit' => self::rounded($availableAdvanceCredit),
            ],
            'remittances' => [
                'pending_count' => (int) ($pendingRemittances?->count ?? 0),
                'pending_declared_amount' => self::rounded((float) ($pendingRemittances?->amount ?? 0)),
                'submitted_count' => (int) ($pendingRemittances?->submitted_count ?? 0),
                'submitted_declared_amount' => self::rounded((float) ($pendingRemittances?->submitted_amount ?? 0)),
                'discrepancy_count' => (int) ($pendingRemittances?->discrepancy_count ?? 0),
                'discrepancy_declared_amount' => self::rounded((float) ($pendingRemittances?->discrepancy_amount ?? 0)),
                'discrepancy_variance_amount' => self::rounded((float) ($pendingRemittances?->discrepancy_variance ?? 0)),
            ],
            'collector_cash' => $collectorCash,
            'study' => $study,
            'anomalies' => $anomalies,
            'data_sources' => [
                'Invoice issue-date totals for billed amount; invoices are not treated as collected cash.',
                'Payments by payment date, with collector cash counted on remittance liquidation date.',
                'Financial entries for approved cash-in, transfers, and expenses.',
                'PayMongo payment resources for provider-confirmed gross, fee, and net settlement amounts.',
                'Open invoice balances for live receivables and CustomerCredit for unspent advance credit.',
            ],
            'limitations' => [
                'Wallet figures are operational movement for the selected month, not a bank statement or a formal opening/closing general-ledger balance.',
                'Internal wallet transfers are excluded from net operating movement because they do not create or spend company funds.',
                'A PayMongo fee is deducted only after PayMongo returns its actual fee and net amount; pending settlement records are never estimated.',
            ],
            'generated_at' => now(config('app.timezone', 'Asia/Manila'))->toIso8601String(),
        ];
    }

    /**
     * Build the expanded, read-only period report shown from Financial
     * Monitoring. It deliberately reuses the payment and financial-entry
     * records that power the summary; opening the report never creates or
     * changes a transaction.
     *
     * @return array<string, mixed>
     */
    public function report(?string $month = null, string $periodType = 'month'): array
    {
        $summary = $this->summary($month, $periodType);
        $currentTenant = app(CurrentTenant::class)->get();
        $tenantId = $currentTenant && ! $currentTenant->is_primary ? $currentTenant->id : null;
        $period = $this->resolvePeriod($month, $periodType);
        $start = $period['start'];
        $end = $period['end'];

        $regularPayments = Payment::query()
            ->with([
                'customer:id,full_name,account_number',
                'invoice:id,invoice_number',
                'collector:id,name',
                'paymongoCheckout:id,payment_id,provider_payment_method,provider_gross_amount,provider_fee,provider_net_amount,settlement_status',
            ])
            ->whereBetween('payment_date', [$start->toDateString(), $end->toDateString()])
            ->where(fn ($query) => $query->where('payment_method', '!=', 'cash')->orWhereNull('collector_id'))
            ->get();
        $liquidatedCash = Payment::query()
            ->with([
                'customer:id,full_name,account_number',
                'invoice:id,invoice_number',
                'collector:id,name',
                'remittance:id,liquidated_at,status',
            ])
            ->where('payment_method', 'cash')
            ->whereNotNull('collector_id')
            ->whereHas('remittance', fn ($query) => $query
                ->whereNotNull('liquidated_at')
                ->whereBetween('liquidated_at', [$start->copy()->startOfDay(), $end->copy()->endOfDay()]))
            ->get();
        $paymentRows = $regularPayments->concat($liquidatedCash)->sortByDesc(fn (Payment $payment) => $payment->remittance?->liquidated_at ?? $payment->payment_date)->values();

        $payments = $paymentRows->map(function (Payment $payment): array {
            $checkout = $payment->paymongoCheckout;
            $channel = $checkout ? 'paymongo' : (strtolower((string) $payment->payment_method) === 'cash' ? 'cash' : strtolower((string) $payment->payment_method));
            return [
                'channel' => $channel,
                'payment_number' => $payment->payment_number,
                'invoice_number' => $payment->invoice?->invoice_number,
                'customer_name' => $payment->customer?->full_name,
                'account_number' => $payment->customer?->account_number,
                'method' => $checkout?->provider_payment_method ?: $payment->payment_method,
                'amount' => self::rounded((float) $payment->amount),
                'fee' => self::rounded((float) ($checkout?->provider_fee ?? 0)),
                'net' => self::rounded((float) $payment->amount - (float) ($checkout?->provider_fee ?? 0)),
                'date' => ($payment->remittance?->liquidated_at ?? $payment->payment_date)?->toIso8601String(),
                'collector' => $payment->collector?->name,
                'remittance_status' => $payment->remittance?->status,
            ];
        })->values();

        $entries = FinancialEntry::query()
            ->with('recorder:id,name,email')
            ->whereBetween('entry_date', [$start->toDateString(), $end->toDateString()])
            ->latest('entry_date')
            ->get();
        $effect = static fn (FinancialEntry $entry): string => $entry->effect_type ?: ($entry->type === 'expense' ? 'expense' : 'cash_in');
        $expenseEntries = $entries->filter(fn (FinancialEntry $entry): bool => $effect($entry) === 'expense')->values();
        $expenseRows = $expenseEntries->map(fn (FinancialEntry $entry): array => [
            'date' => $entry->entry_date?->toDateString(),
            'category' => $entry->category ?: $entry->type,
            'description' => $entry->description,
            'amount' => self::rounded((float) $entry->amount),
            'payment_method' => $entry->payment_method,
            'wallet' => $entry->source_wallet,
            'recorder' => $entry->recorder?->name,
            'notes' => $entry->notes,
            'reference' => $entry->reference,
        ])->values();
        $expenseBreakdown = $expenseRows->groupBy(fn (array $row): string => trim(($row['category'] ?: 'Uncategorised').' · '.($row['description'] ?: 'Other')))
            ->map(fn ($rows, string $category): array => [
                'category' => $category,
                'amount' => self::rounded((float) $rows->sum('amount')),
                'count' => $rows->count(),
            ])->sortByDesc('amount')->values()->all();
        $expenseWalletBreakdown = $expenseRows->groupBy(function (array $row): string {
            $wallet = $row['wallet'] ?: self::walletFor($row['payment_method']);
            return $wallet === 'other' ? 'unassigned' : $wallet;
        })->map(fn ($rows, string $wallet): array => [
            'wallet' => $wallet,
            'amount' => self::rounded((float) $rows->sum('amount')),
            'count' => $rows->count(),
        ])->sortByDesc('amount')->values()->all();

        $salaryRows = StaffPayrollDisbursement::query()
            ->with(['user:id,name,email', 'user.roles:id,name'])
            ->when($tenantId, fn ($query) => $query->whereHas('user.tenantMemberships', fn ($membership) => $membership
                ->where('tenant_id', $tenantId)->where('status', 'active')))
            ->whereBetween('pay_date', [$start->toDateString(), $end->toDateString()])
            ->orderBy('pay_date')
            ->orderBy('user_id')
            ->get()
            ->map(fn (StaffPayrollDisbursement $payroll): array => [
                'employee' => $payroll->user?->name ?: 'Employee unavailable',
                'email' => $payroll->user?->email,
                'pay_date' => $payroll->pay_date?->toDateString(),
                'status' => $payroll->status,
                'gross_pay' => self::rounded((float) $payroll->gross_pay),
                'deductions' => self::rounded((float) $payroll->total_deductions),
                'net_pay' => self::rounded((float) $payroll->net_pay),
                'release_method' => $payroll->release_method,
                'released_at' => $payroll->released_at?->toIso8601String(),
                'role_names' => $payroll->user?->roles?->pluck('name')->values()->all() ?? [],
            ])->values();

        $staffDirectory = User::query()
            ->with('roles:id,name')
            ->when($tenantId, fn ($query) => $query->whereHas('tenantMemberships', fn ($membership) => $membership
                ->where('tenant_id', $tenantId)->where('status', 'active')))
            ->get(['id', 'name'])
            ->keyBy(fn (User $user): string => strtolower(trim((string) $user->name)));
        $payrollRoleByPerson = $salaryRows->keyBy(fn (array $row): string => strtolower(trim((string) $row['employee'])));
        $salaryExpenseRows = $expenseRows
            ->filter(fn (array $row): bool => str_contains(strtolower(trim(($row['category'] ?? '').' '.($row['description'] ?? ''))), 'salary'))
            ->map(function (array $row) use ($staffDirectory, $payrollRoleByPerson): array {
                $person = self::salaryPerson((string) ($row['category'] ?? ''), (string) ($row['description'] ?? ''));
                $directoryUser = $staffDirectory->get(strtolower(trim($person)));
                $payroll = $payrollRoleByPerson->get(strtolower(trim($person)));
                $roleNames = $directoryUser?->roles?->pluck('name')->values()->all()
                    ?? ($payroll['role_names'] ?? []);

                return [
                    'person' => $person,
                    'role_group' => self::roleGroup($roleNames),
                    'role_names' => $roleNames,
                    'amount' => (float) $row['amount'],
                ];
            });
        $salaryByPerson = $salaryExpenseRows
            ->groupBy(fn (array $row): string => strtolower(trim($row['person'])).'|'.$row['role_group'])
            ->map(fn ($rows): array => [
                'person' => $rows->first()['person'],
                'role_group' => $rows->first()['role_group'],
                'role_names' => $rows->first()['role_names'],
                'amount' => self::rounded((float) $rows->sum('amount')),
                'records' => $rows->count(),
            ])
            ->sortByDesc('amount')
            ->values();
        $salaryByRoleGroup = $salaryByPerson
            ->groupBy('role_group')
            ->map(fn ($rows, string $group): array => [
                'role_group' => $group,
                'amount' => self::rounded((float) $rows->sum('amount')),
                'people' => $rows->count(),
            ])
            ->sortByDesc('amount')
            ->values();

        $cashAdvanceRows = $entries->filter(function (FinancialEntry $entry) use ($effect): bool {
            $label = strtolower(trim(($entry->category ?: '').' '.($entry->description ?: '').' '.($entry->type ?: '')));
            return str_contains($label, 'c/a') || str_contains($label, 'cash advance');
        })->map(fn (FinancialEntry $entry): array => [
            'date' => $entry->entry_date?->toDateString(),
            'description' => $entry->description,
            'amount' => self::rounded((float) $entry->amount),
            'payment_method' => $entry->payment_method,
            'recorder' => $entry->recorder?->name,
            'notes' => $entry->notes,
        ])->values();
        $cashAdvanceRows = $cashAdvanceRows->concat(StaffCashAdvance::query()
            ->with('user:id,name')
            ->when($tenantId, fn ($query) => $query->whereHas('user.tenantMemberships', fn ($membership) => $membership
                ->where('tenant_id', $tenantId)->where('status', 'active')))
            ->where(function ($query) use ($entries): void {
                $entryIds = $entries->pluck('id')->filter()->values()->all();
                $query->whereNull('financial_entry_id');
                if ($entryIds !== []) $query->orWhereNotIn('financial_entry_id', $entryIds);
            })
            ->whereBetween('issued_at', [$start->copy()->startOfDay(), $end->copy()->endOfDay()])
            ->get()
            ->map(fn (StaffCashAdvance $advance): array => [
                'date' => $advance->issued_at?->toDateString(),
                'description' => 'Cash advance · '.($advance->user?->name ?: 'Employee unavailable'),
                'amount' => self::rounded((float) $advance->amount),
                'payment_method' => 'cash',
                'recorder' => null,
                'notes' => $advance->notes,
            ]))->values();

        $cashOutRows = $entries->filter(function (FinancialEntry $entry): bool {
            $label = strtolower(trim(($entry->category ?: '').' '.($entry->description ?: '').' '.($entry->type ?: '')));
            return str_contains($label, 'c/o') || str_contains($label, 'cash out') || str_contains($label, 'cash-out');
        })->map(fn (FinancialEntry $entry): array => [
            'date' => $entry->entry_date?->toDateString(),
            'description' => $entry->description,
            'amount' => self::rounded((float) $entry->amount),
            'payment_method' => $entry->payment_method,
            'recorder' => $entry->recorder?->name,
            'notes' => $entry->notes,
        ])->values();

        $paymongoOutflows = $entries->filter(function (FinancialEntry $entry) use ($effect): bool {
            return $entry->source_wallet === 'paymongo'
                && in_array($effect($entry), ['expense', 'transfer'], true)
                && (str_starts_with(strtolower((string) $entry->category), 'paymongo')
                    || filled($entry->provider_transaction_id)
                    || $entry->category === 'tenant_cashout');
        })->map(fn (FinancialEntry $entry): array => [
            'id' => $entry->id,
            'date' => $entry->entry_date?->toDateString(),
            'category' => $entry->category ?: 'PayMongo outflow',
            'description' => $entry->description,
            'amount' => self::rounded((float) $entry->amount),
            'recipient' => $entry->external_recipient_name,
            'institution' => $entry->external_recipient_institution,
            'reference' => $entry->provider_reference_number ?: $entry->reference,
            'recorder' => $entry->recorder?->name,
            'notes' => $entry->notes,
            'transfer_purpose' => $entry->transfer_purpose,
            'classification' => $effect($entry) === 'transfer' ? 'internal_transfer' : 'expense',
            'destination_wallet' => $entry->destination_wallet,
            'can_classify' => strtolower(trim((string) $entry->category)) === 'paymongo send funds',
            'can_complete_internal_transfer' => $effect($entry) === 'expense'
                && strtolower(trim((string) $entry->category)) === 'paymongo send funds'
                && self::isSolarNetInternalBankInstitution($entry->external_recipient_institution)
                && self::isSolarNetInternalTransferPurpose($entry->transfer_purpose),
        ])->values();

        $cashTotal = self::rounded((float) $payments->where('channel', 'cash')->sum('amount'));
        $paymongoGross = self::rounded((float) $payments->where('channel', 'paymongo')->sum('amount'));
        $paymongoFees = self::rounded((float) $payments->where('channel', 'paymongo')->sum('fee'));
        $otherCollections = self::rounded((float) $payments->reject(fn (array $row): bool => in_array($row['channel'], ['cash', 'paymongo'], true))->sum('amount'));
        $revenue = self::rounded((float) ($summary['flow']['collections'] ?? ($cashTotal + $paymongoGross + $otherCollections)));
        $expenseTotal = self::rounded((float) $expenseRows->sum('amount'));
        $operatingProfit = self::rounded($revenue - $expenseTotal - $paymongoFees);
        $paymongoOutflowTotal = self::rounded((float) $paymongoOutflows->sum('amount'));
        $paymongoExternalExpenseTotal = self::rounded((float) $paymongoOutflows
            ->where('classification', 'expense')
            ->sum('amount'));
        $paymongoInternalTransferTotal = self::rounded((float) $paymongoOutflows
            ->where('classification', 'internal_transfer')
            ->sum('amount'));
        // A transfer to SolarNet's own BPI/Landbank account changes wallet
        // location, not company profit or total company cash.
        $cashMovement = self::rounded($operatingProfit - $paymongoExternalExpenseTotal);

        $improvements = [];
        if ($summary['flow']['collection_rate_percent'] !== null && $summary['flow']['collection_rate_percent'] < 90) {
            $improvements[] = 'Collection rate is below 90%; prioritize overdue accounts and pending collector remittances.';
        }
        if (($summary['remittances']['pending_count'] ?? 0) > 0) {
            $improvements[] = 'Liquidate and verify pending remittances before treating them as available cash.';
        }
        if (($summary['accounts_receivable']['overdue_balance'] ?? 0) > 0) {
            $improvements[] = 'Review overdue receivables and schedule focused follow-up.';
        }
        if ($expenseTotal > $revenue && $revenue > 0) {
            $improvements[] = 'Expenses exceed collected revenue; review fuel, payroll, advances, and other operating categories.';
        }
        if ($improvements === []) $improvements[] = 'Maintain current controls and continue reviewing the monthly cash and PayMongo detail.';

        return [
            'period' => array_merge($summary['period'], ['month' => $period['label']]),
            'payments' => [
                'cash_total' => $cashTotal,
                'paymongo_gross' => $paymongoGross,
                'paymongo_fees' => $paymongoFees,
                'paymongo_net' => self::rounded($paymongoGross - $paymongoFees),
                'other_collections' => $otherCollections,
                'total_collected' => $revenue,
                'rows' => $payments->all(),
            ],
            'expenses' => [
                'total' => $expenseTotal,
                'breakdown' => $expenseBreakdown,
                'wallet_breakdown' => $expenseWalletBreakdown,
                'rows' => $expenseRows->all(),
            ],
            'salaries' => [
                'released_total' => self::rounded((float) $salaryRows->whereIn('status', ['released', 'paid'])->sum('net_pay')),
                'rows' => $salaryRows->all(),
                'by_person' => $salaryByPerson->all(),
                'by_role_group' => $salaryByRoleGroup->all(),
            ],
            'cash_advances' => [
                'total' => self::rounded((float) $cashAdvanceRows->sum('amount')),
                'rows' => $cashAdvanceRows->all(),
            ],
            'cash_out' => [
                'total' => self::rounded((float) $cashOutRows->sum('amount')),
                'rows' => $cashOutRows->all(),
            ],
            'paymongo_outflows' => [
                'total' => $paymongoOutflowTotal,
                'external_expense_total' => $paymongoExternalExpenseTotal,
                'internal_transfer_total' => $paymongoInternalTransferTotal,
                'rows' => $paymongoOutflows->all(),
            ],
            'enabled_wallets' => [
                'bpi' => (bool) Setting::get('payments.bpi_enabled', true),
                'landbank' => (bool) Setting::get('payments.landbank_enabled', true),
            ],
            'profit' => [
                'revenue' => $revenue,
                'operating_expenses' => self::rounded($expenseTotal + $paymongoFees),
                'operating_profit' => $operatingProfit,
                'cash_movement_after_paymongo_outflows' => $cashMovement,
                'status' => $operatingProfit > 0 ? 'profitable' : ($operatingProfit < 0 ? 'loss' : 'break_even'),
            ],
            'birdseye' => [
                'headline' => $operatingProfit >= 0 ? 'The selected month is operating above break-even.' : 'The selected month is operating below break-even.',
                'improvements' => $improvements,
            ],
            'daily_metrics' => $summary['daily_metrics'],
            'generated_at' => $summary['generated_at'],
        ];
    }

    /**
     * Cash accountability is derived only from cash payments assigned to a
     * collector. A null remittance_id is the authoritative unremitted state.
     * Submission and verification percentages describe workflow progress;
     * they never create or move money.
     *
     * @return array{summary: array<string, int|float>, collectors: array<int, array<string, int|float|string|null>>}
     */
    private function collectorCashAccountability(Carbon $start, Carbon $end, ?string $tenantId = null): array
    {
        $collectors = User::query()
            ->when($tenantId, fn ($query) => $query->whereHas('tenantMemberships', fn ($membership) => $membership
                ->where('tenant_id', $tenantId)->where('status', 'active')))
            ->whereHas('roles', fn ($query) => $query->where('name', 'collector'))
            ->orderBy('name')
            ->get(['id', 'name', 'is_active']);

        if ($collectors->isEmpty()) {
            return ['summary' => ['collector_count' => 0, 'cash_on_hand' => 0.0, 'awaiting_office_review' => 0.0, 'discrepancy_variance' => 0.0], 'collectors' => []];
        }

        $from = $start->copy()->startOfDay()->toDateTimeString();
        $to = $end->copy()->endOfDay()->toDateTimeString();
        $refundTotals = PaymentRefund::query()
            ->selectRaw('payment_id, COALESCE(SUM(amount), 0) as refunded_amount')
            ->groupBy('payment_id');
        $netPayment = 'GREATEST(payments.amount - COALESCE(payment_refund_totals.refunded_amount, 0), 0)';

        $rows = Payment::query()
            ->leftJoin('remittances', 'remittances.id', '=', 'payments.remittance_id')
            ->leftJoinSub($refundTotals, 'payment_refund_totals', fn ($join) => $join->on('payment_refund_totals.payment_id', '=', 'payments.id'))
            ->whereIn('payments.collector_id', $collectors->pluck('id'))
            ->where('payments.payment_method', 'cash')
            ->selectRaw(implode(', ', [
                'payments.collector_id',
                "COUNT(CASE WHEN (payments.remittance_id IS NULL OR remittances.cancelled_at IS NOT NULL) AND {$netPayment} > 0 THEN 1 END) as unremitted_count",
                "COALESCE(SUM(CASE WHEN payments.remittance_id IS NULL OR remittances.cancelled_at IS NOT NULL THEN {$netPayment} ELSE 0 END), 0) as unremitted_amount",
                "MIN(CASE WHEN (payments.remittance_id IS NULL OR remittances.cancelled_at IS NOT NULL) AND {$netPayment} > 0 THEN payments.payment_date END) as oldest_unremitted_date",
                "COALESCE(SUM(CASE WHEN remittances.status = 'submitted' AND remittances.cancelled_at IS NULL THEN {$netPayment} ELSE 0 END), 0) as awaiting_review_amount",
                "COALESCE(SUM(CASE WHEN payments.payment_date BETWEEN ? AND ? THEN {$netPayment} ELSE 0 END), 0) as period_collected",
                "COALESCE(SUM(CASE WHEN payments.payment_date BETWEEN ? AND ? AND payments.remittance_id IS NOT NULL AND remittances.cancelled_at IS NULL THEN {$netPayment} ELSE 0 END), 0) as period_submitted",
                "COALESCE(SUM(CASE WHEN payments.payment_date BETWEEN ? AND ? AND remittances.cancelled_at IS NULL AND remittances.liquidated_at IS NOT NULL THEN {$netPayment} ELSE 0 END), 0) as period_liquidated",
                "COALESCE(SUM(CASE WHEN payments.payment_date BETWEEN ? AND ? AND remittances.cancelled_at IS NULL AND remittances.status = 'received' THEN {$netPayment} ELSE 0 END), 0) as period_verified",
            ]), [$from, $to, $from, $to, $from, $to, $from, $to])
            ->groupBy('payments.collector_id')
            ->get()
            ->keyBy('collector_id');

        $discrepancies = Remittance::query()
            ->whereIn('collector_id', $collectors->pluck('id'))
            ->whereNull('cancelled_at')
            ->where('status', 'discrepancy')
            ->selectRaw('collector_id, COUNT(*) as discrepancy_count, COALESCE(SUM(ABS(declared_amount - COALESCE(received_amount, 0))), 0) as discrepancy_variance')
            ->groupBy('collector_id')
            ->get()
            ->keyBy('collector_id');

        $items = $collectors->map(function (User $collector) use ($rows, $discrepancies): array {
            $row = $rows->get($collector->id);
            $variance = $discrepancies->get($collector->id);
            $collected = self::rounded((float) ($row?->period_collected ?? 0));
            $submitted = self::rounded((float) ($row?->period_submitted ?? 0));
            $verified = self::rounded((float) ($row?->period_verified ?? 0));

            return [
                'collector_id' => $collector->id,
                'collector_name' => $collector->name,
                'is_active' => (bool) $collector->is_active,
                'unremitted_payment_count' => (int) ($row?->unremitted_count ?? 0),
                'cash_on_hand' => self::rounded((float) ($row?->unremitted_amount ?? 0)),
                'oldest_unremitted_date' => $row?->oldest_unremitted_date,
                'awaiting_office_review' => self::rounded((float) ($row?->awaiting_review_amount ?? 0)),
                'discrepancy_count' => (int) ($variance?->discrepancy_count ?? 0),
                'discrepancy_variance' => self::rounded((float) ($variance?->discrepancy_variance ?? 0)),
                'period_cash_collected' => $collected,
                'period_cash_submitted' => $submitted,
                'period_cash_liquidated' => self::rounded((float) ($row?->period_liquidated ?? 0)),
                'period_cash_verified' => $verified,
                'submission_progress_percent' => $collected > 0 ? min(100.0, self::rounded(($submitted / $collected) * 100)) : 100.0,
                'verification_progress_percent' => $collected > 0 ? min(100.0, self::rounded(($verified / $collected) * 100)) : 100.0,
            ];
        })->sortByDesc('cash_on_hand')->values();

        return [
            'summary' => [
                'collector_count' => $items->count(),
                'cash_on_hand' => self::rounded((float) $items->sum('cash_on_hand')),
                'awaiting_office_review' => self::rounded((float) $items->sum('awaiting_office_review')),
                'discrepancy_variance' => self::rounded((float) $items->sum('discrepancy_variance')),
            ],
            'collectors' => $items->all(),
        ];
    }

    /**
     * Pure deterministic wallet calculation, kept public for regression tests.
     *
     * @param iterable<array|object> $collections
     * @param iterable<array|object> $entries
     * @return array<string, array{collections: float, processing_fees: float, cash_in: float, transfers_in: float, transfers_out: float, expenses: float, balance: float}>
     */
    public static function calculateWallets(iterable $collections, iterable $entries): array
    {
        $wallets = collect(self::WALLETS)->mapWithKeys(fn (string $wallet) => [$wallet => [
            'collections' => 0.0,
            'processing_fees' => 0.0,
            'cash_in' => 0.0,
            'transfers_in' => 0.0,
            'transfers_out' => 0.0,
            'expenses' => 0.0,
            'balance' => 0.0,
        ]])->all();

        foreach ($collections as $collection) {
            $wallet = self::value($collection, 'wallet') ?: self::walletFor(self::value($collection, 'payment_method'));
            if (isset($wallets[$wallet])) {
                $wallets[$wallet]['collections'] += (float) self::value($collection, 'amount');
                $wallets[$wallet]['processing_fees'] += (float) (self::value($collection, 'processing_fee') ?: 0);
            }
        }

        foreach ($entries as $entry) {
            $amount = (float) self::value($entry, 'amount');
            $effect = self::value($entry, 'effect_type') ?: (self::value($entry, 'type') === 'expense' ? 'expense' : 'cash_in');

            if ($effect === 'expense') {
                $wallet = self::value($entry, 'source_wallet') ?: self::walletFor(self::value($entry, 'payment_method'));
                if (isset($wallets[$wallet])) $wallets[$wallet]['expenses'] += $amount;
            }

            if ($effect === 'transfer') {
                $source = self::value($entry, 'source_wallet');
                $destination = self::value($entry, 'destination_wallet');
                // Internal PayMongo classifications are bookkeeping only. The
                // provider wallet remains live and is not reduced by this
                // reconciliation action; only the selected bank ledger is
                // credited. Keep all other transfers as normal movements.
                $paymongoInternalTransfer = $source === 'paymongo'
                    && in_array($destination, ['bpi', 'landbank'], true);
                if (! $paymongoInternalTransfer && isset($wallets[$source])) {
                    $wallets[$source]['transfers_out'] += $amount;
                }
                if (isset($wallets[$destination])) $wallets[$destination]['transfers_in'] += $amount;
            }

            if ($effect === 'cash_in') {
                $wallet = self::value($entry, 'destination_wallet') ?: self::walletFor(self::value($entry, 'payment_method'));
                if (isset($wallets[$wallet])) $wallets[$wallet]['cash_in'] += $amount;
            }
        }

        foreach ($wallets as &$wallet) {
            $wallet['collections'] = self::rounded($wallet['collections']);
            $wallet['processing_fees'] = self::rounded($wallet['processing_fees']);
            $wallet['cash_in'] = self::rounded($wallet['cash_in']);
            $wallet['transfers_in'] = self::rounded($wallet['transfers_in']);
            $wallet['transfers_out'] = self::rounded($wallet['transfers_out']);
            $wallet['expenses'] = self::rounded($wallet['expenses']);
            $wallet['balance'] = self::rounded($wallet['collections'] + $wallet['cash_in'] + $wallet['transfers_in'] - $wallet['transfers_out'] - $wallet['expenses'] - $wallet['processing_fees']);
        }

        return $wallets;
    }

    /**
     * Planning-only distribution of actual monthly collections. This does not
     * reserve, transfer, approve, or create a credit facility.
     *
     * @return array{collection_base: float, planning_base: float, retained_operations: float, allocations: array<int, array{key: string, label: string, percent_of_planning_base: int, percent_of_collections: int, amount: float}>, note: string}
     */
    public static function allocationPlan(float $collections): array
    {
        $collections = max(0, self::rounded($collections));
        $planningBase = self::rounded($collections * 0.80);

        return [
            'collection_base' => $collections,
            'planning_base' => $planningBase,
            'retained_operations' => self::rounded($collections - $planningBase),
            'allocations' => [
                ['key' => 'business_line_of_credit', 'label' => 'Business Line of Credit limit', 'percent_of_planning_base' => 40, 'percent_of_collections' => 32, 'amount' => self::rounded($planningBase * 0.40)],
                ['key' => 'payroll_funding', 'label' => 'Payroll funding', 'percent_of_planning_base' => 30, 'percent_of_collections' => 24, 'amount' => self::rounded($planningBase * 0.30)],
                ['key' => 'emergency_fund', 'label' => 'Emergency fund', 'percent_of_planning_base' => 10, 'percent_of_collections' => 8, 'amount' => self::rounded($planningBase * 0.10)],
                ['key' => 'partner_dividends', 'label' => 'Dividend partners', 'percent_of_planning_base' => 20, 'percent_of_collections' => 16, 'amount' => self::rounded($planningBase * 0.20)],
            ],
            'note' => 'Planning targets from 80% of recognized monthly collections. The remaining 20% stays outside this plan for operations. No funds are moved or approved by this view.',
        ];
    }

    /**
     * @param \Illuminate\Support\Collection<int, Invoice> $invoices
     * @param \Illuminate\Support\Collection<int, array{id: string, amount: float, payment_method: ?string, recognized_date: string}> $collections
     * @param \Illuminate\Support\Collection<int, FinancialEntry> $entries
     * @return array<int, array{date: string, billed: float, collections: float, cash_in: float, expenses: float, net_operating_movement: float}>
     */
    private function dailyMetrics(array $period, $invoices, $collections, $entries): array
    {
        $timezone = config('app.timezone', 'Asia/Manila');
        $lastDate = $period['end']->copy()->min(now($timezone)->endOfDay());
        if ($lastDate->lt($period['start'])) return [];

        $metrics = [];
        for ($date = $period['start']->copy(); $date->lte($lastDate); $date->addDay()) {
            $key = $date->toDateString();
            $metrics[$key] = ['date' => $key, 'billed' => 0.0, 'collections' => 0.0, 'cash_in' => 0.0, 'expenses' => 0.0, 'processing_fees' => 0.0, 'net_operating_movement' => 0.0];
        }

        foreach ($invoices as $invoice) {
            $key = $invoice->issue_date?->toDateString();
            if ($key && isset($metrics[$key])) $metrics[$key]['billed'] += (float) $invoice->total;
        }
        foreach ($collections as $collection) {
            $key = $collection['recognized_date'];
            if (isset($metrics[$key])) {
                $metrics[$key]['collections'] += (float) $collection['amount'];
                $metrics[$key]['processing_fees'] += (float) ($collection['processing_fee'] ?? 0);
            }
        }
        foreach ($entries as $entry) {
            $key = $entry->entry_date?->toDateString();
            if (!$key || !isset($metrics[$key])) continue;
            $amount = (float) $entry->amount;
            $effect = $entry->effect_type ?: ($entry->type === 'expense' ? 'expense' : 'cash_in');
            if ($effect === 'cash_in') $metrics[$key]['cash_in'] += $amount;
            if ($effect === 'expense') $metrics[$key]['expenses'] += $amount;
        }
        foreach ($metrics as &$metric) {
            $metric['billed'] = self::rounded($metric['billed']);
            $metric['collections'] = self::rounded($metric['collections']);
            $metric['cash_in'] = self::rounded($metric['cash_in']);
            $metric['expenses'] = self::rounded($metric['expenses']);
            $metric['processing_fees'] = self::rounded($metric['processing_fees']);
            $metric['net_operating_movement'] = self::rounded($metric['collections'] + $metric['cash_in'] - $metric['expenses'] - $metric['processing_fees']);
        }

        return array_values($metrics);
    }

    /** @return array{summary: array{review_count: int, monitor_count: int, duplicate_payment_count: int, duplicate_invoice_count: int}, items: array<int, array<string, mixed>>} */
    private function anomalySummary($invoices, $payments, float $outstanding, float $overdue, ?Remittance $pendingRemittances, $archivedCustomerReceivables = null): array
    {
        $items = [];

        foreach ($payments->filter(fn (Payment $payment) => trim((string) ($payment->transaction_id ?: $payment->reference)) !== '')
            ->groupBy(fn (Payment $payment) => implode('|', [$payment->customer_id, strtolower((string) $payment->payment_method), trim((string) ($payment->transaction_id ?: $payment->reference))]))
            ->filter(fn ($group) => $group->count() > 1) as $group) {
            $first = $group->first();
            $items[] = [
                'type' => 'duplicate_payment_candidate',
                'severity' => 'review',
                'message' => 'Multiple payments use the same customer, payment channel, and transaction/reference value. Verify that this reference was not recorded twice.',
                'customer' => ['account_number' => $first->customer?->account_number, 'full_name' => $first->customer?->full_name],
                'reference' => $first->transaction_id ?: $first->reference,
                'payment_count' => $group->count(),
                'amount_total' => self::rounded((float) $group->sum('amount')),
                'payment_numbers' => $group->pluck('payment_number')->values()->all(),
                'detail_count' => $group->count(),
                'details' => $group->map(fn (Payment $payment) => [
                    'id' => $payment->id, 'resource_type' => 'payment', 'record' => $payment->payment_number,
                    'party' => $payment->customer?->full_name, 'account_number' => $payment->customer?->account_number,
                    'date' => $payment->payment_date?->toDateString(), 'status' => $payment->payment_method,
                    'amount' => self::rounded((float) $payment->amount),
                ])->values()->all(),
            ];
        }

        foreach ($invoices->filter(fn (Invoice $invoice) => $invoice->billing_period_start && $invoice->billing_period_end)
            ->groupBy(fn (Invoice $invoice) => implode('|', [$invoice->customer_id, $invoice->billing_period_start?->toDateString(), $invoice->billing_period_end?->toDateString(), $invoice->total]))
            ->filter(fn ($group) => $group->count() > 1) as $group) {
            $first = $group->first();
            $items[] = [
                'type' => 'duplicate_invoice_candidate',
                'severity' => 'review',
                'message' => 'Multiple active invoices have the same customer, billed period, and total. Verify whether a duplicate manual invoice was created.',
                'customer' => ['account_number' => $first->customer?->account_number, 'full_name' => $first->customer?->full_name],
                'invoice_count' => $group->count(),
                'amount_total' => self::rounded((float) $group->sum('total')),
                'invoice_numbers' => $group->pluck('invoice_number')->values()->all(),
                'detail_count' => $group->count(),
                'details' => $group->map(fn (Invoice $invoice) => [
                    'id' => $invoice->id, 'resource_type' => 'invoice', 'record' => $invoice->invoice_number,
                    'party' => $invoice->customer?->full_name, 'account_number' => $invoice->customer?->account_number,
                    'date' => $invoice->due_date?->toDateString(), 'status' => $invoice->status,
                    'amount' => self::rounded((float) $invoice->balance),
                ])->values()->all(),
            ];
        }

        if (($pendingRemittances?->count ?? 0) > 0) {
            $items[] = [
                'type' => 'pending_collector_remittance',
                'severity' => 'review',
                'message' => 'Collector remittance is still submitted or marked discrepancy. It is not included as company cash until liquidation/receipt is completed.',
                'remittance_count' => (int) $pendingRemittances->count,
                'amount_total' => self::rounded((float) $pendingRemittances->amount),
                'detail_count' => (int) $pendingRemittances->count,
                'details' => Remittance::query()->with('collector:id,name')->whereNull('cancelled_at')
                    ->whereIn('status', ['submitted', 'discrepancy'])->orderByDesc('submitted_at')->limit(100)
                    ->get(['id', 'collector_id', 'status', 'declared_amount', 'submitted_at'])
                    ->map(fn (Remittance $remittance) => [
                        'id' => $remittance->id, 'resource_type' => 'remittance', 'record' => 'Remittance '.substr($remittance->id, -8),
                        'party' => $remittance->collector?->name, 'account_number' => null,
                        'date' => $remittance->submitted_at?->toIso8601String(), 'status' => $remittance->status,
                        'amount' => self::rounded((float) $remittance->declared_amount),
                    ])->values()->all(),
            ];
        }
        if (($archivedCustomerReceivables?->count ?? 0) > 0) {
            $items[] = [
                'type' => 'archived_customer_receivables',
                'severity' => 'review',
                'message' => 'Open invoices belong to archived customer records. Confirm whether each balance remains collectible, restore the customer if archived accidentally, or cancel an invalid charge through the audited invoice action.',
                'invoice_count' => (int) $archivedCustomerReceivables->count,
                'amount_total' => self::rounded((float) $archivedCustomerReceivables->amount),
                'detail_count' => (int) $archivedCustomerReceivables->count,
                'details' => Invoice::query()->with('customerIncludingArchived:id,full_name,account_number,deleted_at')
                    ->whereNotIn('status', ['draft', 'cancelled'])->where('balance', '>', 0)
                    ->whereHas('customerIncludingArchived', fn ($customer) => $customer->whereNotNull('deleted_at'))
                    ->orderBy('due_date')->limit(100)
                    ->get(['id', 'customer_id', 'invoice_number', 'due_date', 'balance', 'status'])
                    ->map(fn (Invoice $invoice) => [
                        'id' => $invoice->id, 'resource_type' => 'invoice', 'record' => $invoice->invoice_number,
                        'party' => $invoice->customerIncludingArchived?->full_name,
                        'account_number' => $invoice->customerIncludingArchived?->account_number,
                        'customer_id' => $invoice->customer_id,
                        'archived_at' => $invoice->customerIncludingArchived?->deleted_at?->toIso8601String(),
                        'archive_reason' => 'No archive reason was recorded by the legacy customer archive action.',
                        'date' => $invoice->due_date?->toDateString(), 'status' => $invoice->status,
                        'amount' => self::rounded((float) $invoice->balance),
                    ])->values()->all(),
            ];
        }
        if ($overdue > 0) {
            $items[] = [
                'type' => 'overdue_receivables',
                'severity' => 'monitor',
                'message' => 'Open receivables include amounts due today or earlier under SolarNet billing policy. Review collection follow-up and suspension policy separately.',
                'amount_total' => self::rounded($overdue),
                'outstanding_total' => self::rounded($outstanding),
                'detail_count' => Invoice::query()->whereNotIn('status', ['draft', 'cancelled'])
                    ->where('balance', '>', 0)->whereDate('due_date', '<=', now(config('app.timezone', 'Asia/Manila'))->startOfDay())->count(),
                'details' => Invoice::query()->with('customerIncludingArchived:id,full_name,account_number,deleted_at')
                    ->whereNotIn('status', ['draft', 'cancelled'])->where('balance', '>', 0)
                    ->whereDate('due_date', '<=', now(config('app.timezone', 'Asia/Manila'))->startOfDay())
                    ->orderBy('due_date')->limit(100)
                    ->get(['id', 'customer_id', 'invoice_number', 'due_date', 'balance', 'status'])
                    ->map(fn (Invoice $invoice) => [
                        'id' => $invoice->id, 'resource_type' => 'invoice', 'record' => $invoice->invoice_number,
                        'party' => $invoice->customerIncludingArchived?->full_name,
                        'account_number' => $invoice->customerIncludingArchived?->account_number,
                        'date' => $invoice->due_date?->toDateString(), 'status' => $invoice->status,
                        'amount' => self::rounded((float) $invoice->balance),
                    ])->values()->all(),
            ];
        }

        $items = array_slice($items, 0, 25);
        return [
            'summary' => [
                'review_count' => count(array_filter($items, fn (array $item) => $item['severity'] === 'review')),
                'monitor_count' => count(array_filter($items, fn (array $item) => $item['severity'] === 'monitor')),
                'duplicate_payment_count' => count(array_filter($items, fn (array $item) => $item['type'] === 'duplicate_payment_candidate')),
                'duplicate_invoice_count' => count(array_filter($items, fn (array $item) => $item['type'] === 'duplicate_invoice_candidate')),
            ],
            'items' => $items,
        ];
    }

    /** @return array{headline: string, findings: array<int, string>, action_required: string} */
    private function study(float $billed, float $collections, float $expenses, float $netMovement, float $outstanding, float $overdue, ?Remittance $pendingRemittances, ?float $collectionRate): array
    {
        $findings = [];
        if ($billed > 0) $findings[] = 'The operational collected-to-billed ratio is ' . number_format((float) ($collectionRate ?? 0), 2) . '% for the selected month. This is a monitoring ratio, not a formal invoice-level allocation rate.';
        if ($netMovement < 0) $findings[] = 'Approved expenses are greater than recognized collections plus cash-in for this month, producing a negative net operating movement.';
        elseif ($netMovement > 0) $findings[] = 'Recognized collections and cash-in exceed approved expenses for this month by ₱' . number_format($netMovement, 2) . '.';
        if ($outstanding > 0) $findings[] = 'Current open receivables total ₱' . number_format($outstanding, 2) . '; ₱' . number_format($overdue, 2) . ' is past due.';
        if (($pendingRemittances?->count ?? 0) > 0) $findings[] = 'Pending collector remittances require cashier review before cash is treated as company cash.';
        if ($findings === []) $findings[] = 'No billing, collection, expense, or remittance activity was recorded for the selected month.';

        return [
            'headline' => $netMovement < 0 ? 'Expense pressure needs review.' : ($outstanding > 0 ? 'Collections are positive, with receivables still requiring follow-up.' : 'No material receivable exception is visible in the current summary.'),
            'findings' => $findings,
            'action_required' => ($pendingRemittances?->count ?? 0) > 0 || $overdue > 0 ? 'Review the listed remittances and overdue accounts. This monitor will not make a financial correction.' : 'No finance correction is proposed. Use the AI interpreter only to explain the verified data.',
        ];
    }

    private static function salaryPerson(string $category, string $description): string
    {
        if (preg_match('/^(.+?)\s+salary\b/iu', trim($description), $matches)) {
            return trim($matches[1]);
        }

        $candidate = preg_split('/\s*[^\p{L}\p{N}\s]+\s*/u', trim($description), 2)[0] ?? $description;

        return trim($candidate) !== '' ? trim($candidate) : 'Unassigned salary';
    }

    /** @param array<int, string> $roleNames */
    private static function roleGroup(array $roleNames): string
    {
        $roles = collect($roleNames)->map(fn (string $role): string => strtolower(trim($role)));

        if ($roles->contains('super_admin')) {
            return 'super_administrators';
        }

        if ($roles->intersect(['admin', 'office_admin', 'accounting'])->isNotEmpty()) {
            return 'administrators';
        }

        return 'employees';
    }

    /** @return array{month: string, type: string, label: string, start: Carbon, end: Carbon} */
    private function resolvePeriod(?string $month, string $periodType = 'month'): array
    {
        $timezone = config('app.timezone', 'Asia/Manila');
        $date = $month
            ? Carbon::createFromFormat('Y-m', $month, $timezone)
            : now($timezone);
        $periodType = in_array($periodType, ['month', 'quarter', 'year'], true) ? $periodType : 'month';

        if ($periodType === 'quarter') {
            $start = $date->copy()->startOfQuarter();
            $end = $date->copy()->endOfQuarter();
            $label = $date->format('Y').' Q'.$date->quarter;
        } elseif ($periodType === 'year') {
            $start = $date->copy()->startOfYear();
            $end = $date->copy()->endOfYear();
            $label = $date->format('Y');
        } else {
            $start = $date->copy()->startOfMonth();
            $end = $date->copy()->endOfMonth();
            $label = $date->format('F Y');
        }

        return [
            'month' => $date->format('Y-m'),
            'type' => $periodType,
            'label' => $label,
            'start' => $start,
            'end' => $end,
        ];
    }

    private static function walletFor(?string $method): string
    {
        return match (strtolower((string) $method)) {
            'cash', 'add_to_cash' => 'cash',
            'gcash', 'ewallet', 'e_wallet', 'mobile_money', 'maya', 'paymaya', 'add_to_gcash' => 'gcash',
            'paymongo' => 'paymongo',
            'bank_bpi', 'deposit_to_bpi', 'bank', 'bank_transfer', 'transfer' => 'bpi',
            'bank_landbank', 'deposit_to_landbank' => 'landbank',
            'check', 'cheque' => 'check',
            'online', 'credit_card' => 'online',
            default => 'other',
        };
    }

    private static function value(array|object $item, string $key): mixed
    {
        return is_array($item) ? ($item[$key] ?? null) : ($item->{$key} ?? null);
    }

    private static function rounded(float $value): float
    {
        return round($value, 2);
    }
}
