<?php

namespace App\Services;

use App\Models\FinancialEntry;
use App\Models\MoneyFlowLog;
use App\Models\PaymongoOutwardTransfer;
use Carbon\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

class PaymongoOutwardTransferService
{
    /** Persist a signed PayMongo transfer event and post only terminal success to Daily Operations. */
    public function receive(array $resource, string $eventId, string $eventType): void
    {
        $attributes = data_get($resource, 'attributes', $resource);
        $providerId = (string) (data_get($resource, 'id') ?: data_get($attributes, 'transfer_id'));
        if ($providerId === '') return;

        DB::transaction(function () use ($attributes, $providerId, $eventId, $eventType): void {
            $account = (string) (data_get($attributes, 'receiver.bank_account_number')
                ?: data_get($attributes, 'destination_account.account_number')
                ?: '');
            $purpose = $this->transferPurpose($attributes);
            $providerDescription = $this->transferDescription($attributes);
            $status = (str_contains($eventType, 'successful') || str_contains($eventType, 'succeeded'))
                ? 'succeeded'
                : (str_contains($eventType, 'failed') ? 'failed' : strtolower((string) data_get($attributes, 'status', 'pending')));
            $transfer = PaymongoOutwardTransfer::query()->lockForUpdate()->firstOrNew(['provider_transfer_id' => $providerId]);
            $transfer->fill([
                'webhook_event_id' => $eventId ?: $transfer->webhook_event_id,
                'reference_number' => data_get($attributes, 'reference_number'),
                'provider_reference_number' => data_get($attributes, 'provider_reference_number'),
                'transfer_purpose' => $purpose ?: $transfer->transfer_purpose,
                'recipient_name' => data_get($attributes, 'receiver.bank_account_name') ?: data_get($attributes, 'destination_account.name'),
                'recipient_institution' => data_get($attributes, 'receiver.bank_name') ?: data_get($attributes, 'destination_account.bank_name'),
                'recipient_account_last4' => $account !== '' ? substr($account, -4) : null,
                'rail' => data_get($attributes, 'provider'),
                'amount' => ((int) data_get($attributes, 'amount', 0)) / 100,
                'fee' => ((int) data_get($attributes, 'fee', 0)) / 100,
                'currency' => strtoupper((string) data_get($attributes, 'currency', 'PHP')),
                'status' => $status,
                'failure_reason' => data_get($attributes, 'provider_error'),
                'provider_created_at' => $this->providerTime(data_get($attributes, 'created_at')),
                'provider_updated_at' => $this->providerTime(data_get($attributes, 'updated_at')),
            ]);
            $transfer->save();

            if ($status !== 'succeeded' || $transfer->currency !== 'PHP') return;
            $totalDebit = round($transfer->amount + $transfer->fee, 2);

            if ($transfer->financial_entry_id) {
                $this->enrichExistingEntry($transfer, $purpose, $providerDescription);
                return;
            }

            // A platform administrator may have already posted this transfer
            // when approving a tenant cash-out. Match that immutable entry by
            // the provider reference so the webhook enriches it instead of
            // creating a second PayMongo deduction.
            $references = collect([
                $transfer->reference_number,
                $transfer->provider_reference_number,
            ])->filter(fn ($reference) => filled($reference))->values();
            $cashoutEntry = $references->isEmpty() ? null : FinancialEntry::withoutGlobalScopes()
                ->where('source_wallet', 'paymongo')
                ->whereIn('category', ['PayMongo cash-out', 'tenant_cashout'])
                ->where('amount', $transfer->amount)
                ->where(function ($query) use ($references): void {
                    $query->whereIn('provider_reference_number', $references->all())
                        ->orWhereIn('reference', $references->all());
                })
                ->latest('created_at')
                ->first();

            if ($cashoutEntry) {
                // The webhook runs on the primary billing context while the
                // cash-out entry belongs to the tenant that requested it.
                // Update the already-authorized matched row directly so the
                // tenant mutation guard cannot mistake provider enrichment
                // for a user cross-tenant edit.
                FinancialEntry::withoutGlobalScopes()->whereKey($cashoutEntry->id)->update([
                    'amount' => $totalDebit,
                    'description' => 'PayMongo Cash Out',
                    'category' => 'PayMongo cash-out',
                    'provider_transaction_id' => $transfer->provider_transfer_id,
                    'provider_reference_number' => $transfer->provider_reference_number ?: $cashoutEntry->provider_reference_number,
                    'transfer_purpose' => $purpose ?: $cashoutEntry->transfer_purpose,
                    'provider_fee' => $transfer->fee,
                    'notes' => $this->transparencyNotes($transfer, 'Provider-confirmed PayMongo cash-out'),
                    'updated_at' => now(),
                ]);
                $this->recordFeeAdjustment($cashoutEntry, $transfer);
                $transfer->update(['financial_entry_id' => $cashoutEntry->id]);

                return;
            }

            $entry = FinancialEntry::create([
                'type' => 'expense', 'description' => $purpose ?: 'PayMongo Send Funds', 'category' => 'PayMongo send funds',
                'amount' => $totalDebit, 'entry_date' => optional($transfer->provider_updated_at)->toDateString() ?: now()->toDateString(),
                'payment_method' => 'paymongo', 'effect_type' => 'expense', 'source_wallet' => 'paymongo',
                'external_recipient_name' => $transfer->recipient_name,
                'external_recipient_institution' => $transfer->recipient_institution,
                'external_recipient_account_last4' => $transfer->recipient_account_last4,
                'provider_transaction_id' => $transfer->provider_transfer_id,
                'provider_reference_number' => $transfer->provider_reference_number,
                'transfer_purpose' => $purpose,
                'provider_fee' => $transfer->fee,
                'reference' => $transfer->reference_number ?: $providerId,
                'notes' => $this->transparencyNotes($transfer, 'Provider-confirmed PayMongo send funds', $providerDescription),
                'idempotency_key' => Str::uuid(), 'recorded_by' => null,
            ]);
            $transfer->update(['financial_entry_id' => $entry->id]);
        });
    }

