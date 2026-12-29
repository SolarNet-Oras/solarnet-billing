<?php

namespace Tests\Unit;

use App\Services\FinancialMonitoringService;
use PHPUnit\Framework\TestCase;

class FinancialMonitoringServiceTest extends TestCase
{
    public function test_it_keeps_channels_separate_and_excludes_transfer_from_net_funds(): void
    {
        $wallets = FinancialMonitoringService::calculateWallets(
            [
                ['payment_method' => 'cash', 'amount' => 1000],
                ['payment_method' => 'gcash', 'amount' => 300],
                ['payment_method' => 'bank_transfer', 'amount' => 200],
            ],
            [
                ['type' => 'expense', 'effect_type' => 'expense', 'source_wallet' => 'cash', 'amount' => 150],
                ['type' => 'sale', 'effect_type' => 'transfer', 'source_wallet' => 'cash', 'destination_wallet' => 'bpi', 'amount' => 400],
                ['type' => 'sale', 'effect_type' => 'cash_in', 'destination_wallet' => 'gcash', 'amount' => 75],
            ],
        );

        $this->assertSame(1000.0, $wallets['cash']['collections']);
        $this->assertSame(150.0, $wallets['cash']['expenses']);
        $this->assertSame(400.0, $wallets['cash']['transfers_out']);
        $this->assertSame(450.0, $wallets['cash']['balance']);
        $this->assertSame(375.0, $wallets['gcash']['balance']);
        $this->assertSame(600.0, $wallets['bpi']['balance']);
    }

    public function test_it_classifies_online_payments_without_merging_them_into_cash_or_gcash(): void
    {
        $wallets = FinancialMonitoringService::calculateWallets([
            ['payment_method' => 'online', 'amount' => 800],
            ['payment_method' => 'credit_card', 'amount' => 250],
        ], []);

        $this->assertSame(1050.0, $wallets['online']['collections']);
        $this->assertSame(0.0, $wallets['cash']['collections']);
        $this->assertSame(0.0, $wallets['gcash']['collections']);
    }

    public function test_it_classifies_check_and_cheque_payments_into_the_check_wallet(): void
    {
        $wallets = FinancialMonitoringService::calculateWallets([
            ['payment_method' => 'check', 'amount' => 999],
            ['payment_method' => 'cheque', 'amount' => 500],
        ], []);

        $this->assertSame(1499.0, $wallets['check']['collections']);
        $this->assertSame(1499.0, $wallets['check']['balance']);
        $this->assertSame(0.0, $wallets['cash']['collections']);
    }

    public function test_it_deducts_only_confirmed_provider_fees_from_the_channel_balance(): void
    {
        $wallets = FinancialMonitoringService::calculateWallets([
            ['payment_method' => 'mobile_money', 'amount' => 800, 'processing_fee' => 20],
            ['payment_method' => 'mobile_money', 'amount' => 800],
        ], []);

        $this->assertSame(1600.0, $wallets['gcash']['collections']);
        $this->assertSame(20.0, $wallets['gcash']['processing_fees']);
        $this->assertSame(1580.0, $wallets['gcash']['balance']);
    }

    public function test_it_consolidates_authenticated_paymongo_methods_into_one_wallet(): void
    {
        $wallets = FinancialMonitoringService::calculateWallets([
            ['payment_method' => 'mobile_money', 'wallet' => 'paymongo', 'amount' => 800, 'processing_fee' => 20],
            ['payment_method' => 'mobile_money', 'wallet' => 'paymongo', 'amount' => 999, 'processing_fee' => 15],
            ['payment_method' => 'gcash', 'amount' => 500],
        ], []);

        $this->assertSame(1799.0, $wallets['paymongo']['collections']);
        $this->assertSame(35.0, $wallets['paymongo']['processing_fees']);
        $this->assertSame(1764.0, $wallets['paymongo']['balance']);
        $this->assertSame(500.0, $wallets['gcash']['balance']);
    }

    public function test_paymongo_internal_transfer_only_credits_the_selected_bank_wallet(): void
    {
        $wallets = FinancialMonitoringService::calculateWallets(
            [
                ['payment_method' => 'online', 'wallet' => 'paymongo', 'amount' => 5000],
            ],
            [
                [
                    'type' => 'expense',
                    'effect_type' => 'transfer',
                    'source_wallet' => 'paymongo',
                    'destination_wallet' => 'bpi',
                    'amount' => 1200,
                ],
            ],
        );

        $this->assertSame(0.0, $wallets['paymongo']['transfers_out']);
        $this->assertSame(5000.0, $wallets['paymongo']['balance']);
        $this->assertSame(1200.0, $wallets['bpi']['transfers_in']);
        $this->assertSame(1200.0, $wallets['bpi']['balance']);
    }

    public function test_only_solar_net_bank_institutions_are_eligible_for_internal_transfer(): void
    {
        $this->assertTrue(FinancialMonitoringService::isSolarNetInternalBankInstitution('Bank of the Philippine Islands'));
        $this->assertTrue(FinancialMonitoringService::isSolarNetInternalBankInstitution('LANDBANK'));
        $this->assertFalse(FinancialMonitoringService::isSolarNetInternalBankInstitution('MariBank Philippines, Inc.'));
        $this->assertFalse(FinancialMonitoringService::isSolarNetInternalBankInstitution('G-Xchange, Inc.'));
    }

    public function test_only_own_account_purposes_are_eligible_for_internal_transfer(): void
    {
        $this->assertTrue(FinancialMonitoringService::isSolarNetInternalTransferPurpose('Transfer to own account'));
        $this->assertTrue(FinancialMonitoringService::isSolarNetInternalTransferPurpose('Own bank account'));
        $this->assertTrue(FinancialMonitoringService::isSolarNetInternalTransferPurpose('Internal transfer'));
        $this->assertFalse(FinancialMonitoringService::isSolarNetInternalTransferPurpose('Salary'));
        $this->assertFalse(FinancialMonitoringService::isSolarNetInternalTransferPurpose('Vendor payment'));
    }

    public function test_it_calculates_the_requested_80_percent_collectibles_plan_without_moving_funds(): void
    {
        $plan = FinancialMonitoringService::allocationPlan(10000);

        $this->assertSame(10000.0, $plan['collection_base']);
        $this->assertSame(8000.0, $plan['planning_base']);
        $this->assertSame(2000.0, $plan['retained_operations']);
        $this->assertSame(3200.0, $plan['allocations'][0]['amount']);
        $this->assertSame(2400.0, $plan['allocations'][1]['amount']);
        $this->assertSame(800.0, $plan['allocations'][2]['amount']);
        $this->assertSame(1600.0, $plan['allocations'][3]['amount']);
    }
}
