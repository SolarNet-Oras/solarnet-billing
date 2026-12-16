<?php

namespace Tests\Feature;

use App\Models\FinancialEntry;
use App\Models\PaymongoOutwardTransfer;
use App\Services\PaymongoOutwardTransferService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

class PaymongoOutwardTransferLedgerTest extends TestCase
{
    use RefreshDatabase;

    public function test_successful_send_funds_posts_one_detailed_daily_operation(): void
    {
        $resource = $this->resource('succeeded');
        $service = app(PaymongoOutwardTransferService::class);

        $service->receive($resource, 'evt_transfer_success', 'transfer.outward.successful');
        $service->receive($resource, 'evt_transfer_success', 'transfer.outward.successful');

        $this->assertDatabaseCount('paymongo_outward_transfers', 1);
        $this->assertDatabaseCount('financial_entries', 1);

        $entry = FinancialEntry::sole();
        $this->assertSame(1025.50, $entry->amount);
        $this->assertSame(25.50, $entry->provider_fee);
        $this->assertSame('paymongo', $entry->source_wallet);
        $this->assertSame('Juan Dela Cruz', $entry->external_recipient_name);
        $this->assertSame('GCash', $entry->external_recipient_institution);
        $this->assertSame('7890', $entry->external_recipient_account_last4);
        $this->assertSame('tr_test_123', $entry->provider_transaction_id);
        $this->assertSame('PayMongo send funds', $entry->category);
        $this->assertStringContainsString('Provider-confirmed PayMongo send funds', $entry->notes);
        $this->assertStringContainsString('Transfer 1,000.00', $entry->notes);
        $this->assertStringContainsString('Fee 25.50', $entry->notes);
        $this->assertSame($entry->id, PaymongoOutwardTransfer::sole()->financial_entry_id);
    }

    public function test_provider_purpose_becomes_daily_description_and_provider_description_is_preserved(): void
    {
        $resource = $this->resource('succeeded');
        $resource['attributes']['purpose'] = 'Salary';
        $resource['attributes']['description'] = 'December payroll for Luke Lombendencio';

        app(PaymongoOutwardTransferService::class)->receive(
            $resource,
            'evt_transfer_purpose',
            'transfer.outward.successful',
        );

        $entry = FinancialEntry::sole();
        $transfer = PaymongoOutwardTransfer::sole();

        $this->assertSame('Salary', $entry->description);
        $this->assertSame('Salary', $entry->transfer_purpose);
        $this->assertSame('Salary', $transfer->transfer_purpose);
        $this->assertStringContainsString('Purpose: Salary', $entry->notes);
        $this->assertStringContainsString('Provider description: December payroll for Luke Lombendencio', $entry->notes);
    }

    public function test_pending_or_failed_transfer_does_not_reduce_daily_operations(): void
    {
        $service = app(PaymongoOutwardTransferService::class);
        $service->receive($this->resource('pending'), 'evt_pending', 'transfer.outward.created');
        $service->receive($this->resource('failed'), 'evt_failed', 'transfer.outward.failed');

        $this->assertDatabaseCount('paymongo_outward_transfers', 1);
        $this->assertDatabaseCount('financial_entries', 0);
        $this->assertSame('failed', PaymongoOutwardTransfer::sole()->status);
    }

    public function test_provider_webhook_enriches_an_already_posted_cashout_without_double_debit(): void
    {
        $entry = FinancialEntry::create([
            'type' => 'expense',
            'description' => 'PayMongo Cash Out',
            'category' => 'tenant_cashout',
            'amount' => 1000,
            'entry_date' => '2026-10-12',
            'payment_method' => 'gcash',
            'effect_type' => 'transfer',
            'source_wallet' => 'paymongo',
            'destination_wallet' => 'gcash',
            'provider_reference_number' => 'SOLARNET-001',
            'notes' => 'Administrator transfer note',
            'idempotency_key' => 'tenant-cashout:test-match',
        ]);

        app(PaymongoOutwardTransferService::class)->receive(
            $this->resource('succeeded'),
            'evt_cashout_match',
            'transfer.outward.successful',
        );

        $this->assertDatabaseCount('financial_entries', 1);
        $this->assertDatabaseCount('money_flow_logs', 2);
        $this->assertSame(1025.50, (float) $entry->fresh()->amount);
        $this->assertSame('PayMongo cash-out', $entry->fresh()->category);
        $this->assertSame('tr_test_123', $entry->fresh()->provider_transaction_id);
        $this->assertDatabaseHas('money_flow_logs', [
            'event_type' => 'paymongo_transfer_fee_recorded',
            'amount' => '25.50',
        ]);
        $this->assertSame($entry->id, PaymongoOutwardTransfer::sole()->financial_entry_id);
    }

