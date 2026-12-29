<?php

namespace App\Http\Controllers\Api\V1;

use App\Http\Controllers\Controller;
use App\Models\FinancialEntry;
use App\Models\DailyCashCount;
use App\Models\Payment;
use App\Models\TransactionDefinition;
use App\Models\StaffCashAdvance;
use App\Models\User;
use App\Models\InstallationIncentivePool;
use App\Models\Setting;
use App\Services\CashDenominationService;
use App\Services\FinancialMonitoringService;
use App\Services\PaymongoAccountPositionService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Carbon;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

class FinancialEntryController extends Controller
{
    public function index(Request $request): JsonResponse
    {
        $request->validate(['date' => 'nullable|date', 'month' => 'nullable|date_format:Y-m']);
        $month = $request->string('month')->toString();
        if ($month !== '') {
            $start = Carbon::createFromFormat('Y-m', $month)->startOfMonth()->toDateString();
            $end = Carbon::createFromFormat('Y-m', $month)->endOfMonth()->toDateString();
            $entries = FinancialEntry::with('recorder:id,name')->whereBetween('entry_date', [$start, $end])->latest()->get();
            $period = ['mode' => 'month', 'value' => $month, 'start' => $start, 'end' => $end];
        } else {
            $date = $request->date('date')?->toDateString() ?? now()->toDateString();
            $start = $date;
            $end = $date;
            $entries = FinancialEntry::with('recorder:id,name')->whereDate('entry_date', $date)->latest()->get();
            $period = ['mode' => 'day', 'value' => $date, 'start' => $date, 'end' => $date];
        }
        $paymentRelations = ['customer:id,full_name,account_number', 'collector:id,name', 'receiver:id,name', 'remittance.liquidator:id,name'];
        // Cash collected by a field collector is not company cash until an
        // office user has counted and liquidated that remittance. It appears
        // on the liquidation date, rather than the original collection date.
        $regularCollections = Payment::with($paymentRelations)
            ->whereBetween('payment_date', [$start, $end])
            ->where(fn ($query) => $query->where('payment_method', '!=', 'cash')->orWhereNull('collector_id'))
            ->get();
        $liquidatedCollectorCash = Payment::with($paymentRelations)
            ->where('payment_method', 'cash')
            ->whereNotNull('collector_id')
            ->whereHas('remittance', fn ($query) => $query->whereNotNull('liquidated_at')->whereBetween('liquidated_at', [Carbon::parse($start)->startOfDay(), Carbon::parse($end)->endOfDay()]))
            ->get();
        $collections = $regularCollections->concat($liquidatedCollectorCash)
            ->sortByDesc(fn (Payment $payment) => $payment->remittance?->liquidated_at ?? $payment->payment_date)
            ->values();
        // Wallet cards represent total company funds, independent of the
        // selected detail period. Count all valid movements through today.
        $balanceDate = now()->toDateString();
        $balanceCutoff = now()->endOfDay();
        $balanceCollections = Payment::query()->with('paymongoCheckout:id,payment_id,provider_fee,settlement_status')
            ->whereDate('payment_date', '<=', $balanceDate)
            ->where(fn ($query) => $query->where('payment_method', '!=', 'cash')->orWhereNull('collector_id'))
            ->get()
            ->concat(Payment::query()->with('paymongoCheckout:id,payment_id,provider_fee,settlement_status')
                ->where('payment_method', 'cash')
                ->whereNotNull('collector_id')
                ->whereHas('remittance', fn ($query) => $query->whereNotNull('liquidated_at')->where('liquidated_at', '<=', $balanceCutoff))
                ->get());
        $balanceEntries = FinancialEntry::query()->whereDate('entry_date', '<=', $balanceDate)->get();
        $wallets = collect(['cash', 'gcash', 'paymongo', 'bpi', 'landbank', 'check'])->mapWithKeys(fn (string $wallet) => [$wallet => ['collections' => 0.0, 'processing_fees' => 0.0, 'cash_in' => 0.0, 'transfers_in' => 0.0, 'transfers_out' => 0.0, 'expenses' => 0.0, 'balance' => 0.0]])->all();

        foreach ($balanceCollections as $collection) {
            $wallet = $collection->paymongoCheckout ? 'paymongo' : $this->walletFor($collection->payment_method);
            if (isset($wallets[$wallet])) {
                $wallets[$wallet]['collections'] += (float) $collection->amount;
                if ($collection->paymongoCheckout?->settlement_status === 'provider_confirmed') {
                    $wallets[$wallet]['processing_fees'] += (float) $collection->paymongoCheckout->provider_fee;
                }
            }
        }
        foreach ($balanceEntries as $entry) {
            $amount = (float) $entry->amount;
            $effect = $entry->effect_type ?: ($entry->type === 'expense' ? 'expense' : 'cash_in');
            if ($effect === 'expense') {
                $wallet = $entry->source_wallet ?: $this->walletFor($entry->payment_method);
                if (isset($wallets[$wallet])) $wallets[$wallet]['expenses'] += $amount;
            }
            if ($effect === 'transfer') {
                // Completing a PayMongo internal transfer only credits the
                // selected bank ledger. It must not decrement the live
                // provider wallet or make it appear spent in Daily Operations.
                $paymongoInternalTransfer = $entry->source_wallet === 'paymongo'
                    && in_array($entry->destination_wallet, ['bpi', 'landbank'], true);
                if (! $paymongoInternalTransfer && isset($wallets[$entry->source_wallet])) {
                    $wallets[$entry->source_wallet]['transfers_out'] += $amount;
                }
                if (isset($wallets[$entry->destination_wallet])) $wallets[$entry->destination_wallet]['transfers_in'] += $amount;
            }
            if ($effect === 'cash_in') {
                $wallet = $entry->destination_wallet ?: $this->walletFor($entry->payment_method);
                if (isset($wallets[$wallet])) $wallets[$wallet]['cash_in'] += $amount;
            }
        }
        foreach ($wallets as &$wallet) $wallet['balance'] = $wallet['collections'] + $wallet['cash_in'] + $wallet['transfers_in'] - $wallet['transfers_out'] - $wallet['expenses'] - $wallet['processing_fees'];
        if ($request->attributes->get('saas_tenant') && ! $request->attributes->get('saas_tenant')->is_primary) {
            $wallets['paymongo'] = ['collections'=>0.0,'processing_fees'=>0.0,'cash_in'=>0.0,'transfers_in'=>0.0,'transfers_out'=>0.0,'expenses'=>0.0,'balance'=>0.0];
        }

        $cashCount = DailyCashCount::with('counter:id,name')
            ->whereDate('count_date', $end)
            ->latest('created_at')
            ->first();
        $installationIncentives = InstallationIncentivePool::with([
            'ticket:id,ticket_number,customer_id,registered_at',
            'ticket.customer:id,full_name,account_number',
            'allocations.user:id,name',
        ])->whereBetween('work_date', [$start, $end])->latest('work_date')->get();

        $isPaymongoOutflow = static function (FinancialEntry $entry): bool {
            $effect = $entry->effect_type ?: ($entry->type === 'expense' ? 'expense' : 'cash_in');

            return $entry->source_wallet === 'paymongo'
                && in_array($effect, ['expense', 'transfer'], true)
                && (str_starts_with(strtolower((string) $entry->category), 'paymongo')
                    || filled($entry->provider_transaction_id)
                    || $entry->category === 'tenant_cashout');
        };

        // Keep the provider-confirmed row in Daily Operations. Its purpose is
        // the expense description; an own-account BPI/Landbank row exposes the
        // same audited completion action used by the Financial Monitoring
        // report. External recipients remain ordinary expenses.
        $entries->each(function (FinancialEntry $entry) use ($isPaymongoOutflow): void {
            $effect = $entry->effect_type ?: ($entry->type === 'expense' ? 'expense' : 'cash_in');
            $entry->setAttribute(
                'can_complete_internal_transfer',
                $isPaymongoOutflow($entry)
                    && $effect === 'expense'
                    && strtolower(trim((string) $entry->category)) === 'paymongo send funds'
                    && FinancialMonitoringService::isSolarNetInternalBankInstitution($entry->external_recipient_institution)
                    && FinancialMonitoringService::isSolarNetInternalTransferPurpose($entry->transfer_purpose),
            );
        });

        return response()->json(['data' => [
            'period' => $period,
            'wallet_balance_as_of' => $balanceDate,
            'collections' => $collections,
            'cash_in' => $entries->filter(fn (FinancialEntry $entry) => ($entry->effect_type ?: ($entry->type === 'expense' ? 'expense' : 'cash_in')) === 'cash_in')->values(),
            'transfers' => $entries->filter(fn (FinancialEntry $entry) => $entry->effect_type === 'transfer')->values(),
            'expenses' => $entries->filter(fn (FinancialEntry $entry) => ($entry->effect_type ?: ($entry->type === 'expense' ? 'expense' : 'cash_in')) === 'expense')->values(),
            'wallets' => $wallets,
            'enabled_wallets' => [
                'bpi' => (bool) Setting::get('payments.bpi_enabled', true),
                'landbank' => (bool) Setting::get('payments.landbank_enabled', true),
            ],
            // Provider-reported money is kept separate from the accounting
            // ledger. In particular, pending settlement is not cash-outable.
            'paymongo_account_position' => ($request->attributes->get('saas_tenant') && ! $request->attributes->get('saas_tenant')->is_primary)
                ? null : app(PaymongoAccountPositionService::class)->snapshot(),
            'cash_count' => $cashCount,
            'cash_denomination_position' => app(CashDenominationService::class)->livePosition(),
            'installation_incentives' => $installationIncentives,
        ]]);
    }

