<?php

namespace Tests\Feature;

use App\Models\Customer;
use App\Services\CustomerAccountService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

class CustomerPortalLoginTest extends TestCase
{
    use RefreshDatabase;

    public function test_customer_can_sign_in_with_account_number_and_temporary_password(): void
    {
        $customer = Customer::create([
            'account_number' => '1234567890',
            'full_name' => 'Temporary Password Customer',
            'email' => 'temporary-customer@example.test',
            'contact_number' => '09170000000',
            'address' => 'Test address',
            'installation_date' => '2026-01-01',
            'billing_cycle_day' => 15,
            'monthly_fee' => 800,
            'status' => 'active',
            'portal_password' => Hash::make(CustomerAccountService::TEMPORARY_PORTAL_PASSWORD),
            'portal_password_change_required' => true,
        ]);

        $response = $this->postJson('/api/v1/customer-portal/login', [
            'account_number' => $customer->account_number,
            'password' => CustomerAccountService::TEMPORARY_PORTAL_PASSWORD,
        ]);

        $response
            ->assertOk()
            ->assertJsonPath('data.customer.account_number', $customer->account_number)
            ->assertJsonPath('data.customer.portal_password_change_required', true)
            ->assertJsonStructure(['data' => ['access_token']]);
    }

    public function test_account_number_and_wrong_password_remain_rejected(): void
    {
        Customer::create([
            'account_number' => '1234567891',
            'full_name' => 'Protected Customer',
            'email' => 'protected-customer@example.test',
            'contact_number' => '09170000001',
            'address' => 'Test address',
            'installation_date' => '2026-01-01',
            'billing_cycle_day' => 15,
            'monthly_fee' => 800,
            'status' => 'active',
            'portal_password' => Hash::make(CustomerAccountService::TEMPORARY_PORTAL_PASSWORD),
            'portal_password_change_required' => true,
        ]);

        $this->postJson('/api/v1/customer-portal/login', [
            'account_number' => '1234567891',
            'password' => 'not-the-temporary-password',
        ])->assertUnauthorized();
    }
}