    public function test_history_sync_audits_then_imports_successful_send_funds_once(): void
    {
        config()->set('services.paymongo.secret_key', 'sk_test_history');
        config()->set('services.paymongo.base_url', 'https://api.paymongo.test/v1');
        $resource = $this->resource('succeeded');
        $resource['attributes']['type'] = 'send_money';
        $resource['attributes']['purpose'] = 'Salary';
        $resource['attributes']['description'] = 'December payroll';
        $resource['attributes']['updated_at'] = Carbon::create(2026, 10, 12, 10, 0, 0, 'Asia/Manila')->timestamp;

        Http::fake([
            'https://api.paymongo.test/v2/wallets*' => Http::response(['data' => [['id' => 'wallet_test', 'is_default' => true]]]),
            'https://api.paymongo.test/v1/wallets/wallet_test/transactions*' => Http::response(['data' => [$resource]]),
        ]);

        $options = ['--from' => '2026-10-01', '--to' => '2026-10-12'];
        $this->artisan('paymongo:sync-transfer-history', $options)->assertSuccessful();
        $this->assertDatabaseCount('financial_entries', 0);

        $this->artisan('paymongo:sync-transfer-history', $options + [
            '--execute' => true,
            '--confirm' => 'IMPORT PAYMONGO TRANSFER HISTORY',
        ])->assertSuccessful();
        $this->artisan('paymongo:sync-transfer-history', $options + [
            '--execute' => true,
            '--confirm' => 'IMPORT PAYMONGO TRANSFER HISTORY',
        ])->assertSuccessful();

        $this->assertDatabaseCount('paymongo_outward_transfers', 1);
        $this->assertDatabaseCount('financial_entries', 1);
        $this->assertDatabaseHas('financial_entries', [
            'description' => 'Salary',
            'transfer_purpose' => 'Salary',
        ]);
    }

    public function test_history_sync_can_exclude_a_manually_recorded_provider_transfer(): void
    {
        config()->set('services.paymongo.secret_key', 'sk_test_history');
        config()->set('services.paymongo.base_url', 'https://api.paymongo.test/v1');
        $resource = $this->resource('succeeded');
        $resource['attributes']['type'] = 'send_money';
        $resource['attributes']['updated_at'] = Carbon::create(2026, 10, 12, 10, 0, 0, 'Asia/Manila')->timestamp;
        Http::fake([
            'https://api.paymongo.test/v2/wallets*' => Http::response(['data' => [['id' => 'wallet_test', 'is_default' => true]]]),
            'https://api.paymongo.test/v1/wallets/wallet_test/transactions*' => Http::response(['data' => [$resource]]),
        ]);

        $this->artisan('paymongo:sync-transfer-history', [
            '--from' => '2026-10-01',
            '--to' => '2026-10-12',
            '--exclude' => ['tr_test_123'],
            '--execute' => true,
            '--confirm' => 'IMPORT PAYMONGO TRANSFER HISTORY',
        ])->assertSuccessful();

        $this->assertDatabaseCount('paymongo_outward_transfers', 0);
        $this->assertDatabaseCount('financial_entries', 0);
    }

    private function resource(string $status): array
    {
        return [
            'id' => 'tr_test_123',
            'attributes' => [
                'status' => $status,
                'amount' => 100000,
                'fee' => 2550,
                'currency' => 'PHP',
                'reference_number' => 'SOLARNET-001',
                'provider_reference_number' => 'PM-REFERENCE-001',
                'provider' => 'instapay',
                'receiver' => [
                    'bank_account_name' => 'Juan Dela Cruz',
                    'bank_account_number' => '09171237890',
                    'bank_name' => 'GCash',
                ],
                'created_at' => 1791770400,
                'updated_at' => 1791770460,
            ],
        ];
    }
}