    public function storeCashCount(Request $request): JsonResponse
    {
        $data = $request->validate([
            'count_date' => ['required', 'date'],
            'breakdown' => ['required', 'array', 'size:10'],
            'breakdown.*.denomination' => ['required', 'integer', 'in:1000,500,200,100,50,20,10,5,1'],
            'breakdown.*.kind' => ['required', 'in:bill,coin'],
            'breakdown.*.count' => ['required', 'integer', 'min:0', 'max:100000'],
            'notes' => ['nullable', 'string', 'max:1000'],
        ]);

        $breakdown = app(CashDenominationService::class)->normalize($data['breakdown']);
        $counted = (float) collect($breakdown)->sum('amount');

        // Reuse the authoritative cumulative wallet calculation returned by
        // this controller. A cash count reconciles the ledger; it never adds
        // income or silently changes the cash position.
        $ledgerRequest = Request::create('', 'GET', ['date' => $data['count_date']]);
        $ledgerRequest->setUserResolver(fn () => $request->user());
        $ledger = $this->index($ledgerRequest)->getData(true)['data'];
        $expected = round((float) ($ledger['wallets']['cash']['balance'] ?? 0), 2);

        $cashCount = DailyCashCount::create([
            'count_date' => $data['count_date'],
            'breakdown' => $breakdown,
            'counted_amount' => number_format($counted, 2, '.', ''),
            'expected_cash_balance' => number_format($expected, 2, '.', ''),
            'variance' => number_format($counted - $expected, 2, '.', ''),
            'counted_by' => $request->user()?->id,
            'notes' => isset($data['notes']) ? trim($data['notes']) : null,
        ]);

        return response()->json([
            'message' => 'Physical cash count saved for reconciliation. No wallet transaction was created.',
            'data' => $cashCount->load('counter:id,name'),
        ], 201);
    }

