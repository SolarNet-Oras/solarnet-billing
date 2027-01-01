<?php

namespace App\Http\Controllers\Api\V1;

use App\Http\Controllers\Controller;
use App\Models\Customer;
use App\Models\FinancialEntry;
use App\Models\MoneyFlowLog;
use App\Services\FinancialMonitoringService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

class FinancialMonitoringController extends Controller
{
    /**
     * Role-gated by the route. This endpoint is intentionally read-only and
     * does not expose a financial adjustment or AI write operation.
     */
    public function index(Request $request, FinancialMonitoringService $monitoring): JsonResponse
    {
        $data = $request->validate([
            'month' => 'nullable|date_format:Y-m',
        ]);

        $summary = $monitoring->summary($data['month'] ?? null);
        $tenant = $request->attributes->get('saas_tenant');
        if ($tenant && ! $tenant->is_primary) {
            $summary['paymongo_account_position'] = null;
            $summary['wallets']['paymongo'] = ['collections'=>0,'processing_fees'=>0,'cash_in'=>0,'transfers_in'=>0,'transfers_out'=>0,'expenses'=>0,'balance'=>0];
            $summary['paymongo_settlements'] = ['gross_amount'=>0,'fee_amount'=>0,'net_amount'=>0,'confirmed_count'=>0,'pending_count'=>0,'overall'=>['gross_amount'=>0,'fee_amount'=>0,'net_amount'=>0,'confirmed_count'=>0,'tracking_started_at'=>null],'transactions'=>[]];
        }
        return response()->json(['data' => $summary]);
    }

    /**
     * Expanded period report for the read-only Financial Monitoring report
     * card. This endpoint is intentionally separate so the normal monitor
     * remains fast and opening a report never mutates financial records.
     */
    public function report(Request $request, FinancialMonitoringService $monitoring): JsonResponse
    {
        $data = $request->validate([
            'month' => 'nullable|date_format:Y-m',
            'period' => 'nullable|in:month,quarter,year',
        ]);

        return response()->json([
            'data' => $monitoring->report($data['month'] ?? null, $data['period'] ?? 'month'),
        ]);
    }

    /**
     * Complete a provider-confirmed PayMongo send-funds row as an internal
     * transfer when the recipient is SolarNet's own BPI or Landbank account.
     * The original provider debit remains auditable; this only classifies its
     * destination so the receiving wallet is credited exactly once.
     */
    public function completePaymongoInternalTransfer(Request $request, string $id): JsonResponse
    {
        $data = $request->validate([
            'destination_wallet' => ['required', 'in:bpi,landbank'],
            'reference' => ['nullable', 'string', 'max:120'],
            'notes' => ['nullable', 'string', 'max:1000'],
        ]);

        $this->assertWalletEnabled($data['destination_wallet']);

        $entry = DB::transaction(function () use ($request, $data, $id): FinancialEntry {
            $entry = FinancialEntry::query()->lockForUpdate()->findOrFail($id);
            $effect = $entry->effect_type ?: ($entry->type === 'expense' ? 'expense' : 'cash_in');

            abort_unless(
                $entry->source_wallet === 'paymongo'
                    && $effect === 'expense'
                    && strtolower(trim((string) $entry->category)) === 'paymongo send funds'
                    && FinancialMonitoringService::isSolarNetInternalBankInstitution($entry->external_recipient_institution)
                    && FinancialMonitoringService::isSolarNetInternalTransferPurpose($entry->transfer_purpose),
                422,
                'Only a PayMongo Send Funds record marked as an own-account transfer to SolarNet\'s BPI or Landbank account can be completed as an internal transfer.',
            );

            $destination = $data['destination_wallet'];
            $destinationLabel = $destination === 'bpi' ? 'BPI' : 'Landbank';
            $note = sprintf(
                '[Internal transfer completed %s by %s] PayMongo funds classified to %s%s%s.',
                now('Asia/Manila')->toDateTimeString(),
                $request->user()?->name ?: 'System user',
                $destinationLabel,
                filled($data['reference'] ?? null) ? ' · Reference '.trim($data['reference']) : '',
                filled($data['notes'] ?? null) ? ' · '.trim($data['notes']) : '',
            );

            $entry->update([
                'effect_type' => 'transfer',
                'destination_wallet' => $destination,
                'notes' => trim(($entry->notes ? $entry->notes."\n" : '').$note),
            ]);

            MoneyFlowLog::create([
                'tenant_id' => $entry->tenant_id,
                'event_type' => 'paymongo_internal_transfer_completed',
                'source_type' => FinancialEntry::class,
                'source_id' => $entry->id,
                'amount' => $entry->amount,
                'payment_method' => 'paymongo',
                'effect_type' => 'transfer',
                'source_wallet' => 'paymongo',
                'destination_wallet' => $destination,
                'occurred_at' => now('UTC'),
                'recorded_by' => $request->user()?->id,
                'metadata' => [
                    'financial_entry_id' => $entry->id,
                    'provider_transaction_id' => $entry->provider_transaction_id,
                    'provider_reference_number' => $entry->provider_reference_number,
                    'reference' => $data['reference'] ?? null,
                    'notes' => $data['notes'] ?? null,
                ],
                'idempotency_key' => 'paymongo-internal-transfer:'.$entry->id,
            ]);

            return $entry->fresh('recorder:id,name');
        });

        return response()->json([
            'message' => 'PayMongo funds classified as an internal transfer and added to the selected wallet.',
            'data' => $entry,
        ]);
    }

