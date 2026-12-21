<?php

namespace Tests\Feature;

use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class UserEmailReuseTest extends TestCase
{
    use RefreshDatabase;

    public function test_disabled_user_email_can_be_reused(): void
    {
        $email = 'reusable@example.test';
        $disabled = User::factory()->create(['email' => $email, 'is_active' => true]);
        $disabled->update(['is_active' => false]);

        $replacement = User::factory()->create(['email' => $email, 'is_active' => true]);

        $this->assertSame($email, $replacement->email);
        $this->assertDatabaseHas('users', ['id' => $disabled->id, 'email' => $email, 'is_active' => false]);
        $this->assertDatabaseHas('users', ['id' => $replacement->id, 'email' => $email, 'is_active' => true]);
    }

    public function test_deleted_user_email_can_be_reused(): void
    {
        $email = 'deleted-reusable@example.test';
        $deleted = User::factory()->create(['email' => $email, 'is_active' => true]);
        $deleted->delete();

        $replacement = User::factory()->create(['email' => $email, 'is_active' => true]);

        $this->assertSame($email, $replacement->email);
        $this->assertSoftDeleted('users', ['id' => $deleted->id, 'email' => $email]);
    }
}