    public function definitions(Request $request): JsonResponse
    {
        $query = TransactionDefinition::query();
        if (!$request->boolean('include_inactive')) $query->where('active', true);
        if ($request->filled('type')) $query->where('type', $request->string('type'));
        if ($request->filled('description')) $query->where('description', $request->string('description'));
        if (! Setting::get('payments.bpi_enabled', true)) {
            $query->whereNotIn('payment_method', ['bank_bpi', 'deposit_to_bpi'])
                ->where(fn ($query) => $query->whereNull('source_wallet')->orWhere('source_wallet', '!=', 'bpi'))
                ->where(fn ($query) => $query->whereNull('destination_wallet')->orWhere('destination_wallet', '!=', 'bpi'));
        }
        if (! Setting::get('payments.landbank_enabled', true)) {
            $query->whereNotIn('payment_method', ['bank_landbank', 'deposit_to_landbank'])
                ->where(fn ($query) => $query->whereNull('source_wallet')->orWhere('source_wallet', '!=', 'landbank'))
                ->where(fn ($query) => $query->whereNull('destination_wallet')->orWhere('destination_wallet', '!=', 'landbank'));
        }
        return response()->json(['data' => $query->orderBy('sort_order')->get(['id', 'type', 'description', 'payment_method', 'effect_type', 'source_wallet', 'destination_wallet', 'active'])]);
    }