    /**
     * Explicitly classify a provider-confirmed PayMongo Send Funds record.
     *
     * Provider webhooks create the immutable financial fact first. This
     * management-only action records where the money ultimately belongs (or
     * that it was an external expense) without changing the amount or
     * provider reference. Every classification is append-only in the money
     * flow audit log, so a later correction is still traceable.
     */
    public function classifyPaymongoOutflow(Request $request, string $id): JsonResponse
    {
        $data = $request->validate([
            'classification' => ['required', 'in:expense,transfer'],
            'destination_wallet' => ['nullable', 'required_if:classification,transfer', 'in:cash,gcash,bpi,landbank,check'],
            'reference' => ['nullable', 'string', 'max:120'],
            'notes' => ['nullable', 'string', 'max:1000'],
        ]);

        $destination = $data['classification'] === 'transfer'
            ? $data['destination_wallet']
            : null;

        if ($destination) {
            $this->assertWalletEnabled($destination);
        }

        $entry = DB::transaction(function () use ($request, $data, $destination, $id): FinancialEntry {
            $entry = FinancialEntry::query()->lockForUpdate()->findOrFail($id);
            $previousEffect = $entry->effect_type ?: ($entry->type === 'expense' ? 'expense' : 'cash_in');
            $previousDestination = $entry->destination_wallet;

            abort_unless(
                $entry->source_wallet === 'paymongo'
                    && strtolower(trim((string) $entry->category)) === 'paymongo send funds',
                422,
                'Only a provider-confirmed PayMongo Send Funds record can be classified here.',
            );

            $newEffect = $data['classification'] === 'transfer' ? 'transfer' : 'expense';
            $destinationLabel = $destination ? match ($destination) {
                'bpi' => 'BPI',
                'landbank' => 'Landbank',
                'gcash' => 'GCash',
                'check' => 'Check wallet',
                default => 'Cash',
            } : 'External expense';
            $auditNote = sprintf(
                '[PayMongo outflow classified %s by %s] %s%s%s.',
                now('Asia/Manila')->toDateTimeString(),
                $request->user()?->name ?: 'System user',
                $destinationLabel,
                filled($data['reference'] ?? null) ? ' · Reference '.trim($data['reference']) : '',
                filled($data['notes'] ?? null) ? ' · '.trim($data['notes']) : '',
            );

            $entry->update([
                'effect_type' => $newEffect,
                'destination_wallet' => $destination,
                'notes' => trim(($entry->notes ? $entry->notes."\n" : '').$auditNote),
            ]);

            MoneyFlowLog::create([
                'tenant_id' => $entry->tenant_id,
                'event_type' => 'paymongo_outflow_classified',
                'source_type' => FinancialEntry::class,
                'source_id' => $entry->id,
                'amount' => $entry->amount,
                'payment_method' => 'paymongo',
                'effect_type' => $newEffect,
                'source_wallet' => 'paymongo',
                'destination_wallet' => $destination,
                'occurred_at' => now('UTC'),
                'recorded_by' => $request->user()?->id,
                'metadata' => [
                    'financial_entry_id' => $entry->id,
                    'previous_effect_type' => $previousEffect,
                    'previous_destination_wallet' => $previousDestination,
                    'classification' => $data['classification'],
                    'provider_transaction_id' => $entry->provider_transaction_id,
                    'provider_reference_number' => $entry->provider_reference_number,
                    'reference' => $data['reference'] ?? null,
                    'notes' => $data['notes'] ?? null,
                ],
                'idempotency_key' => 'paymongo-classification:'.Str::uuid(),
            ]);

            return $entry->fresh('recorder:id,name');
        });

        return response()->json([
            'message' => $data['classification'] === 'transfer'
                ? 'PayMongo funds routed to the selected wallet and recorded as an internal transfer.'
                : 'PayMongo outflow kept as an external expense with the note recorded.',
            'data' => $entry,
        ]);
    }

    private function assertWalletEnabled(string $wallet): void
    {
        if ($wallet === 'bpi' && ! (bool) \App\Models\Setting::get('payments.bpi_enabled', true)) {
            abort(422, 'BPI is disabled in payment settings.');
        }
        if ($wallet === 'landbank' && ! (bool) \App\Models\Setting::get('payments.landbank_enabled', true)) {
            abort(422, 'Landbank is disabled in payment settings.');
        }
    }

    /** Restore an accidentally archived customer without altering any invoice. */
    public function restoreArchivedCustomer(Request $request, string $id): JsonResponse
    {
        abort_unless($request->user()?->hasRole('super_admin'), 403, 'Only the Super Administrator can correct archived customers.');
        $data = $request->validate(['reason' => ['required', 'string', 'min:10', 'max:500']]);
        $customer = Customer::withTrashed()->findOrFail($id);
        abort_unless($customer->trashed(), 422, 'This customer is not archived.');

        $auditNote = sprintf(
            '[Archive correction %s by %s] Customer restored. Reason: %s',
            now()->toDateTimeString(),
            $request->user()->name,
            trim($data['reason'])
        );
        $customer->notes = trim(($customer->notes ? $customer->notes."\n" : '').$auditNote);
        $customer->save();
        $customer->restore();

        return response()->json(['message' => 'Customer restored. Existing invoices were preserved for review.']);
    }
}
