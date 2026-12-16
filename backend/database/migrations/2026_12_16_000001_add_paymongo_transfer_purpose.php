<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration {
    public function up(): void
    {
        Schema::table('paymongo_outward_transfers', function (Blueprint $table): void {
            $table->string('transfer_purpose')->nullable()->after('provider_reference_number');
        });

        Schema::table('financial_entries', function (Blueprint $table): void {
            $table->string('transfer_purpose')->nullable()->after('provider_reference_number');
        });
    }

    public function down(): void
    {
        Schema::table('paymongo_outward_transfers', function (Blueprint $table): void {
            $table->dropColumn('transfer_purpose');
        });

        Schema::table('financial_entries', function (Blueprint $table): void {
            $table->dropColumn('transfer_purpose');
        });
    }
};