    public function cashAdvanceEmployees(): JsonResponse
    {
        return response()->json(['data' => User::query()
            ->where('is_active', true)
            ->with(['roles:id,name', 'compensation:user_id'])
            ->orderBy('name')
            ->get(['id', 'name'])
            ->map(function (User $user): array {
                $name = mb_strtolower(trim((string) $user->name));
                $partnerNames = collect(config('daily_operations.partner_dividend_names', []))
                    ->map(fn ($partner) => mb_strtolower(trim((string) $partner)));

                return [
                    'id' => $user->id,
                    'name' => $user->name,
                    'roles' => $user->roles->pluck('name')->values()->all(),
                    'eligible' => $user->compensation !== null,
                    'partner_dividend_eligible' => $partnerNames->contains($name),
                ];
            })]);
    }

    public function createDefinition(Request $request): JsonResponse
    {
        $data = $request->validate([
            'type' => 'required|string|max:100',
            'description' => 'required|string|max:255',
            'effect_type' => 'nullable|in:expense,cash_in,transfer',
            'payment_method' => 'required|in:cash,gcash,bank_bpi,bank_landbank,add_to_cash,add_to_gcash,deposit_to_bpi,deposit_to_landbank',
            'source_wallet' => 'nullable|in:cash,gcash,bpi,landbank',
        ]);
        $data['type'] = trim($data['type']);
        $data['description'] = trim($data['description']);
        $data['effect_type'] ??= $data['type'] === 'Cash In'
            ? (empty($data['source_wallet']) ? 'cash_in' : 'transfer')
            : 'expense';
        $this->assertWalletEnabled($data['payment_method'], $data['source_wallet'] ?? null);

        if (in_array($data['effect_type'], ['cash_in', 'transfer'], true)) {
            $destination = $this->walletFor($data['payment_method']);
            if ($destination === 'other' || in_array($data['payment_method'], ['cash', 'gcash', 'bank_bpi', 'bank_landbank'], true)) {
                return response()->json(['message' => 'New funds and transfers must choose Add to Cash/GCash or Deposit to BPI/Landbank.'], 422);
            }
            if ($data['effect_type'] === 'transfer' && empty($data['source_wallet'])) {
                return response()->json(['message' => 'Internal transfers require a source wallet.'], 422);
            }
            if ($data['effect_type'] === 'cash_in') $data['source_wallet'] = null;
            $effect = $data['effect_type'];
        } else {
            if (!in_array($data['payment_method'], ['cash', 'gcash', 'bank_bpi', 'bank_landbank'], true)) {
                return response()->json(['message' => 'Choose which wallet paid the expense: Cash, GCash, BPI, or Landbank.'], 422);
            }
            $data['source_wallet'] = $this->walletFor($data['payment_method']);
            $destination = null;
            $effect = 'expense';
        }

        $definition = TransactionDefinition::firstOrNew([
            'type' => $data['type'], 'description' => $data['description'], 'payment_method' => $data['payment_method'],
        ]);
        $definition->fill([
            'effect_type' => $effect,
            'source_wallet' => $data['source_wallet'] ?? null,
            'destination_wallet' => $destination,
            'active' => true,
            'sort_order' => $definition->exists ? $definition->sort_order : ((int) TransactionDefinition::max('sort_order') + 1),
        ])->save();
        return response()->json(['data' => $definition], $definition->wasRecentlyCreated ? 201 : 200);
    }

    public function deactivateDefinition(TransactionDefinition $transactionDefinition): JsonResponse
    {
        $transactionDefinition->update(['active' => false]);
        return response()->json(['data' => $transactionDefinition]);
    }