    private function enrichExistingEntry(PaymongoOutwardTransfer $transfer, ?string $purpose, ?string $providerDescription): void
    {
        $entry = FinancialEntry::withoutGlobalScopes()->find($transfer->financial_entry_id);
        if (! $entry) return;

        $updates = [];
        if ($purpose && ! $entry->transfer_purpose) $updates['transfer_purpose'] = $purpose;
        if ($purpose && strtolower(trim((string) $entry->description)) === 'paymongo send funds') {
            $updates['description'] = $purpose;
        }
        if ($providerDescription && ! str_contains((string) $entry->notes, 'Provider description')) {
            $updates['notes'] = trim(($entry->notes ? $entry->notes."\n" : '').'Provider description: '.$providerDescription);
        }
        if ($updates !== []) {
            $updates['updated_at'] = now();
            FinancialEntry::withoutGlobalScopes()->whereKey($entry->id)->update($updates);
        }
    }

    private function recordFeeAdjustment(FinancialEntry $entry, PaymongoOutwardTransfer $transfer): void
    {
        if ((float) $transfer->fee <= 0) {
            return;
        }

        $key = 'paymongo-transfer-fee:'.$transfer->provider_transfer_id;
        if (MoneyFlowLog::withoutGlobalScopes()->where('idempotency_key', $key)->exists()) {
            return;
        }

        // Money-flow logs are append-only. The cash-out entry is enriched to
        // include the provider debit, while this separate event preserves the
        // fee delta instead of rewriting the original audit log.
        $log = new MoneyFlowLog([
            'id' => (string) Str::uuid(),
            'tenant_id' => $entry->tenant_id,
            'event_type' => 'paymongo_transfer_fee_recorded',
            'source_type' => PaymongoOutwardTransfer::class,
            'source_id' => $transfer->id,
            'amount' => $transfer->fee,
            'payment_method' => 'paymongo',
            'effect_type' => 'expense',
            'source_wallet' => 'paymongo',
            'occurred_at' => $transfer->provider_updated_at ?: now(),
            'metadata' => [
                'financial_entry_id' => $entry->id,
                'provider_transaction_id' => $transfer->provider_transfer_id,
                'provider_fee' => $transfer->fee,
                'reference' => $transfer->reference_number ?: $transfer->provider_reference_number,
            ],
            'idempotency_key' => $key,
        ]);
        $log->saveQuietly();
    }

    private function transparencyNotes(PaymongoOutwardTransfer $transfer, string $prefix = 'Provider-confirmed PayMongo send funds', ?string $providerDescription = null): string
    {
        return trim(implode(' | ', array_filter([
            $prefix,
            $transfer->transfer_purpose ? 'Purpose: '.$transfer->transfer_purpose : null,
            $providerDescription ? 'Provider description: '.$providerDescription : null,
            $transfer->rail,
            $transfer->recipient_name,
            $transfer->recipient_institution,
            $transfer->recipient_account_last4 ? 'Account ending '.$transfer->recipient_account_last4 : null,
            'Transfer '.number_format((float) $transfer->amount, 2),
            'Fee '.number_format((float) $transfer->fee, 2),
        ])));
    }

    private function transferPurpose(array $attributes): ?string
    {
        $purpose = data_get($attributes, 'purpose')
            ?: data_get($attributes, 'transfer_purpose')
            ?: data_get($attributes, 'purpose_code');

        $purpose = trim((string) $purpose);
        return $purpose === '' ? null : mb_substr($purpose, 0, 120);
    }

    private function transferDescription(array $attributes): ?string
    {
        $description = data_get($attributes, 'description')
            ?: data_get($attributes, 'remarks');

        $description = trim((string) $description);
        return $description === '' ? null : mb_substr($description, 0, 500);
    }

    private function providerTime(mixed $value): ?Carbon
    {
        if (!$value) return null;
        return is_numeric($value) ? Carbon::createFromTimestamp((int) $value) : Carbon::parse($value);
    }
}