    public function store(Request $request): JsonResponse
    {
        $data = $request->validate([
            'transaction_definition_id' => 'required|uuid',
            'amount' => 'required|numeric|min:0.01',
            'entry_date' => 'required|date',
            'reference' => 'nullable|string|max:100',
            'notes' => 'nullable|string|max:1000',
            'idempotency_key' => 'required|uuid',
            'cash_breakdown' => ['nullable', 'array', 'size:10'],
            'cash_breakdown.*.denomination' => ['required_with:cash_breakdown', 'integer', 'in:1000,500,200,100,50,20,10,5,1'],
            'cash_breakdown.*.kind' => ['required_with:cash_breakdown', 'in:bill,coin'],
            'cash_breakdown.*.count' => ['required_with:cash_breakdown', 'integer', 'min:0', 'max:100000'],
            'employee_id' => ['nullable', 'uuid', 'exists:users,id'],
            'advance_type' => ['nullable', Rule::in(['Employee Salary Advance', 'Purchase Advance', 'Partners Dividend Advance'])],
            'advance_payment_mode' => ['nullable', Rule::in(['cash', 'gcash', 'bank'])],
            'advance_bank' => ['nullable', Rule::in(['bpi', 'landbank'])],
            'repayment_term_months' => ['nullable', Rule::in([1, 2, 3])],
        ]);
        $definition = TransactionDefinition::query()->whereKey($data['transaction_definition_id'])->where('active', true)->first();
        if (!$definition) return response()->json(['message' => 'The selected transaction type, description, and payment method is not valid.'], 422);
        $this->assertWalletEnabled($definition->payment_method, $definition->source_wallet, $definition->destination_wallet);
        $cashAdvanceEmployee = null;
        if ($definition->type === 'C/A') {
            abort_unless(filled($data['employee_id'] ?? null), 422, 'Select the employee receiving this cash advance.');
            $cashAdvanceEmployee = User::query()->whereKey($data['employee_id'])->where('is_active', true)
                ->whereHas('compensation')->first();
            abort_unless($cashAdvanceEmployee, 422, 'The selected employee is not eligible for payroll cash advances.');

            $advanceType = $data['advance_type'] ?? $definition->description;
            abort_unless($advanceType === $definition->description, 422, 'The selected cash-advance purpose does not match the transaction definition.');
            abort_unless(filled($data['advance_payment_mode'] ?? null), 422, 'Select the cash-advance payment mode.');
            if ($data['advance_payment_mode'] === 'bank') {
                abort_unless(filled($data['advance_bank'] ?? null), 422, 'Select BPI or LandBank for a bank cash advance.');
            }

            $paymentMethod = match ($data['advance_payment_mode']) {
                'cash' => 'cash',
                'gcash' => 'gcash',
                'bank' => ($data['advance_bank'] ?? null) === 'landbank' ? 'bank_landbank' : 'bank_bpi',
                default => null,
            };
            abort_unless($paymentMethod !== null, 422, 'Select BPI or LandBank for a bank cash advance.');
            abort_unless($definition->payment_method === $paymentMethod, 422, 'The selected payment mode does not match the transaction definition.');

            if ($advanceType === 'Partners Dividend Advance') {
                $partnerNames = collect(config('daily_operations.partner_dividend_names', []))
                    ->map(fn ($partner) => mb_strtolower(trim((string) $partner)));
                abort_unless($partnerNames->contains(mb_strtolower(trim((string) $cashAdvanceEmployee->name))), 422, 'Partners Dividend Advance is available only to approved partners.');
            }

            if (in_array($advanceType, ['Employee Salary Advance', 'Partners Dividend Advance'], true)) {
                abort_unless(filled($data['repayment_term_months'] ?? null), 422, 'Select a repayment term of 1, 2, or 3 months.');
            } else {
                $data['repayment_term_months'] = null;
            }

            $data['notes'] = trim(implode(' ', array_filter([
                trim((string) ($data['notes'] ?? '')),
                'Purpose: '.$advanceType.'.',
                'Payment mode: '.($data['advance_payment_mode'] === 'bank' ? strtoupper((string) $data['advance_bank']) : ucfirst((string) $data['advance_payment_mode'])).'.',
                $data['repayment_term_months'] ? 'Term: '.$data['repayment_term_months'].' month(s).' : null,
            ])));
        }
        if ($definition->effect_type === 'cash_in' && $definition->source_wallet === null && in_array($definition->destination_wallet, ['cash', 'gcash', 'bpi', 'landbank'], true)) {
            abort_unless(
                $request->user()?->hasAnyRole(['super_admin', 'admin', 'office_admin', 'cashier']),
                403,
                'Only an Administrator, Office Administrator, Cashier, or Super Administrator can record money-in transactions.',
            );
        }
        $touchesCash = $definition->source_wallet === 'cash' || $definition->destination_wallet === 'cash';
        if ($touchesCash) {
            if (! isset($data['cash_breakdown'])) return response()->json(['message' => 'Cash denominations are required for a cash disbursement, transfer, or addition.'], 422);
            $data['cash_breakdown'] = app(CashDenominationService::class)->normalize($data['cash_breakdown']);
            app(CashDenominationService::class)->assertEqualsAmount($data['cash_breakdown'], $data['amount']);
        } else {
            $data['cash_breakdown'] = null;
        }

        $entry = DB::transaction(function () use ($data, $definition, $request, $cashAdvanceEmployee) {
            $existing = FinancialEntry::where('idempotency_key', $data['idempotency_key'])->first();
            if ($existing) return $existing;

            // A manual GCash entry is bookkeeping only and never calls or
            // reserves PayMongo. It may use only non-negative Direct GCash;
            // real PayMongo spending must occur at the provider.
            if ($definition->source_wallet === 'gcash') {
                if (DB::getDriverName() === 'pgsql') {
                    DB::select("select pg_advisory_xact_lock(hashtext('solarnet-direct-gcash-ledger'))");
                }
                $available = round(max(0, $this->directGcashLedgerBalance()), 2);
                if (round((float) $data['amount'], 2) > $available) {
                    throw ValidationException::withMessages([
                        'amount' => sprintf(
                            'Direct GCash has only ₱%s available. Use the official PayMongo dashboard to spend PayMongo funds.',
                            number_format($available, 2),
                        ),
                    ]);
                }
            }

            $entryData = $data;
            unset($entryData['employee_id'], $entryData['advance_type'], $entryData['advance_payment_mode'], $entryData['advance_bank'], $entryData['repayment_term_months']);

            $entry = FinancialEntry::create([
                ...$entryData,
                'type' => $definition->effect_type === 'expense' ? 'expense' : 'sale',
                'category' => $definition->type,
                'description' => $definition->type === 'C/A' ? $definition->description.' — '.$cashAdvanceEmployee->name : $definition->description,
                'payment_method' => $definition->payment_method,
                'effect_type' => $definition->effect_type,
                'source_wallet' => $definition->source_wallet,
                'destination_wallet' => $definition->destination_wallet,
                'recorded_by' => optional($request->user())->id,
            ]);
            if ($definition->type === 'C/A') {
                StaffCashAdvance::create([
                    'user_id' => $data['employee_id'],
                    'financial_entry_id' => $entry->id,
                    'amount' => $data['amount'],
                    'advance_type' => $data['advance_type'] ?? $definition->description,
                    'payment_mode' => $data['advance_payment_mode'] ?? null,
                    'term_months' => $data['repayment_term_months'] ?? null,
                    'settled_amount' => 0,
                    'status' => 'outstanding',
                    'issued_at' => now('UTC'),
                    'notes' => 'Created from Daily Operations '.$entry->id.'.',
                ]);
            }

            return $entry;
        });
        return response()->json(['data' => $entry], $entry->wasRecentlyCreated ? 201 : 200);
    }

    private function assertWalletEnabled(?string $method, ?string $source = null, ?string $destination = null): void
    {
        $wallets = [$method, $source, $destination];
        if (! Setting::get('payments.bpi_enabled', true) && collect($wallets)->intersect(['bpi', 'bank_bpi', 'deposit_to_bpi'])->isNotEmpty()) {
            throw ValidationException::withMessages(['payment_method' => 'BPI is disabled in tenant payment settings.']);
        }
        if (! Setting::get('payments.landbank_enabled', true) && collect($wallets)->intersect(['landbank', 'bank_landbank', 'deposit_to_landbank'])->isNotEmpty()) {
            throw ValidationException::withMessages(['payment_method' => 'LandBank is disabled in tenant payment settings.']);
        }
    }

    public function cashTopUp(Request $request): JsonResponse
    {
        $data = $request->validate([
            'amount' => ['required', 'numeric', 'min:0.01', 'max:99999999.99'],
            'destination_wallet' => ['required', 'in:cash,gcash,bpi,landbank'],
            'entry_date' => ['required', 'date'],
            'reference' => ['required', 'string', 'max:100'],
            'notes' => ['required', 'string', 'min:3', 'max:1000'],
            'idempotency_key' => ['required', 'uuid'],
            'confirmation' => ['required', 'in:ADD WALLET TOP UP'],
            'cash_breakdown' => ['nullable', 'array', 'size:10'],
            'cash_breakdown.*.denomination' => ['required_with:cash_breakdown', 'integer', 'in:1000,500,200,100,50,20,10,5,1'],
            'cash_breakdown.*.kind' => ['required_with:cash_breakdown', 'in:bill,coin'],
            'cash_breakdown.*.count' => ['required_with:cash_breakdown', 'integer', 'min:0', 'max:100000'],
        ]);
        $this->assertWalletEnabled($data['destination_wallet']);

        if ($data['destination_wallet'] === 'cash' && isset($data['cash_breakdown'])) {
            $data['cash_breakdown'] = app(CashDenominationService::class)->normalize($data['cash_breakdown']);
            app(CashDenominationService::class)->assertEqualsAmount($data['cash_breakdown'], $data['amount']);
        } else {
            $data['cash_breakdown'] = null;
        }

        $entry = DB::transaction(function () use ($data, $request): FinancialEntry {
            $existing = FinancialEntry::where('idempotency_key', $data['idempotency_key'])->first();
            if ($existing) return $existing;

            $methods = ['cash' => 'add_to_cash', 'gcash' => 'add_to_gcash', 'bpi' => 'deposit_to_bpi', 'landbank' => 'deposit_to_landbank'];
            $labels = ['cash' => 'Cash', 'gcash' => 'GCash', 'bpi' => 'BPI', 'landbank' => 'Landbank'];
            $wallet = $data['destination_wallet'];

            return FinancialEntry::create([
                'transaction_definition_id' => null,
                'type' => 'sale',
                'category' => 'Super Admin '.$labels[$wallet].' Top-up',
                'description' => trim($data['notes']),
                'amount' => $data['amount'],
                'cash_breakdown' => $data['cash_breakdown'],
                'entry_date' => $data['entry_date'],
                'payment_method' => $methods[$wallet],
                'effect_type' => 'cash_in',
                'source_wallet' => null,
                'destination_wallet' => $wallet,
                'reference' => trim($data['reference']),
                'notes' => trim($data['notes']),
                'idempotency_key' => $data['idempotency_key'],
                'recorded_by' => $request->user()->id,
            ]);
        });

        return response()->json([
            'message' => 'Wallet top-up recorded in the Daily Operations ledger.',
            'data' => $entry->load('recorder:id,name'),
        ], $entry->wasRecentlyCreated ? 201 : 200);
    }

    private function walletFor(?string $method): string
    {
        return match (strtolower((string) $method)) {
            'cash', 'add_to_cash' => 'cash',
            'bank_bpi', 'deposit_to_bpi', 'bank', 'bank_transfer', 'transfer' => 'bpi',
            'bank_landbank', 'deposit_to_landbank' => 'landbank',
            'gcash', 'ewallet', 'e_wallet', 'mobile_money', 'maya', 'paymaya', 'add_to_gcash' => 'gcash',
            'paymongo' => 'paymongo',
            'check', 'cheque' => 'check',
            default => 'other',
        };
    }

    /** Current internal Direct GCash ledger; may be negative before merging. */
    private function directGcashLedgerBalance(): float
    {
        $collections = Payment::query()
            ->whereDate('payment_date', '<=', now()->toDateString())
            ->whereDoesntHave('paymongoCheckout')
            ->whereIn('payment_method', ['gcash', 'ewallet', 'e_wallet', 'mobile_money', 'maya', 'paymaya'])
            ->sum('amount');

        $cashIn = 0.0;
        $transfersIn = 0.0;
        $transfersOut = 0.0;
        $expenses = 0.0;

        FinancialEntry::query()->whereDate('entry_date', '<=', now()->toDateString())
            ->get(['type', 'amount', 'payment_method', 'effect_type', 'source_wallet', 'destination_wallet'])
            ->each(function (FinancialEntry $entry) use (&$cashIn, &$transfersIn, &$transfersOut, &$expenses): void {
                $amount = (float) $entry->amount;
                $effect = $entry->effect_type ?: ($entry->type === 'expense' ? 'expense' : 'cash_in');
                if ($effect === 'expense' && ($entry->source_wallet ?: $this->walletFor($entry->payment_method)) === 'gcash') $expenses += $amount;
                if ($effect === 'transfer' && $entry->source_wallet === 'gcash') $transfersOut += $amount;
                if ($effect === 'transfer' && $entry->destination_wallet === 'gcash') $transfersIn += $amount;
                if ($effect === 'cash_in' && ($entry->destination_wallet ?: $this->walletFor($entry->payment_method)) === 'gcash') $cashIn += $amount;
            });

        return round((float) $collections + $cashIn + $transfersIn - $transfersOut - $expenses, 2);
    }
}
